import { decodeEdgeKey } from '../KeyCodec.ts';
import { requireCodec } from '../codec/CodecRequirement.ts';
import { requireCrypto } from '../crypto/CryptoRequirement.ts';
import type CodecPort from '../../../ports/CodecPort.ts';
import type CryptoPort from '../../../ports/CryptoPort.ts';
import type { WarpState } from '../JoinReducer.ts';
import WarpStateClass, { type NodePropertyEntry } from './WarpState.ts';
import { isStaleNodeRegisterIn } from './NodeLifecycle.ts';
import type { PropValue } from '../../types/PropValue.ts';

/**
 * State serialization and hashing for the current WARP state
 *
 * Provides visibility predicates for determining what is visible in the graph,
 * canonical state serialization for deterministic hashing, and state hash computation.
 *
 * Current state uses ORSet-based state rather than LWW registers for nodeAlive/edgeAlive.
 *
 * @module StateSerializer
 * @see WARP Spec Section 8.3 (Visibility)
 * @see WARP Spec Section 10.3 (Canonical Serialization)
 */

// ============================================================================
// Visibility Predicates (WARP spec Section 8.3)
// ============================================================================

/**
 * Checks if a node is visible (present in the ORSet).
 */
export function nodeVisible(state: WarpState, nodeId: string): boolean {
  return state.nodeAlive.contains(nodeId);
}

/**
 * Checks if an edge is visible.
 * Edge is visible if: edge is in ORSet AND both endpoints are visible.
 */
export function edgeVisible(state: WarpState, edgeKey: string): boolean {
  if (!state.edgeAlive.contains(edgeKey)) { return false; }
  const { from, to } = decodeEdgeKey(edgeKey);
  return nodeVisible(state, from) && nodeVisible(state, to);
}

/**
 * Checks if a property is visible.
 * Property is visible if the owning node is visible and no remove of the
 * node sorts after the register.
 * Callers obtain entries from WarpState property iterators — prop existence is implied.
 */
export function propertyVisible(state: WarpState, entry: NodePropertyEntry): boolean {
  return !entry.register.cleared
    && nodeVisible(state, entry.nodeId)
    && !isStaleNodeRegisterIn(state, entry.nodeId, entry.register.eventId);
}

// ============================================================================
// Canonical State Serialization (WARP spec Section 10.3)
// ============================================================================

export interface StateProjection {
  nodes: string[];
  edges: Array<{ from: string; to: string; label: string }>;
  props: Array<{ node: string; key: string; value: PropValue }>;
}

/**
 * Serializes state to canonical CBOR bytes.
 * Only includes VISIBLE projection with stable ordering.
 */
export function serializeState(state: WarpState, options: { codec: CodecPort }): Uint8Array {
  const projection = projectState(state);
  return requireCodec(options?.codec, 'serializeState').encode(projection);
}

/**
 * Projects a materialized state into its visible graph projection.
 */
export function projectState(state: WarpState): StateProjection {
  const nodes = [...state.nodeAlive.elements()].sort();

  const visibleEdges: Array<{ from: string; to: string; label: string }> = [];
  for (const edgeKey of state.edgeAlive.elements()) {
    if (edgeVisible(state, edgeKey)) {
      visibleEdges.push(decodeEdgeKey(edgeKey));
    }
  }
  visibleEdges.sort((a, b) => {
    if (a.from !== b.from) { return a.from < b.from ? -1 : 1; }
    if (a.to !== b.to) { return a.to < b.to ? -1 : 1; }
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });

  const visibleProps: Array<{ node: string; key: string; value: PropValue }> = [];
  for (const entry of WarpStateClass.nodePropertiesFromState(state)) {
    if (propertyVisible(state, entry)) {
      visibleProps.push({ node: entry.nodeId, key: entry.key, value: entry.register.value });
    }
  }
  visibleProps.sort((a, b) => {
    if (a.node !== b.node) { return a.node < b.node ? -1 : 1; }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return { nodes, edges: visibleEdges, props: visibleProps };
}

interface StateHashOptions {
  crypto: CryptoPort;
  codec: CodecPort;
}

/**
 * Computes SHA-256 hash of canonical state bytes.
 */
export async function computeStateHash(state: WarpState, options: StateHashOptions): Promise<string> {
  const c = requireCrypto(options?.crypto, 'computeStateHash');
  const serialized = serializeState(state, { codec: requireCodec(options?.codec, 'computeStateHash') });
  return await c.hash('sha256', serialized);
}

/**
 * Deserializes state from CBOR bytes.
 * Note: This reconstructs the visible projection only.
 */
export function deserializeState(buffer: Uint8Array, options: { codec: CodecPort }): StateProjection {
  const c = requireCodec(options?.codec, 'deserializeState');
  return c.decode(buffer);
}

// ============================================================================
// Full State Serialization (for BTR replay)
// ============================================================================

// Re-export from CheckpointSerializer for compatibility.
// Both BTR and Checkpoint use the same canonical full-state format.
export {
  serializeFullState,
  deserializeFullState,
} from './CheckpointSerializer.ts';
