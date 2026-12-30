/**
 * WarpState — the core CRDT materialized state object.
 *
 * Holds the alive sets (OR-Set for nodes and edges), property registers
 * (LWW), the observed version vector frontier, and the birth and remove
 * events that decide which property registers are current.
 *
 * @module domain/services/state/WarpState
 */

import ORSet from '../../crdt/ORSet.ts';
import VersionVector from '../../crdt/VersionVector.ts';
import { LWWRegister, lwwMax } from '../../crdt/LWW.ts';
import type { EventId } from '../../utils/EventId.ts';
import type LegacyEventId from '../../utils/LegacyEventId.ts';
import { isStaleEdgeRegisterIn } from './ElementLifecycle.ts';
import { isStaleNodeRegisterIn } from './NodeLifecycle.ts';
import { copyStateLifecycle, joinStateLifecycles, type StateLifecycleSource } from './StateLifecycle.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type AttachmentRecord from '../../graph/AttachmentRecord.ts';
import EdgeId from '../../graph/EdgeId.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import NodeId from '../../graph/NodeId.ts';
import NodeRecord from '../../graph/NodeRecord.ts';
import { sweepDeadProperties } from './deadPropertySweep.ts';
import ReferenceState from '../../graph/reference/ReferenceState.ts';
import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { attachmentRecordForProperty, compareAttachmentRecords } from './stateAttachmentRecords.ts';
import { decodeEdgeKey, tryDecodeEdgePropKey, decodePropKey, encodeEdgePropKey, encodePropKey, isEdgePropKey } from '../KeyCodec.ts';
import type { PropValue } from '../../types/PropValue.ts';

/** Decoded node property entry yielded by WarpState.nodeProperties(). */
export type NodePropertyEntry = {
  readonly encodedKey: string;
  readonly nodeId: string;
  readonly key: string;
  readonly register: LWWRegister<PropValue>;
};

/** Decoded edge property entry yielded by WarpState.edgeProperties(). */
export type EdgePropertyEntry = {
  readonly encodedKey: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly key: string;
  readonly register: LWWRegister<PropValue>;
};

/** Constructor fields; absent lifecycle maps start empty. Graph references are required, so no rebuild drops them silently. */
export type WarpStateFields = StateLifecycleSource & {
  readonly nodeAlive: ORSet;
  readonly edgeAlive: ORSet;
  readonly prop: Map<string, LWWRegister<PropValue>>;
  readonly observedFrontier: VersionVector;
  /** Graph references (#819); a source without references passes `ReferenceState.empty()`. */
  readonly references: ReferenceState;
};

export type WarpStatePropertyRegisterSource = {
  readonly prop: Map<string, LWWRegister<PropValue>>;
};

/**
 * The CRDT materialized state for a WARP graph.
 *
 * This is an entity, not a frozen value object: reduce paths mutate a
 * live instance in place for performance, then callers clone or snapshot
 * before handing state to consumers that expect isolation.
 */
export default class WarpState {
  nodeAlive: ORSet;
  edgeAlive: ORSet;
  private prop: Map<string, LWWRegister<PropValue>>;
  observedFrontier: VersionVector;
  /** EdgeKey → EventId of most recent EdgeAdd (for clean-slate prop visibility). */
  edgeBirthEvent: Map<string, EventId | LegacyEventId>;
  /** Node lifecycle records and edge removes; each map is described on StateLifecycleSource. */
  nodeBirthEvent: Map<string, EventId>;
  nodeClearEvent: Map<string, EventId>;
  nodePendingRemoveEvents: Map<string, readonly EventId[]>;
  edgeRemoveEvent: Map<string, EventId>;
  /** Ownership facts and live reference values (#819); removal and reclamation never clear them. */
  readonly references: ReferenceState;

