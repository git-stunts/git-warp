import PatchError from '../../errors/PatchError.ts';
import type OwnershipFactSet from '../../graph/reference/OwnershipFactSet.ts';
import type { ReferenceOwner } from '../../graph/reference/OwnershipFact.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import NodeRecord from '../../graph/NodeRecord.ts';
import { encodeEdgeKey } from '../KeyCodec.ts';
import NodeRemovalObservation from '../NodeRemovalObservation.ts';
import { compareEventIds, type EventId } from '../../utils/EventId.ts';
import { canonicalPreviousEvents, PREVIOUS_EVENTS_LIMIT } from '../../utils/previousEvents.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeBasis from './ConeBasis.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import type ConeReader from './ConeReader.ts';
import { hydrateConeState } from './ConeStateHydration.ts';
import type ConeWriteTargets from './ConeWriteTargets.ts';

/** What a node removal must observe: only the node (`warn`), or also its incident data. */
export type ConeRemovalPolicy = 'reject' | 'cascade' | 'warn';

/**
 * The read-before-write a public write needs, taken from the lane's cone
 * records at one advanced basis (#1039): the live dots and attached data of
 * each node it removes, the liveness of each node and edge it attaches
 * content to, and the live dots of each edge it removes. It reads only the
 * targets' records, never history.
 */
export default class ConeWriteBasis {
  readonly #removals: ReadonlyMap<string, NodeRemovalObservation>;
  /** Records of the nodes the write removes or attaches content to. */
  readonly #nodes: ReadonlyMap<string, ConeNodeRecord>;
  readonly #edges: ReadonlyMap<string, ConeEdgeRecord>;
  /** Records of the nodes whose registers the write sets, for its race check. */
  readonly #registerOwners: ReadonlyMap<string, ConeNodeRecord>;
  /** The ownership facts of the targets' reference records (#819). */
  readonly #facts: OwnershipFactSet;

