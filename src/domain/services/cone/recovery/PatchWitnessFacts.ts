import PatchEntry from '../../../artifacts/PatchEntry.ts';
import { Dot } from '../../../crdt/Dot.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import NodeRecord from '../../../graph/NodeRecord.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../types/ops/EdgeRemove.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import NodeRemove from '../../../types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import OwnerClosureDotObservationTarget from './OwnerClosureDotObservationTarget.ts';
import SetDotObservationTarget from './SetDotObservationTarget.ts';
import type { UnresolvedDotClaimTarget } from './UnresolvedDotClaim.ts';

/** One dot that a patch says it observed, and the OR-Sets that can hold it. */
export type ObservedDotFact = Readonly<{
  readonly writer: string;
  readonly counter: number;
  readonly target: UnresolvedDotClaimTarget;
}>;

/** One dot that a patch minted. */
export type MintedDotFact = Readonly<{ readonly writer: string; readonly counter: number }>;

/** The Lamport a patch observed at another writer's head. */
export type ObservedLamportFact = Readonly<{ readonly writer: string; readonly lamport: number }>;

/** What a witness reads: a patch entry, or the facts already taken from one. */
export type PatchWitnessSource = PatchEntry | PatchWitnessFacts;

const NODE_SET = new SetDotObservationTarget('node');
const EDGE_SET = new SetDotObservationTarget('edge');
const OWNER_CLOSURE = new OwnerClosureDotObservationTarget(['edge', 'node']);

/**
 * The facts of one patch that the causal-closure and dot-membership witnesses
 * read (#1512): its identity, its context, the Lamports and dots it observed,
 * and the dots it minted. It holds no reference to the patch, so a fold can
 * drop each decoded patch, with its property values, before the witness of the
 * whole run is extended.
 */
export default class PatchWitnessFacts {
  readonly sha: string;
  readonly writer: string;
  readonly lamport: number;
  /** True for a patch that recorded no observed frontier, whose context can name Lamport watermarks. */
  readonly isLegacy: boolean;
  readonly context: ReadonlyArray<readonly [string, number]>;
  readonly observedLamports: readonly ObservedLamportFact[];
  readonly observedDots: readonly ObservedDotFact[];
  readonly mintedDots: readonly MintedDotFact[];

  constructor(entry: PatchEntry) {
    if (!(entry instanceof PatchEntry)) {
      throw new ConeRecordError('PatchWitnessFacts requires a PatchEntry', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    const { patch } = entry;
    this.sha = entry.sha;
    this.writer = patch.writer;
    this.lamport = patch.lamport;
    this.isLegacy = patch.observedFrontier === undefined;
    this.context = Object.freeze([...VersionVector.from(patch.context).entries()]);
    this.observedLamports = Object.freeze((patch.observedFrontier?.heads ?? []).map((head) => Object.freeze({ writer: head.writerId, lamport: head.lamport })));
    this.observedDots = Object.freeze(patch.ops.flatMap(observedDotsOf));
    this.mintedDots = Object.freeze(patch.ops.flatMap(mintedDotsOf));
    Object.freeze(this);
  }

  /** The facts of `source`, which are itself when they were already taken. */
  static from(source: PatchWitnessSource): PatchWitnessFacts {
    return source instanceof PatchWitnessFacts ? source : new PatchWitnessFacts(source);
  }

  /** The highest counter this patch shows its own writer to have allocated. */
  selfClock(): number {
    let clock = 0;
    for (const [writer, counter] of this.context) {
      if (writer === this.writer) { clock = Math.max(clock, counter); }
    }
    for (const dot of this.mintedDots) {
      if (dot.writer === this.writer) { clock = Math.max(clock, dot.counter); }
    }
    return clock;
  }
}

function mintedDotsOf(op: PatchOp): MintedDotFact[] {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    return [mintedDot(op.dot)];
  }
  return op instanceof ReferenceAttach ? op.dots.map(mintedDot) : [];
}

function mintedDot(dot: Dot): MintedDotFact {
  return Object.freeze({ writer: dot.writerId, counter: dot.counter });
}

function observedDotsOf(op: PatchOp): ObservedDotFact[] {
  if (op instanceof NodeRemove) {
    return observedDots(op.observedDots, NODE_SET);
  }
  if (op instanceof EdgeRemove) {
    return observedDots(op.observedDots, EDGE_SET);
  }
  return op instanceof ReferenceAttach
    ? observedDots(op.observed, op.parts.owner instanceof NodeRecord ? NODE_SET : OWNER_CLOSURE)
    : [];
}

function observedDots(encoded: readonly string[], target: UnresolvedDotClaimTarget): ObservedDotFact[] {
  return encoded.map((text) => {
    const dot = Dot.decode(text);
    return Object.freeze({ writer: dot.writerId, counter: dot.counter, target });
  });
}
