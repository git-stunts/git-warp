import PatchError from '../errors/PatchError.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import EdgeRemove from '../types/ops/EdgeRemove.ts';
import NodeRemove from '../types/ops/NodeRemove.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import type BoundedNodeRemovalBasis from './BoundedNodeRemovalBasis.ts';
import ConeWriteBasis from './cone/ConeWriteBasis.ts';
import type InWriteAddDots from './InWriteAddDots.ts';
import { encodeEdgeKey } from './KeyCodec.ts';
import NodeRemovalObservation from './NodeRemovalObservation.ts';
import { assertObservedDotsForRemove } from './PatchBuilderValidation.ts';
import type SharedDotRemovalGuard from './SharedDotRemovalGuard.ts';
import type WarpState from './state/WarpState.ts';

/** What the removal runtime shares with its patch builder. */
export type PatchBuilderRemovalContext = {
  readonly getSnapshotState: () => WarpState | null;
  readonly getWriteBasis: () => BoundedNodeRemovalBasis | ConeWriteBasis | null;
  readonly deletePolicy: 'reject' | 'cascade' | 'warn';
  readonly logger: LoggerPort;
  readonly removalGuard: SharedDotRemovalGuard;
  readonly nodeAddDots: InWriteAddDots;
  readonly edgeAddDots: InWriteAddDots;
  readonly nodesRemoved: Set<string>;
  readonly edgesRemoved: Set<string>;
  readonly observedOperands: Set<string>;
  readonly ops: PatchOp[];
  /**
   * Throws when one removal call would invalidate an observed ownership fact (#819). A node removal
   * names only its node: every edge that its cascade removes is incident to it, so an owned edge
   * among them is refused as an endpoint removal.
   */
  readonly guardOwnership: (removal: OwnershipRemovalIntent) => void;
};

/** The nodes and edges that one removal call names. */
export type OwnershipRemovalIntent = {
  readonly nodes: readonly string[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly label: string }[];
};

/**
 * The removal part of a patch builder: it lowers a node or edge removal into
 * the remove operations that observe the dots the write saw, from the write
 * basis or else from materialized state, and records them. A call whose
 * operations would invalidate an observed ownership fact records nothing.
 */
export default class PatchBuilderRemovalRuntime {
  readonly #context: PatchBuilderRemovalContext;

  constructor(context: PatchBuilderRemovalContext) {
    this.#context = context;
  }

  /** Records the removal of `nodeId`, with the cascade its delete policy asks for. */
  removeNode(nodeId: string): void {
    const basis = this.#context.getWriteBasis();
    const state = this.#context.getSnapshotState();
    const observation = basis !== null
      ? basis.node(nodeId)
      : state === null ? null : NodeRemovalObservation.fromState(state, nodeId);
    if (observation === null) { throw new PatchError(`Cannot remove node '${nodeId}': graph must be materialized or a bounded removal basis prepared`, { code: 'E_PATCH_NO_STATE' }); }
    this.#context.guardOwnership({ nodes: [nodeId], edges: [] });
    const ops = observation.withAddDots(this.#inWriteDots(this.#context.nodeAddDots, nodeId)).operations(this.#context.deletePolicy, this.#context.logger);
    for (const op of ops) {
      this.#record(op);
    }
  }

  /** Records the removal of one edge. */
  removeEdge(from: string, to: string, label: string): void {
    const edgeKey = encodeEdgeKey(from, to, label);
    const observedDots = [...new Set([...this.#edgeRemovalDots(from, to, label), ...this.#inWriteDots(this.#context.edgeAddDots, edgeKey)])];
    assertObservedDotsForRemove(observedDots, 'edge', { edgeKey });
    this.#context.guardOwnership({ nodes: [], edges: [{ from, to, label }] });
    this.#record(new EdgeRemove({ from, to, label, observedDots }));
  }

  /** Add dots this write issued itself, which only a cone write's remove observes. */
  #inWriteDots(dots: InWriteAddDots, element: string): readonly string[] {
    return this.#context.getWriteBasis() instanceof ConeWriteBasis ? dots.of(element) : [];
  }

  /** The dots an edge remove observes: from the cone write basis, else from materialized state. */
  #edgeRemovalDots(from: string, to: string, label: string): Iterable<string> {
    const basis = this.#context.getWriteBasis();
    if (basis instanceof ConeWriteBasis) { return basis.edgeDots(from, to, label); }
    const state = this.#context.getSnapshotState();
    if (!state) { throw new PatchError(`Cannot remove edge '${from}->${to}' (${label}): graph must be materialized before removing edges`, { code: 'E_PATCH_NO_STATE' }); }
    return state.edgeAlive.getDots(encodeEdgeKey(from, to, label));
  }

  #record(op: NodeRemove | EdgeRemove): void {
    this.#context.removalGuard.check(op);
    const operand = op instanceof NodeRemove ? op.node : encodeEdgeKey(op.from, op.to, op.label);
    const removed = op instanceof NodeRemove ? this.#context.nodesRemoved : this.#context.edgesRemoved;
    removed.add(operand);
    this.#context.ops.push(op);
    this.#context.observedOperands.add(operand);
  }
}
