import { decodeDot } from '../../crdt/Dot.ts';
import VersionVector from '../../crdt/VersionVector.ts';
import type { EventId } from '../../utils/EventId.ts';
import { graphFrontierCoordinateRef } from '../admission/GraphCoordinateRef.ts';
import ObservedWriteFrontier from '../../types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../types/ObservedWriterHead.ts';
import type ConeBasis from './ConeBasis.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import type ConeWriteBasis from './ConeWriteBasis.ts';
import type ConeWriteTargets from './ConeWriteTargets.ts';

/** The writers and dot counters named by the records a write read. */
class ReadVersions {
  readonly writers = new Set<string>();
  readonly context = VersionVector.empty();

  dot(encoded: string): void {
    const decoded = decodeDot(encoded);
    this.writers.add(decoded.writerId);
    this.context.set(decoded.writerId, Math.max(this.context.get(decoded.writerId) ?? 0, decoded.counter));
  }

  owner(record: ConeNodeRecord): void {
    [...record.addDots, ...record.tombstones].forEach((dot) => this.dot(dot));
    [...record.props.values()].forEach((register) => this.writers.add(register.eventId.writerId));
    [record.birth, record.clear].filter((event): event is EventId => event !== null).forEach((event) => this.writers.add(event.writerId));
  }
}

/**
 * SPIKE #1335 (not for merge): what a write depends on when it binds only the
 * versions of the values it read. The writers named by the read records'
 * dots and register events, at the positions the observed cone basis folded,
 * and a causal context made of those dots alone. No writer head is read.
 */
export default class ConeReadDependency {
  readonly observation: ObservedWriteFrontier;
  readonly context: VersionVector;
  /** The coordinate the write's causal basis records: the read versions' frontier. */
  readonly coordinateRef: string;

  private constructor(observation: ObservedWriteFrontier, context: VersionVector) {
    this.observation = observation;
    this.context = context;
    this.coordinateRef = graphFrontierCoordinateRef(observation.graphName, observation.frontier());
    Object.freeze(this);
  }

  static of(fields: {
    readonly graph: string;
    readonly writer: string;
    readonly observed: ConeBasis;
    readonly basis: ConeWriteBasis;
    readonly targets: ConeWriteTargets;
  }): ConeReadDependency {
    const read = new ReadVersions();
    fields.targets.nodes.forEach((nodeId) => fields.basis.nodeDots(nodeId).forEach((dot) => read.dot(dot)));
    fields.targets.edges.forEach((edge) => fields.basis.edgeDots(edge.from, edge.to, edge.label).forEach((dot) => read.dot(dot)));
    fields.basis.registerOwners.forEach((record) => read.owner(record));
    read.writers.delete(fields.writer);
    const heads = fields.observed.frontier.entries()
      .filter(([writer]) => read.writers.has(writer))
      .map(([writer, position]) => new ObservedWriterHead(writer, position.sha, position.lamport));
    return new ConeReadDependency(new ObservedWriteFrontier(fields.graph, heads), read.context);
  }
}
