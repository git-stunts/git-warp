/**
 * TemporalQuery - CTL*-style temporal operators over WARP graph history.
 *
 * Implements `always` and `eventually` temporal operators from Paper IV
 * (Echo and the WARP Core). These operators evaluate predicates across
 * the graph's history by replaying patches incrementally and checking
 * the predicate at each tick boundary.
 *
 * ## Temporal Operators
 *
 * - **always(nodeId, predicate, { since })**: True iff the predicate holds
 *   at every tick since `since` where the node exists.
 * - **eventually(nodeId, predicate, { since })**: True iff the predicate holds
 *   at some tick since `since`.
 *
 * ## Implementation
 *
 * Both operators collect all patches, sort them by causal order (same as
 * materialization), then apply patches one at a time from an empty state.
 * After each patch application, a node snapshot is extracted and passed to
 * the predicate, also when several patches have one Lamport timestamp. This
 * plain replay is the only answer: no saved state starts it (#1336).
 *
 * The "tick" corresponds to a patch's Lamport timestamp. The `since` option
 * filters out patches with Lamport timestamps below the threshold.
 *
 * ## Owned-reference admission
 *
 * The replay runs owned-reference admission (#819, #1313) under the
 * policy that the runtime injects: on each patch before any of its ops is
 * applied, also on a patch before `since`.
 *
 * @module domain/services/TemporalQuery
 * @see Paper IV - Echo and the WARP Core (CTL* temporal logic on histories)
 */

import { createEmptyState, applyFast } from './JoinReducer.ts';
import ReferenceAdmissionPolicy from './ReferenceAdmissionPolicy.ts';
import WarpState from './state/WarpState.ts';
import type Patch from '../types/Patch.ts';

/**
 * A node snapshot passed to temporal predicates.
 */
export interface NodeSnapshot {
  id: string;
  exists: boolean;
  props: Record<string, unknown>; // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
}

/**
 * A patch with its SHA, used during replay.
 */
interface PatchEntry {
  patch: Patch;
  sha: string;
}

/**
 * Checks if a value is a non-null object.
 */
function isNonNullObject(value: unknown): value is object {
  return value !== null && value !== undefined && typeof value === 'object';
}

/**
 * Unwraps a property value from its CRDT envelope.
 *
 * InlineValue objects `{ type: 'inline', value: ... }` are unwrapped
 * to their inner value. All other values pass through unchanged.
 */
function unwrapValue(value: unknown): unknown { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (isNonNullObject(value) && 'type' in value) {
    const rec = value as { type: string; value?: unknown }; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
    return rec.type === 'inline' ? rec.value : value;
  }
  return value;
}

/**
 * Extracts a node snapshot from the current WARP state.
 *
 * Returns an object with `{ id, exists, props }` where props is a
 * plain object mapping property keys to their unwrapped values.
 * InlineValue wrappers are stripped so predicates can compare against
 * raw values directly (e.g., `n.props.status === 'active'`).
 *
 * If the node does not exist in the state, `exists` is false and
 * `props` is an empty object.
 */
function extractNodeSnapshot(state: WarpState, nodeId: string): NodeSnapshot {
  const exists = state.nodeAlive.contains(nodeId);
  const props: Record<string, unknown> = {}; // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B

  if (exists) {
    for (const entry of WarpState.nodePropertiesFromState(state)) {
      if (isVisibleSnapshotProperty(state, nodeId, entry)) {
        props[entry.key] = unwrapValue(entry.register.value);
      }
    }
  }

  return { id: nodeId, exists, props };
}

function isVisibleSnapshotProperty(
  state: WarpState,
  nodeId: string,
  entry: { readonly nodeId: string; readonly register: Parameters<WarpState['isStaleNodeRegister']>[1] },
): boolean {
  return entry.nodeId === nodeId
    && !entry.register.cleared
    && !state.isStaleNodeRegister(nodeId, entry.register);
}

/**
 * TemporalQuery provides temporal logic operators over graph history.
 *
 * Constructed by WarpRuntime and exposed via `graph.temporal`.
 * Both methods are async because they need to load patches from Git.
 */
export class TemporalQuery {
  private readonly _loadAllPatches: () => Promise<PatchEntry[]>;
  private readonly _admission: ReferenceAdmissionPolicy;

  /**
   * Creates a TemporalQuery over the patches that `loadAllPatches` gives in causal order.
   * `admission` is the runtime's owned-reference policy; the replay runs
   * admission under it (#1313); an absent policy is a closed one.
   */
  constructor(options: {
    loadAllPatches: () => Promise<PatchEntry[]>;
    admission?: ReferenceAdmissionPolicy;
  }) {
    this._loadAllPatches = options.loadAllPatches;
    this._admission = ReferenceAdmissionPolicy.orClosed(options.admission);
  }

  /**
   * Tests whether a predicate holds at every tick since `since`.
   *
   * Replays every patch. After each patch at or after `since`, builds the
   * node snapshot and tests the predicate. Returns true only
   * if the predicate returned true at every tick where the node existed.
   *
   * Returns false if the node never existed in the range.
   *
   * @param nodeId - The node ID to evaluate
   * @param predicate - Predicate receiving node snapshot `{ id, exists, props }`. Should return boolean.
   * @param options - Options
   * @returns True if predicate held at every tick
   *
   * @example
   * const result = await graph.temporal.always(
   *   'user:alice',
   *   n => n.props.status === 'active',
   *   { since: 0 }
   * );
   */
  async always(
    nodeId: string,
    predicate: (snapshot: NodeSnapshot) => boolean,
    options: { since?: number } = {},
  ): Promise<boolean> {
    let existed = false;
    for await (const snapshot of this._snapshots(nodeId, options.since ?? 0)) {
      existed = true;
      if (!predicate(snapshot)) {
        return false;
      }
    }
    return existed;
  }

  /**
   * Tests whether a predicate holds at some tick since `since`.
   *
   * Replays every patch. After each patch at or after `since`, builds the
   * node snapshot and tests the predicate. Returns true as
   * soon as the predicate returns true at any tick.
   *
   * @param nodeId - The node ID to evaluate
   * @param predicate - Predicate receiving node snapshot `{ id, exists, props }`. Should return boolean.
   * @param options - Options
   * @returns True if predicate held at any tick
   *
   * @example
   * const result = await graph.temporal.eventually(
   *   'user:alice',
   *   n => n.props.status === 'merged',
   *   { since: 0 }
   * );
   */
  async eventually(
    nodeId: string,
    predicate: (snapshot: NodeSnapshot) => boolean,
    options: { since?: number } = {},
  ): Promise<boolean> {
    for await (const snapshot of this._snapshots(nodeId, options.since ?? 0)) {
      if (predicate(snapshot)) {
        return true;
      }
    }
    return false;
  }

  /** The node after each patch at or after `since` where it exists; a caller that stops early applies no later patch. */
  private async *_snapshots(nodeId: string, since: number): AsyncGenerator<NodeSnapshot, void, undefined> {
    const state = createEmptyState();
    for (const { patch, sha } of await this._loadAllPatches()) {
      applyFast(state, patch, sha, this._admission);
      const snapshot = patch.lamport >= since ? extractNodeSnapshot(state, nodeId) : null;
      if (snapshot?.exists === true) {
        yield snapshot;
      }
    }
  }
}
