import { decodeDot } from '../../crdt/Dot.ts';
import VersionVector from '../../crdt/VersionVector.ts';
import ObservedWriteFrontier from '../../types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../types/ObservedWriterHead.ts';
import type ConeBasis from './ConeBasis.ts';
import type ConeWriteBasis from './ConeWriteBasis.ts';
import type ConeWriteTargets from './ConeWriteTargets.ts';

/**
 * SPIKE #1335 (not for merge): what a write depends on when it binds only the
 * versions of the values it read. The writers named by the read records'
 * dots and register events, at the positions the observed cone basis folded,
 * and a causal context made of those dots alone. No writer head is read.
 */
export default class ConeReadDependency {
  readonly observation: ObservedWriteFrontier;
  readonly context: VersionVector;

  private constructor(observation: ObservedWriteFrontier, context: VersionVector) {
    this.observation = observation;
    this.context = context;
    Object.freeze(this);
  }

  static of(fields: {
    readonly graph: string;
    readonly writer: string;
    readonly predecessor: string | null;
    readonly observed: ConeBasis;
    readonly basis: ConeWriteBasis;
    readonly targets: ConeWriteTargets;
  }): ConeReadDependency {
    const context = VersionVector.empty();
    const writers = new Set<string>();
    const include = (dot: string): void => {
      const decoded = decodeDot(dot);
      writers.add(decoded.writerId);
      context.set(decoded.writerId, Math.max(context.get(decoded.writerId) ?? 0, decoded.counter));
    };
    for (const nodeId of fields.targets.nodes) {
      fields.basis.nodeDots(nodeId).forEach(include);
    }
    for (const edge of fields.targets.edges) {
      fields.basis.edgeDots(edge.from, edge.to, edge.label).forEach(include);
    }
    for (const owner of fields.basis.registerOwners.values()) {
      [...owner.addDots, ...owner.tombstones].forEach(include);
      for (const register of owner.props.values()) {
        writers.add(register.eventId.writerId);
      }
      for (const event of [owner.birth, owner.clear]) {
        if (event !== null) {
          writers.add(event.writerId);
        }
      }
    }
    writers.delete(fields.writer);
    const heads: ObservedWriterHead[] = [];
    for (const [writer, position] of fields.observed.frontier.entries()) {
      if (writers.has(writer)) {
        heads.push(new ObservedWriterHead(writer, position.sha, position.lamport));
      }
    }
    return new ConeReadDependency(new ObservedWriteFrontier(fields.graph, heads), context);
  }
}
