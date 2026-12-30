import type RefPort from '../../ports/RefPort.ts';
import type PatchJournalPort from '../../ports/PatchJournalPort.ts';
import { Dot } from '../crdt/Dot.ts';
import { LWWRegister } from '../crdt/LWW.ts';
import ORSet from '../crdt/ORSet.ts';
import VersionVector from '../crdt/VersionVector.ts';
import PatchError from '../errors/PatchError.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';
import NodeRemove from '../types/ops/NodeRemove.ts';
import EdgeAdd from '../types/ops/EdgeAdd.ts';
import EdgeRemove from '../types/ops/EdgeRemove.ts';
import PropSet from '../types/ops/PropSet.ts';
import NodePropSet from '../types/ops/NodePropSet.ts';
import PropertyClear from '../types/ops/PropertyClear.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import OwnershipFactSet from '../graph/reference/OwnershipFactSet.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import { EventId } from '../utils/EventId.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../utils/RefLayout.ts';
import { graphFrontierCoordinateRef } from './admission/GraphCoordinateRef.ts';
import { decodeEdgeKey, encodeEdgeKey } from './KeyCodec.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import NodeRemovalObservation from './NodeRemovalObservation.ts';
import readWriterTip from './readWriterTip.ts';
import { emptyNodeLifecycle, isStaleNodeRegisterIn, recordNodeAdd, recordNodeRemove } from './state/NodeLifecycle.ts';
import type ObservedWriteFrontier from '../types/ObservedWriteFrontier.ts';

export const MAX_REMOVAL_BASIS_WRITERS = 1024;
export const MAX_REMOVAL_BASIS_PATCHES = 10_000;
export const MAX_REMOVAL_BASIS_OPERATIONS = 50_000;
export const MAX_REMOVAL_BASIS_MEMBERS = 50_000;
export const MAX_REMOVAL_BASIS_TEXT_UNITS = 8 * 1024 * 1024;

/** Bounded journal observation; retains membership dots and property names, never values. */
export default class BoundedNodeRemovalBasis {
  readonly #nodes = ORSet.empty();
  readonly #edges = ORSet.empty();
  readonly #properties = new Map<string, Map<string, LWWRegister<null>>>();
  readonly #lifecycle = emptyNodeLifecycle();
  #facts = OwnershipFactSet.unbound();
  readonly #targets: ReadonlySet<string>;
  #context = VersionVector.empty();
  #lamport = 0;
  #members = 0;
  #textUnits = 0;
  readonly coordinateRef: string;