  constructor(fields: WarpStateFields) {
    this.nodeAlive = fields.nodeAlive;
    this.edgeAlive = fields.edgeAlive;
    this.prop = fields.prop;
    this.observedFrontier = fields.observedFrontier;
    this.edgeBirthEvent = fields.edgeBirthEvent ?? new Map<string, EventId | LegacyEventId>();
    this.nodeBirthEvent = fields.nodeBirthEvent ?? new Map<string, EventId>();
    this.nodeClearEvent = fields.nodeClearEvent ?? new Map<string, EventId>();
    this.nodePendingRemoveEvents = fields.nodePendingRemoveEvents ?? new Map<string, readonly EventId[]>();
    this.edgeRemoveEvent = fields.edgeRemoveEvent ?? new Map<string, EventId>();
    if (!(fields.references instanceof ReferenceState)) {
      throw new GraphReferenceError('A WarpState needs its graph references', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.references = fields.references;
  }

  /** Creates an empty state with fresh OR-Sets and version vector. */
  static empty(): WarpState {
    return new WarpState({
      nodeAlive: ORSet.empty(),
      edgeAlive: ORSet.empty(),
      prop: new Map(),
      observedFrontier: VersionVector.empty(),
      references: ReferenceState.empty(),
    });
  }

  /**
   * Returns true when the property register sorts before the node's
   * retained removal clear. Stale registers are never visible
   * and never become visible again, so garbage collection may delete them.
   */
  isStaleNodeRegister(nodeId: string, register: LWWRegister<PropValue>): boolean {
    return isStaleNodeRegisterIn(this, nodeId, register.eventId);
  }

  /**
   * Returns true when an edge property register predates the edge's latest
   * add or remove. Same monotone contract as `isStaleNodeRegister`.
   */
  isStaleEdgeRegister(edgeKey: string, register: LWWRegister<PropValue>): boolean {
    return isStaleEdgeRegisterIn(this, edgeKey, register.eventId);
  }

  /** Returns live graph nodes as deterministic runtime-backed records. */
  nodeRecords(): readonly NodeRecord[] {
    const nodeIds = this.nodeAlive.elements().sort(compareStrings);
    const records = nodeIds.map((nodeId) => NodeRecord.fromLegacyNodeId(nodeId));
    return Object.freeze(records);
  }

  /** Returns the live graph node record for the given id, if present. */
  getNodeRecord(nodeId: string | NodeId): NodeRecord | null {
    const id = normalizeNodeId(nodeId);
    if (!this.nodeAlive.contains(id.toString())) {
      return null;
    }
    return NodeRecord.fromLegacyNodeId(id.toString());
  }

  /** Returns true when the given node id has a live graph node record. */
  hasNodeRecord(nodeId: string | NodeId): boolean {
    return this.getNodeRecord(nodeId) !== null;
  }

  /** Returns the total number of stored property registers (node + edge). */
  propSize(): number {
    return this.prop.size;
  }

  /** Returns true when the given encoded prop key has a stored register. */
  hasProp(encodedKey: string): boolean {
    return this.prop.has(encodedKey);
  }

  /** Returns true when the given node has a stored property register for the key. */
  hasNodeProp(nodeId: string, key: string): boolean {
    return this.prop.has(encodePropKey(nodeId, key));
  }

  /** Returns the property register for a node property, or undefined if absent. */
  getNodeProp(nodeId: string, key: string): LWWRegister<PropValue> | undefined {
    return this.prop.get(encodePropKey(nodeId, key));
  }

  /** Returns the property register for an edge property, or undefined if absent. */
  getEdgeProp(from: string, to: string, label: string, key: string): LWWRegister<PropValue> | undefined {
    return this.prop.get(encodeEdgePropKey(from, to, label, key));
  }

  /** Returns the property register for an already-encoded key, or undefined if absent. */
  getEncodedProp(encodedKey: string): LWWRegister<PropValue> | undefined {
    return this.prop.get(encodedKey);
  }

  /**
   * LWW-max write: updates the register for an already-encoded key if the
   * incoming event wins the last-writer-wins comparison. `previous` is the
   * previous-version link of the write (#1334); the register keeps it.
   */
  mutatePropLWW(encodedKey: string, eventId: EventId, value: PropValue, previous?: readonly EventId[]): void {
    const current = this.prop.get(encodedKey);
    const winner = lwwMax(current, LWWRegister.set(eventId, value, previous));
    this.prop.set(encodedKey, winner);
  }

  /**
   * LWW-max clear: records a cleared register tombstone for an already-encoded
   * key if the incoming event wins the last-writer-wins comparison. The
   * tombstone keeps `previous`, the previous-version link of the clear (#1652).
   */
  clearPropLWW(encodedKey: string, eventId: EventId, previous?: readonly EventId[]): void {
    const current = this.prop.get(encodedKey);
    const winner = lwwMax(current, LWWRegister.clear<PropValue>(eventId, previous));
    this.prop.set(encodedKey, winner);
  }

  /** LWW-max write for callers that already hold a validated property register. */
  mutatePropRegisterLWW(encodedKey: string, register: LWWRegister<PropValue>): void {
    const current = this.prop.get(encodedKey);
    const winner = lwwMax(current, register);
    this.prop.set(encodedKey, winner);
  }

  /** Reclaims permanently dominated registers; retains membership and lifecycle evidence. */
  compactDeadProperties(): number {
    return sweepDeadProperties({
      prop: this.prop,
      nodeClearEvent: this.nodeClearEvent,
      edgeRemoveEvent: this.edgeRemoveEvent,
      edgeBirthEvent: this.edgeBirthEvent,
    });
  }

  /** Yields every node property register with decoded identity. */
  *nodeProperties(): Generator<NodePropertyEntry> {
    for (const [encodedKey, register] of this.prop) {
      if (!isEdgePropKey(encodedKey)) {
        const decoded = decodePropKey(encodedKey);
        yield { encodedKey, nodeId: decoded.nodeId, key: decoded.propKey, register };
      }
    }
  }

  /** Yields every edge property register with decoded identity. */
  *edgeProperties(): Generator<EdgePropertyEntry> {
    for (const [encodedKey, register] of this.prop) {
      const decoded = tryDecodeEdgePropKey(encodedKey);
      if (decoded !== null) {
        yield { encodedKey, from: decoded.from, to: decoded.to, label: decoded.label, key: decoded.propKey, register };
      }
    }
  }

  /**
   * Yields node property entries from a raw prop map.
   * Use when a prop map is available but WarpState is not (e.g. stream sessions).
   */
  static *nodePropertiesFromMap(prop: Map<string, LWWRegister<PropValue>>): Generator<NodePropertyEntry> {
    for (const [encodedKey, register] of prop) {
      if (!isEdgePropKey(encodedKey)) {
        const decoded = decodePropKey(encodedKey);
        yield { encodedKey, nodeId: decoded.nodeId, key: decoded.propKey, register };
      }
    }
  }

  /**
   * Yields node property entries from either a live WarpState or a structural
   * state snapshot whose prop map has not been hydrated into WarpState yet.
   */
  static *nodePropertiesFromState(state: WarpState | WarpStatePropertyRegisterSource): Generator<NodePropertyEntry> {
    for (const [encodedKey, register] of WarpState.allPropEntriesFromState(state)) {
      if (!isEdgePropKey(encodedKey)) {
        const decoded = decodePropKey(encodedKey);
        yield { encodedKey, nodeId: decoded.nodeId, key: decoded.propKey, register };
      }
    }
  }

  /**
   * Yields edge property entries from a raw prop map.
   * Use when a prop map is available but WarpState is not (e.g. stream sessions).
   */
  static *edgePropertiesFromMap(prop: Map<string, LWWRegister<PropValue>>): Generator<EdgePropertyEntry> {
    for (const [encodedKey, register] of prop) {
      const decoded = tryDecodeEdgePropKey(encodedKey);
      if (decoded !== null) {
        yield { encodedKey, from: decoded.from, to: decoded.to, label: decoded.label, key: decoded.propKey, register };
      }
    }
  }

  /**
   * Yields edge property entries from either a live WarpState or a structural
   * state snapshot whose prop map has not been hydrated into WarpState yet.
   */
  static *edgePropertiesFromState(state: WarpState | WarpStatePropertyRegisterSource): Generator<EdgePropertyEntry> {
    for (const [encodedKey, register] of WarpState.allPropEntriesFromState(state)) {
      const decoded = tryDecodeEdgePropKey(encodedKey);
      if (decoded !== null) {
        yield { encodedKey, from: decoded.from, to: decoded.to, label: decoded.label, key: decoded.propKey, register };
      }
    }
  }

  /** Yields all prop entries (node + edge) with their encoded keys, for checkpoint serialization. */
  *allPropEntries(): Generator<[string, LWWRegister<PropValue>]> {
    for (const [key, register] of this.prop) {
      yield [key, register];
    }
  }

  /**
   * Yields all prop entries from either a live WarpState or a structural state
   * snapshot whose prop map has not been hydrated into WarpState yet.
   */
  static *allPropEntriesFromState(state: WarpState | WarpStatePropertyRegisterSource): Generator<[string, LWWRegister<PropValue>]> {
    if (state instanceof WarpState) {
      for (const [key, register] of state.prop) {
        yield [key, register];
      }
      return;
    }
    for (const [key, register] of state.prop) {
      yield [key, register];
    }
  }

  /** Returns visible graph edges as deterministic runtime-backed records. */
  edgeRecords(): readonly EdgeRecord[] {
    const records: EdgeRecord[] = [];
    for (const edgeKey of this.edgeAlive.elements()) {
      const edge = decodeEdgeKey(edgeKey);
      if (!this.hasNodeRecord(edge.from) || !this.hasNodeRecord(edge.to)) {
        continue;
      }
      records.push(EdgeRecord.fromLegacyEdge(edge));
    }
    records.sort(compareEdgeRecords);
    return Object.freeze(records);
  }

  /** Returns the visible graph edge record for the given id, if present. */
  getEdgeRecord(edgeId: string | EdgeId): EdgeRecord | null {
    const id = normalizeEdgeId(edgeId);
    for (const record of this.edgeRecords()) {
      if (record.id.equals(id)) {
        return record;
      }
    }
    return null;
  }

  /** Returns true when the given edge id has a visible graph edge record. */
  hasEdgeRecord(edgeId: string | EdgeId): boolean {
    return this.getEdgeRecord(edgeId) !== null;
  }

  /** Returns visible node and edge payloads as deterministic attachment records. */
  attachmentRecords(): readonly AttachmentRecord[] {
    const records: AttachmentRecord[] = [];
    for (const [propKey, register] of this.prop) {
      const record = attachmentRecordForProperty(this, propKey, register);
      if (record !== null) {
        records.push(record);
      }
    }
    records.sort(compareAttachmentRecords);
    return Object.freeze(records);
  }

  /** Creates a deep clone with independent data structures. */
  clone(): WarpState {
    return new WarpState({
      nodeAlive: this.nodeAlive.clone(),
      edgeAlive: this.edgeAlive.clone(),
      prop: new Map(this.prop),
      observedFrontier: this.observedFrontier.clone(),
      ...copyStateLifecycle(this),
      references: this.references.clone(),
    });
  }

  /**
   * Normalizes a plain-object or deserialized state into a live
   * `WarpState` instance with cloned inner structures. Used by the
   * reducer and checkpoint loader to accept either class instances or
   * hydrated POJOs at the boundary.
   */
  static cloneFromSnapshot(state: WarpState | WarpStateFields): WarpState {
    if (state instanceof WarpState) {
      return state.clone();
    }
    return new WarpState({
      nodeAlive: state.nodeAlive.clone(),
      edgeAlive: state.edgeAlive.clone(),
      prop: new Map(state.prop),
      observedFrontier: state.observedFrontier.clone(),
      ...copyStateLifecycle(state),
      references: state.references.clone(),
    });
  }

  /**
   * CRDT join with another state. Pure — does not mutate either input.
   * Components merge as:
   * - `nodeAlive` / `edgeAlive`: OR-Set join
   * - `prop`: LWW-Max per key
   * - `observedFrontier`: VersionVector merge (component-wise max)
   * - birth, clear and remove events: StateLifecycle join
   */
  join(other: WarpState): WarpState {
    return new WarpState({
      nodeAlive: this.nodeAlive.join(other.nodeAlive),
      edgeAlive: this.edgeAlive.join(other.edgeAlive),
      prop: WarpState._mergeProps(this.prop, other.prop),
      observedFrontier: this.observedFrontier.merge(other.observedFrontier),
      ...joinStateLifecycles(this, other),
      references: this.references.join(other.references),
    });
  }

  /**
   * Folds a patch's context version vector AND its own dot
   * (writer, lamport) into this state's `observedFrontier`. Mutates
   * `this.observedFrontier` in place.
   */
  foldPatch(patch: {
    readonly writer: string;
    readonly lamport: number;
    readonly context: VersionVector | Map<string, number> | Record<string, number> | null | undefined;
  }): void {
    const contextVV = patch.context instanceof VersionVector
      ? patch.context
      : VersionVector.from(patch.context ?? {});
    this.observedFrontier = this.observedFrontier.merge(contextVV);
    const current = this.observedFrontier.get(patch.writer) ?? 0;
    if (patch.lamport > current) {
      this.observedFrontier.set(patch.writer, patch.lamport);
    }
  }

  /** LWW-Max merge of two property maps. */
  private static _mergeProps(
    a: Map<string, LWWRegister<PropValue>>,
    b: Map<string, LWWRegister<PropValue>>,
  ): Map<string, LWWRegister<PropValue>> {
    const result = new Map(a);
    for (const [key, regB] of b) {
      const regA = result.get(key);
      const winner = lwwMax(regA, regB);
      result.set(key, winner);
    }
    return result;
  }
}

/** Normalizes an edge id carrier for state record reads. */
function normalizeEdgeId(value: string | EdgeId): EdgeId {
  if (value instanceof EdgeId) {
    return value;
  }
  return new EdgeId(value);
}

/** Normalizes a node id carrier for state record reads. */
function normalizeNodeId(value: string | NodeId): NodeId {
  if (value instanceof NodeId) {
    return value;
  }
  return new NodeId(value);
}

/** Compares edge records by deterministic id order. */
function compareEdgeRecords(left: EdgeRecord, right: EdgeRecord): number {
  return compareStrings(left.id.toString(), right.id.toString());
}
