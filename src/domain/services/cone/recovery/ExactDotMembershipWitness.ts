import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import { Dot } from '../../../crdt/Dot.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import NodeRecord from '../../../graph/NodeRecord.ts';
import EdgeRemove from '../../../types/ops/EdgeRemove.ts';
import NodeRemove from '../../../types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ConeDotPage from '../ConeDotPage.ts';
import ConeRecordKey, { type ConeDotSet } from '../ConeRecordKey.ts';
import type ConeRecordSnapshot from '../ConeRecordSnapshot.ts';
import type ConeRoot from '../ConeRoot.ts';

/** Error code raised when extending a hologram without an exact dot-membership witness. */
export const E_DERIVATION_DOT_UNWITNESSED = 'E_DERIVATION_DOT_UNWITNESSED';

/** Intrinsic witness status for explicit dot observations against `ConeDotPage.owners`. */
export type ExactDotMembershipState = 'verified' | 'unresolved' | 'unwitnessed';

/** Target OR-Set(s) where an observed dot must be historically owned. */
export type DotObservationTarget =
  | Readonly<{ readonly kind: 'set'; readonly set: ConeDotSet }>
  | Readonly<{ readonly kind: 'owner-closure'; readonly sets: readonly ConeDotSet[] }>;

/** Intrinsic classification of an unresolved dot observation inside the folded trie. */
export type UnresolvedDotIntrinsicFinding = 'absent-in-cut' | 'wrong-or-set';

/** One explicit dot observation whose required OR-Set has no historical owner in the cut. */
export type UnresolvedDotClaim = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTarget;
  readonly intrinsicFinding: UnresolvedDotIntrinsicFinding;
  readonly witnessedInSet: ConeDotSet | null;
}>;

type CandidateClaim = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTarget;
}>;

type WitnessFields = Readonly<{
  readonly status: ExactDotMembershipState;
  readonly unresolvedClaims: readonly UnresolvedDotClaim[];
  readonly pagesRead: number;
}>;

const NODE_ONLY_SETS: readonly ConeDotSet[] = Object.freeze(['node']);
const BOTH_SETS: readonly ConeDotSet[] = Object.freeze(['node', 'edge']);

/**
 * Immutable witness of exact per-OR-Set historical dot membership backed by
 * persisted `ConeDotPage.owners` in the folded `ConeRoot`. Zero extra trie
 * records are written; add/property-only deltas perform zero record reads.
 */
export default class ExactDotMembershipWitness {
  readonly status: ExactDotMembershipState;
  readonly unresolvedClaims: readonly UnresolvedDotClaim[];
  readonly pagesRead: number;

  private constructor(fields: WitnessFields) {
    this.status = fields.status;
    this.unresolvedClaims = fields.unresolvedClaims;
    this.pagesRead = fields.pagesRead;
    Object.freeze(this);
  }

  /** Fail-closed witness used when a hologram is constructed without dot-page verification. */
  static unwitnessed(): ExactDotMembershipWitness {
    return new ExactDotMembershipWitness({
      status: 'unwitnessed',
      unresolvedClaims: Object.freeze([]),
      pagesRead: 0,
    });
  }

  /** Verifies all explicit dot observations in `entries` against `ConeDotPage.owners` at `root`. */
  static async fromGenesis(
    entries: readonly PatchEntry[],
    store: ConeRecordStorePort,
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    return await ExactDotMembershipWitness.#verify(extractClaims(entries), store, root);
  }

  /** Re-evaluates prior unresolved claims plus delta `entries` against `root`. */
  async extended(
    entries: readonly PatchEntry[],
    store: ConeRecordStorePort,
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    if (this.status === 'unwitnessed') {
      throw new ConeRecordError('Cannot extend a hologram without an exact dot-membership witness', {
        code: E_DERIVATION_DOT_UNWITNESSED,
      });
    }
    const candidates = deduplicateClaims([...this.unresolvedClaims, ...extractClaims(entries)]);
    return await ExactDotMembershipWitness.#verify(candidates, store, root);
  }

  static async #verify(
    candidates: readonly CandidateClaim[],
    store: ConeRecordStorePort,
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    if (candidates.length === 0) {
      return new ExactDotMembershipWitness({ status: 'verified', unresolvedClaims: Object.freeze([]), pagesRead: 0 });
    }
    const keys = requiredDotPageKeys(candidates);
    const snapshot = await store.readRecords(root, keys);
    const unresolved = candidates
      .flatMap((claim) => evaluateClaim(claim, snapshot))
      .sort(compareClaims);
    return new ExactDotMembershipWitness({
      status: unresolved.length === 0 ? 'verified' : 'unresolved',
      unresolvedClaims: Object.freeze(unresolved),
      pagesRead: keys.length,
    });
  }
}