  private constructor(targets: ReadonlySet<string>, coordinateRef: string) {
    for (const target of targets) { this.#chargeText(target); }
    this.#targets = new Set(targets);
    this.coordinateRef = coordinateRef;
    Object.freeze(this);
  }

  static async capture(fields: {
    readonly refs: RefPort;
    readonly journal: PatchJournalPort;
    readonly graphName: string;
    readonly writerId: string;
    readonly expectedParentSha: string | null;
    readonly targets: ReadonlySet<string>;
    readonly observation?: ObservedWriteFrontier | undefined;
  }): Promise<BoundedNodeRemovalBasis> {
    const frontier = fields.observation === undefined
      ? await captureFrontier(fields) : fields.observation.frontier();
    if (frontier.size > MAX_REMOVAL_BASIS_WRITERS) { throw budgetExceeded(); }
    if (fields.expectedParentSha === null) { frontier.delete(fields.writerId); }
    else { frontier.set(fields.writerId, fields.expectedParentSha); }
    const basis = new BoundedNodeRemovalBasis(fields.targets, graphFrontierCoordinateRef(fields.graphName, frontier));
    await basis.#replay(fields.journal, frontier);
    return basis;
  }

  get lamport(): number { return this.#lamport; }
  context(): VersionVector { return this.#context.clone(); }

  /** Every ownership fact in the replayed history, which the removal guard checks (#819). */
  ownershipFacts(): OwnershipFactSet { return this.#facts; }

  containsNode(nodeId: string): boolean {
    return this.#targets.has(nodeId) && this.#nodes.contains(nodeId);
  }

  containsEdge(from: string, to: string, label: string): boolean {
    return (this.#targets.has(from) || this.#targets.has(to))
      && this.#edges.contains(encodeEdgeKey(from, to, label));
  }

  /** The live add dots of a target node in code-unit order; none for a node outside the targets or not alive. */
  nodeDots(nodeId: string): readonly string[] {
    return this.containsNode(nodeId) ? Object.freeze([...this.#nodes.getDots(nodeId)].sort(compareStrings)) : Object.freeze([]);
  }

  /** The live add dots of an edge incident to a target node, in code-unit order. */
  edgeDots(from: string, to: string, label: string): readonly string[] {
    return Object.freeze([...this.#edges.getDots(encodeEdgeKey(from, to, label))].sort(compareStrings));
  }

  /** Visible property keys on a target node at this basis, in code-unit order. */
  visibleNodeKeys(nodeId: string): readonly string[] {
    if (!this.containsNode(nodeId)) {
      return Object.freeze([]);
    }
    const entries = [...(this.#properties.get(nodeId) ?? [])];
    const keys = entries
      .filter(([, register]) => this.#isVisibleProperty(nodeId, register))
      .map(([key]) => key);
    return Object.freeze(keys.sort(compareStrings));
  }

  #isVisibleProperty(nodeId: string, register: LWWRegister<null>): boolean {
    return !register.cleared && !isStaleNodeRegisterIn(this.#lifecycle, nodeId, register.eventId);
  }

  node(nodeId: string): NodeRemovalObservation {
    if (!this.#targets.has(nodeId)) {throw budgetExceeded();}
    const edges = this.#edges.elements().filter((key) => {
      const edge = decodeEdgeKey(key);
      return edge.from === nodeId || edge.to === nodeId;
    });
    return new NodeRemovalObservation(
      new NodeRemove(nodeId, [...this.#nodes.getDots(nodeId)].sort()),
      edges.sort().map((key) => new EdgeRemove({ ...decodeEdgeKey(key), observedDots: [...this.#edges.getDots(key)].sort() })),
      this.visibleNodeKeys(nodeId).length,
    );
  }

  async #replay(journal: PatchJournalPort, frontier: ReadonlyMap<string, string>): Promise<void> {
    const counts = { patches: 0, operations: 0 };
    for (const [writer, sha] of frontier) {
      await this.#replayWriter({ journal, writer, sha, counts });
    }
  }

  async #replayWriter(input: {
    readonly journal: PatchJournalPort;
    readonly writer: string;
    readonly sha: string;
    readonly counts: { patches: number; operations: number };
  }): Promise<void> {
    for await (const entry of input.journal.scanPatchHistory(input.writer, input.sha)) {
      input.counts.patches += 1;
      input.counts.operations += entry.patch.ops.length;
      requireReplayBounds(input.counts.patches, input.counts.operations);
      this.#replayEntry(entry);
    }
  }

  #replayEntry(entry: { readonly sha: string; readonly patch: { readonly lamport: number; readonly writer: string; readonly context: VersionVector | Record<string, number>; readonly ops: readonly PatchOp[] } }): void {
    this.#lamport = Math.max(this.#lamport, entry.patch.lamport);
    const context = VersionVector.from(entry.patch.context);
    for (const [writerId] of context) { this.#chargeText(writerId); }
    this.#context = this.#context.merge(context);
    entry.patch.ops.forEach((op, opIndex) => {
      this.#observe(op, new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, opIndex));
    });
  }

  #observe(op: PatchOp, eventId: EventId): void {
    if (op instanceof NodeAdd || op instanceof EdgeAdd) {
      this.#context.set(op.dot.writerId, Math.max(this.#context.get(op.dot.writerId) ?? 0, op.dot.counter));
    }
    this.#observeMembership(op, eventId);
    this.#observePropertyName(op, eventId);
    this.#observeOwnership(op);
  }

  #observeOwnership(op: PatchOp): void {
    if (op instanceof ReferenceAttach && op.fact !== null) { this.#facts = this.#facts.with(op.fact); }
  }

  #observeMembership(op: PatchOp, eventId: EventId): void {
    if (op instanceof NodeAdd) {
      this.#observeNodeAdd(op, eventId);
    } else if (op instanceof NodeRemove) {
      this.#observeNodeRemove(op, eventId);
    } else {
      this.#observeEdge(op);
    }
  }

  #observeNodeAdd(op: NodeAdd, eventId: EventId): void {
    if (!this.#targets.has(op.node)) { return; }
    this.#chargeText(op.node, Dot.encode(op.dot));
    this.#nodes.add(op.node, op.dot);
    recordNodeAdd(this.#lifecycle, op.node, eventId);
  }

  #observeNodeRemove(op: NodeRemove, eventId: EventId): void {
    const dots = this.#removedDots(op.observedDots);
    this.#nodes.remove(dots);
    if (dots.size > 0 && this.#targets.has(op.node)) {
      recordNodeRemove(this.#lifecycle, op.node, eventId);
    }
  }

  #observeEdge(op: PatchOp): void {
    if (op instanceof EdgeAdd && (this.#targets.has(op.from) || this.#targets.has(op.to))) {
      this.#chargeText(op.from, op.to, op.label, Dot.encode(op.dot));
      this.#edges.add(encodeEdgeKey(op.from, op.to, op.label), op.dot);
    } else if (op instanceof EdgeRemove) {
      this.#edges.remove(this.#removedDots(op.observedDots));
    }
  }

  #removedDots(dots: readonly string[]): Set<string> {
    for (const dot of dots) { this.#chargeText(dot); }
    return new Set(dots);
  }

  #chargeText(...values: readonly string[]): void {
    for (const value of values) {
      this.#members++;
      this.#textUnits += value.length;
    }
    if (this.#members > MAX_REMOVAL_BASIS_MEMBERS || this.#textUnits > MAX_REMOVAL_BASIS_TEXT_UNITS) {
      throw budgetExceeded();
    }
  }

  #observePropertyName(op: PatchOp, eventId: EventId): void {
    if (!isObservedNodePropertyOp(op) || !this.#targets.has(op.node)) {
      return;
    }
    this.#chargeText(op.node, op.key);
    const keys = this.#properties.get(op.node) ?? new Map<string, LWWRegister<null>>();
    const incoming = op instanceof PropertyClear ? LWWRegister.clear(eventId) : LWWRegister.set(eventId, null);
    keys.set(op.key, LWWRegister.max(keys.get(op.key), incoming));
    this.#properties.set(op.node, keys);
  }
}

function isObservedNodePropertyOp(op: PatchOp): op is PropSet | NodePropSet | PropertyClear {
  return op instanceof PropSet || op instanceof NodePropSet || op instanceof PropertyClear;
}

async function captureFrontier(fields: {
  readonly refs: RefPort;
  readonly graphName: string;
  readonly writerId: string;
  readonly expectedParentSha: string | null;
}): Promise<Map<string, string>> {
  const frontier = new Map<string, string>();
  const refs = await fields.refs.listRefs(buildWritersPrefix(fields.graphName), { limit: MAX_REMOVAL_BASIS_WRITERS + 1 });
  if (refs.length > MAX_REMOVAL_BASIS_WRITERS) { throw budgetExceeded(); }
  for (const ref of refs.sort()) {
    const writer = parseWriterIdFromRef(ref);
    const sha = await readWriterTip(fields.refs, ref);
    if (writer !== null && sha !== null) { frontier.set(writer, sha); }
  }
  // Our immutable parent is the CAS basis; foreign additions after capture
  // remain concurrent and must survive this removal.
  return frontier;
}

function budgetExceeded(): PatchError {
  return new PatchError('Removal observation exceeds the bounded journal profile', { code: 'E_PATCH_NO_STATE' });
}

function requireReplayBounds(patches: number, operations: number): void {
  if (patches > MAX_REMOVAL_BASIS_PATCHES || operations > MAX_REMOVAL_BASIS_OPERATIONS) { throw budgetExceeded(); }
}