  /** A detached index of the captured register owners. */
  get registerOwners(): ReadonlyMap<string, ConeNodeRecord> {
    return new Map(this.#registerOwners);
  }

  private constructor(fields: {
    readonly removals: ReadonlyMap<string, NodeRemovalObservation>;
    readonly nodes: ReadonlyMap<string, ConeNodeRecord>;
    readonly edges: ReadonlyMap<string, ConeEdgeRecord>;
    readonly registerOwners: ReadonlyMap<string, ConeNodeRecord>;
    readonly facts: OwnershipFactSet;
  }) {
    this.#removals = fields.removals;
    this.#nodes = fields.nodes;
    this.#edges = fields.edges;
    this.#registerOwners = fields.registerOwners;
    this.#facts = fields.facts;
    Object.freeze(this);
  }

  static async capture(fields: {
    readonly reader: ConeReader;
    readonly basis: ConeBasis;
    readonly targets: ConeWriteTargets;
    readonly policy: ConeRemovalPolicy;
  }): Promise<ConeWriteBasis> {
    const removals = new Map<string, NodeRemovalObservation>();
    const nodes = new Map<string, ConeNodeRecord>();
    for (const nodeId of fields.targets.nodes) {
      const { record, removal } = await observeNode(fields, nodeId);
      removals.set(nodeId, removal);
      nodes.set(nodeId, record);
    }
    const edges = new Map<string, ConeEdgeRecord>();
    for (const edge of fields.targets.edges) {
      const edgeKey = encodeEdgeKey(edge.from, edge.to, edge.label);
      edges.set(edgeKey, await fields.reader.edge(fields.basis.root, edgeKey));
    }
    const owners = await fields.reader.records(fields.basis.root, fields.targets.registerNodes.map((nodeId) => ConeRecordKey.forNode(nodeId)));
    const facts = await fields.reader.references(fields.basis.root, referenceOwners(fields.targets));
    const registerOwners = new Map(fields.targets.registerNodes.map((nodeId) => [nodeId, owners.node(nodeId)]));
    return new ConeWriteBasis({ removals, nodes, edges, registerOwners, facts: facts.facts() });
  }

  /**
   * The ownership facts this basis covers (#819): those in the reference
   * records of its target nodes and edges. A node's record also holds the
   * facts of its incident edges, so a node removal sees every fact it would
   * invalidate. A fact written past the root is unobserved here, like any
   * concurrent write (ruling S4).
   */
  ownershipFacts(): OwnershipFactSet {
    return this.#facts;
  }

  /** The live add dots of a target node in code-unit order; none for a node outside the targets. */
  nodeDots(nodeId: string): readonly string[] {
    return this.#removals.get(nodeId)?.nodeDots() ?? Object.freeze([]);
  }

  /** Whether a target node is alive; a node outside the targets is unobserved. */
  containsNode(nodeId: string): boolean {
    return this.#removals.get(nodeId)?.isObservedAlive() === true;
  }

  /** Visible property keys on a target node at this basis, in code-unit order. */
  visibleNodeKeys(nodeId: string): readonly string[] {
    const record = this.#registerOwners.get(nodeId);
    if (record === undefined || !record.isAlive()) {
      return Object.freeze([]);
    }
    const state = hydrateConeState([record], []);
    const keys = [...record.props]
      .filter(([, register]) => !register.cleared && !state.isStaleNodeRegister(nodeId, register))
      .map(([key]) => key);
    return Object.freeze(keys.sort(compareStrings));
  }

  /**
   * The previous-version link of a write to property `key` of a node (#1334):
   * the events of the versions that this basis holds for the register. They
   * are the register the record holds (its last-writer-wins winner, also when
   * it is a clear or belongs to a removed node) and each concurrent version
   * whose event the record keeps, also when it evicted the value or when it is
   * a clear that a concurrent write overruled (#1669). The write
   * can race a version it names: its observed frontier decides that, not the
   * link. An empty link is a first write. `undefined` means
   * that the write did not capture the node's record, so it records no link.
   */
  nodePropertyPrevious(nodeId: string, key: string): readonly EventId[] | undefined {
    const record = this.#registerOwners.get(nodeId) ?? this.#nodes.get(nodeId);
    return record === undefined ? undefined : heldVersions(record, key);
  }

  /** The previous-version link of a write to property `key` of an edge; `undefined` for an edge outside the targets. */
  edgePropertyPrevious(edge: { readonly from: string; readonly to: string; readonly label: string; readonly key: string }): readonly EventId[] | undefined {
    const record = this.#edges.get(encodeEdgeKey(edge.from, edge.to, edge.label));
    return record === undefined ? undefined : heldVersions(record, edge.key);
  }

  /** Whether a target edge is a live OR-Set member; an edge outside the targets is unobserved. */
  containsEdge(from: string, to: string, label: string): boolean {
    return this.#edges.get(encodeEdgeKey(from, to, label))?.isAlive() === true;
  }

  /** The removal observation of a target node. */
  node(nodeId: string): NodeRemovalObservation {
    const observation = this.#removals.get(nodeId);
    if (observation === undefined) {
      throw unobserved();
    }
    return observation;
  }

  /** The live add dots of a target edge, which an edge remove observes. */
  edgeDots(from: string, to: string, label: string): readonly string[] {
    const edge = this.#edges.get(encodeEdgeKey(from, to, label));
    if (edge === undefined) {
      throw unobserved();
    }
    return Object.freeze([...edge.liveDots()].sort());
  }
}

async function observeNode(
  fields: { readonly reader: ConeReader; readonly basis: ConeBasis; readonly policy: ConeRemovalPolicy },
  nodeId: string,
): Promise<{ readonly record: ConeNodeRecord; readonly removal: NodeRemovalObservation }> {
  if (fields.policy === 'warn') {
    const node = await fields.reader.node(fields.basis.root, nodeId);
    return { record: node, removal: NodeRemovalObservation.fromState(hydrateConeState([node], []), nodeId) };
  }
  const neighbourhood = await fields.reader.neighbourhoodRecords(fields.basis.root, nodeId);
  return { record: neighbourhood.node, removal: NodeRemovalObservation.fromState(neighbourhood.state(), nodeId) };
}

/**
 * The events of the versions that `record` holds for the register `key`, in
 * event order. Past the limit of a link the answer is `undefined`: a missing
 * link is honest, and a shortened one is not. Only a graph that synced past its
 * writer limit can hold that many, and the record says when its overruled
 * clears passed that limit.
 */
function heldVersions(record: ConeNodeRecord | ConeEdgeRecord, key: string): readonly EventId[] | undefined {
  const versions = record.concurrency.register(key);
  const overruled = record.concurrency.overruledClears(key);
  const events = [...[...versions.members, ...versions.evicted.values()].map((version) => version.event), ...overruled.events];
  const winner = record.registerEvent(key);
  // A clear is a winner and not a member: without it, a set after a clear would look like a first write.
  const known = winner === null || events.some((event) => compareEventIds(event, winner) === 0);
  const held = known ? events : [...events, winner];
  return overruled.limitPassed || held.length > PREVIOUS_EVENTS_LIMIT ? undefined : canonicalPreviousEvents(held);
}

/** The nodes and edges whose reference records the targets read. */
function referenceOwners(targets: ConeWriteTargets): ReferenceOwner[] {
  return [
    ...targets.nodes.map((nodeId) => NodeRecord.fromLegacyNodeId(nodeId)),
    ...targets.edges.map((edge) => EdgeRecord.fromLegacyEdge(edge)),
  ];
}

function unobserved(): PatchError {
  return new PatchError('The write did not observe this entity before lowering', { code: 'E_PATCH_NO_STATE' });
}