function extractClaims(entries: readonly PatchEntry[]): CandidateClaim[] {
  const claims: CandidateClaim[] = [];
  for (const entry of entries) {
    for (const op of entry.patch.ops) {
      collectOpClaims(claims, entry, op);
    }
  }
  return deduplicateClaims(claims);
}

function collectOpClaims(claims: CandidateClaim[], entry: PatchEntry, op: PatchOp): void {
  const extracted = opObservedDots(op);
  if (extracted === null) {
    return;
  }
  for (const encoded of extracted.dots) {
    const dot = Dot.decode(encoded);
    claims.push(Object.freeze({
      patchSha: entry.sha,
      patchWriter: entry.patch.writer,
      writer: dot.writerId,
      counter: dot.counter,
      target: extracted.target,
    }));
  }
}

function opObservedDots(op: PatchOp): { readonly dots: readonly string[]; readonly target: DotObservationTarget } | null {
  if (op instanceof NodeRemove) {
    return { dots: op.observedDots, target: Object.freeze({ kind: 'set', set: 'node' }) };
  }
  if (op instanceof EdgeRemove) {
    return { dots: op.observedDots, target: Object.freeze({ kind: 'set', set: 'edge' }) };
  }
  if (op instanceof ReferenceAttach) {
    const sets = op.parts.owner instanceof NodeRecord ? NODE_ONLY_SETS : BOTH_SETS;
    return { dots: op.observed, target: Object.freeze({ kind: 'owner-closure', sets }) };
  }
  return null;
}

function deduplicateClaims(claims: readonly CandidateClaim[]): CandidateClaim[] {
  const byKey = new Map<string, CandidateClaim>();
  for (const claim of claims) {
    const key = `${claim.patchSha}\0${claim.writer}\0${String(claim.counter)}\0${targetKey(claim.target)}`;
    if (!byKey.has(key)) {
      byKey.set(key, claim);
    }
  }
  return [...byKey.values()];
}

function targetKey(target: DotObservationTarget): string {
  return target.kind === 'set' ? `set:${target.set}` : `closure:${target.sets.join(',')}`;
}

function requiredDotPageKeys(claims: readonly CandidateClaim[]): ConeRecordKey[] {
  const keys = new Map<string, ConeRecordKey>();
  for (const claim of claims) {
    const pageIndex = ConeDotPage.pageOf(claim.counter);
    for (const set of setsToQuery(claim.target)) {
      const key = ConeRecordKey.forDotPage(set, claim.writer, pageIndex);
      keys.set(key.toString(), key);
    }
  }
  return [...keys.values()];
}

function setsToQuery(target: DotObservationTarget): readonly ConeDotSet[] {
  return target.kind === 'set' ? BOTH_SETS : target.sets;
}

function evaluateClaim(claim: CandidateClaim, snapshot: ConeRecordSnapshot): readonly UnresolvedDotClaim[] {
  if (claim.target.kind === 'owner-closure') {
    return evaluateOwnerClosure(claim, claim.target.sets, snapshot);
  }
  return evaluateSingleSet(claim, claim.target.set, snapshot);
}

function evaluateSingleSet(
  claim: CandidateClaim,
  requiredSet: ConeDotSet,
  snapshot: ConeRecordSnapshot,
): readonly UnresolvedDotClaim[] {
  if (hasHistoricalOwner(snapshot, requiredSet, claim)) {
    return [];
  }
  const otherSet: ConeDotSet = requiredSet === 'node' ? 'edge' : 'node';
  const wrongSet = hasHistoricalOwner(snapshot, otherSet, claim);
  return [Object.freeze({
    ...claim,
    intrinsicFinding: wrongSet ? 'wrong-or-set' : 'absent-in-cut',
    witnessedInSet: wrongSet ? otherSet : null,
  })];
}

function evaluateOwnerClosure(
  claim: CandidateClaim,
  sets: readonly ConeDotSet[],
  snapshot: ConeRecordSnapshot,
): readonly UnresolvedDotClaim[] {
  if (sets.some((set) => hasHistoricalOwner(snapshot, set, claim))) {
    return [];
  }
  return [Object.freeze({ ...claim, intrinsicFinding: 'absent-in-cut', witnessedInSet: null })];
}

function hasHistoricalOwner(
  snapshot: ConeRecordSnapshot,
  set: ConeDotSet,
  claim: { readonly writer: string; readonly counter: number },
): boolean {
  const pageIndex = ConeDotPage.pageOf(claim.counter);
  return snapshot.dotPage(set, claim.writer, pageIndex).claim(claim.counter).owners.size > 0;
}

function compareClaims(left: UnresolvedDotClaim, right: UnresolvedDotClaim): number {
  return compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.writer, right.writer)
    || (left.counter - right.counter)
    || compareStrings(targetKey(left.target), targetKey(right.target));
}
