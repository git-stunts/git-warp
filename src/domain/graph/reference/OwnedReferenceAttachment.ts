import { Dot, encodeDot } from '../../crdt/Dot.ts';
import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { encodeEdgeKey } from '../../services/KeyCodec.ts';
import type EdgeRecord from '../EdgeRecord.ts';
import OwnerReassertion from './OwnerReassertion.ts';
import OwnershipFact from './OwnershipFact.ts';

/** The owner edge that an owned attach reasserts, with its membership dot. */
export type EdgeAssertion = {
  readonly record: EdgeRecord;
  /** The edge's membership key in the materialized state. */
  readonly key: string;
  readonly dot: Dot;
};

/**
 * What one owned attach asserts (#819, #1200 ruling amendment 2 and M3): its
 * ownership fact, and one fresh membership dot for each element of the
 * owner's minimum structural closure. Each dot has one attributable source,
 * this attach. The fact's attachment identity is the first dot.
 */
export default class OwnedReferenceAttachment {
  readonly fact: OwnershipFact;
  /** Each closure node with its reassertion dot, in closure order. */
  readonly nodes: readonly (readonly [string, Dot])[];
  readonly edge: EdgeAssertion | null;

  private constructor(fact: OwnershipFact, nodes: readonly (readonly [string, Dot])[], edge: EdgeAssertion | null) {
    this.fact = fact;
    this.nodes = nodes;
    this.edge = edge;
    Object.freeze(this);
  }

  /** Pairs the closure of `fact`'s owner with `dots`: closure nodes first, then the edge. */
  static of(fact: OwnershipFact, dots: readonly Dot[]): OwnedReferenceAttachment {
    requireParts(fact, dots);
    const closure = OwnerReassertion.of(fact.owner);
    const queue = [...dots];
    const take = (): Dot => {
      const dot = queue.shift();
      if (dot === undefined) {
        throw dotCountError(dots.length);
      }
      return dot;
    };
    const nodes = Object.freeze(closure.nodes.map((node) => Object.freeze([node.toString(), take()] as const)));
    const edge = closure.edge === null ? null : edgeAssertion(closure.edge, take());
    if (queue.length > 0) {
      throw dotCountError(dots.length);
    }
    return new OwnedReferenceAttachment(fact, nodes, edge);
  }

  /** Every reassertion dot, encoded, in closure order. */
  encodedDots(): readonly string[] {
    const dots = this.nodes.map(([, dot]) => dot);
    return Object.freeze([...dots, ...(this.edge === null ? [] : [this.edge.dot])].map(encodeDot));
  }
}

function requireParts(fact: OwnershipFact, dots: readonly Dot[]): void {
  if (!(fact instanceof OwnershipFact) || !Array.isArray(dots) || !dots.every((dot) => dot instanceof Dot)) {
    throw new GraphReferenceError('An owned attachment needs its fact and its reassertion dots', 'E_GRAPH_REFERENCE_INVALID');
  }
}

function edgeAssertion(record: EdgeRecord, dot: Dot): EdgeAssertion {
  return Object.freeze({ record, key: encodeEdgeKey(record.from.toString(), record.to.toString(), record.typeId.toString()), dot });
}

function dotCountError(actual: number): GraphReferenceError {
  return new GraphReferenceError('An owned attach carries exactly one reassertion dot per owner closure element', 'E_GRAPH_REFERENCE_INVALID', {
    context: { actual },
  });
}
