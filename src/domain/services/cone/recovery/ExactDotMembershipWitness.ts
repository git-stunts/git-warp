import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import { Dot } from '../../../crdt/Dot.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import PersistenceError from '../../../errors/PersistenceError.ts';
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
import ConeRoot from '../ConeRoot.ts';
import { E_CONE_DOT_PAGE_UNAVAILABLE } from './ConeDotPageUnavailableObstruction.ts';
import OwnerClosureDotObservationTarget from './OwnerClosureDotObservationTarget.ts';
import SetDotObservationTarget from './SetDotObservationTarget.ts';
import UnresolvedDotClaim, { type UnresolvedDotClaimTarget, type UnresolvedDotIntrinsicFinding } from './UnresolvedDotClaim.ts';

export { E_CONE_DOT_PAGE_UNAVAILABLE };

/** Error code raised when extending a derivation without an exact dot-membership witness. */
export const E_DERIVATION_DOT_UNWITNESSED = 'E_DERIVATION_DOT_UNWITNESSED';

/** Intrinsic witness status for explicit dot observations against `ConeDotPage.owners`. */
export type ExactDotMembershipState = 'verified' | 'unresolved' | 'unwitnessed';

type CandidateClaim = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: UnresolvedDotClaimTarget;
}>;

type WitnessFields = Readonly<{
  readonly status: ExactDotMembershipState;
  readonly unresolvedClaims: readonly UnresolvedDotClaim[];
  readonly pagesRead: number;
}>;

const NODE_SET = new SetDotObservationTarget('node');
const EDGE_SET = new SetDotObservationTarget('edge');
const OWNER_CLOSURE = new OwnerClosureDotObservationTarget(['edge', 'node']);

/**
 * Immutable witness of exact per-OR-Set historical dot membership backed by
 * persisted `ConeDotPage.owners` in the folded `ConeRoot` (#1481). Zero extra
 * trie records are written; add/property-only histories perform zero record reads.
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

  /** Fail-closed witness used when a derivation is constructed without dot-page verification. */
  static unwitnessed(): ExactDotMembershipWitness {
    return new ExactDotMembershipWitness({
      status: 'unwitnessed',
      unresolvedClaims: Object.freeze([]),
      pagesRead: 0,
    });
  }

  /** Reconstructs an exact dot-membership witness from persisted unresolved claims (#1501). */
  static fromPersistedClaims(unresolvedClaims: readonly UnresolvedDotClaim[]): ExactDotMembershipWitness {
    const sorted = unresolvedClaims.map(requireClaim).sort((left, right) => left.compareTo(right));
    return new ExactDotMembershipWitness({
      status: sorted.length === 0 ? 'verified' : 'unresolved',
      unresolvedClaims: Object.freeze(sorted),
      pagesRead: 0,
    });
  }

  /** Verifies all explicit dot observations in `entries` against `ConeDotPage.owners` at `root`. */
  static async fromGenesis(
    entries: readonly PatchEntry[],
    store: ConeRecordStorePort,
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    requireRoot(root);
    return await ExactDotMembershipWitness.#verify(extractClaims(entries), store, root);
  }

  /** Re-evaluates prior unresolved claims plus delta `entries` against `root`. */
  async extended(
    entries: readonly PatchEntry[],
    store: ConeRecordStorePort,
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    if (this.status === 'unwitnessed') {
      throw new ConeRecordError('Cannot extend a derivation without an exact dot-membership witness', {
        code: E_DERIVATION_DOT_UNWITNESSED,
      });
    }
    requireRoot(root);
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
    const snapshot = await readDotPages(store, root, keys);
    const unresolved = candidates
      .flatMap((claim) => evaluateClaim(claim, snapshot))
      .sort((left, right) => left.compareTo(right));
    return new ExactDotMembershipWitness({
      status: unresolved.length === 0 ? 'verified' : 'unresolved',
      unresolvedClaims: Object.freeze(unresolved),
      pagesRead: keys.length,
    });
  }
}

function requireRoot(root: ConeRoot): void {
  if (!(root instanceof ConeRoot)) {
    throw new ConeRecordError('ExactDotMembershipWitness requires a ConeRoot', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function requireClaim(claim: UnresolvedDotClaim): UnresolvedDotClaim {
  if (!(claim instanceof UnresolvedDotClaim)) {
    throw new ConeRecordError('ExactDotMembershipWitness requires UnresolvedDotClaim claims', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
  return claim;
}

async function readDotPages(
  store: ConeRecordStorePort,
  root: ConeRoot,
  keys: readonly ConeRecordKey[],
): Promise<ConeRecordSnapshot> {
  try {
    return await store.readRecords(root, keys);
  } catch (error) {
    if (error instanceof PersistenceError && error.code === PersistenceError.E_MISSING_OBJECT) {
      throw new ConeRecordError('Required ConeDotPage record is unavailable in the cone store', {
        code: E_CONE_DOT_PAGE_UNAVAILABLE,
        context: { detail: error.message },
      });
    }
    throw error;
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

function opObservedDots(
  op: PatchOp,
): { readonly dots: readonly string[]; readonly target: UnresolvedDotClaimTarget } | null {
  if (op instanceof NodeRemove) {
    return { dots: op.observedDots, target: NODE_SET };
  }
  if (op instanceof EdgeRemove) {
    return { dots: op.observedDots, target: EDGE_SET };
  }
  if (op instanceof ReferenceAttach) {
    return { dots: op.observed, target: op.parts.owner instanceof NodeRecord ? NODE_SET : OWNER_CLOSURE };
  }
  return null;
}

function deduplicateClaims(claims: readonly CandidateClaim[]): CandidateClaim[] {
  const byKey = new Map<string, CandidateClaim>();
  for (const claim of claims) {
    const key = `${claim.patchSha}\0${claim.writer}\0${String(claim.counter)}\0${claim.target.key()}`;
    if (!byKey.has(key)) {
      byKey.set(key, claim);
    }
  }
  return [...byKey.values()];
}

function requiredDotPageKeys(claims: readonly CandidateClaim[]): ConeRecordKey[] {
  const keys = new Map<string, ConeRecordKey>();
  for (const claim of claims) {
    const pageIndex = ConeDotPage.pageOf(claim.counter);
    for (const set of claim.target.pageSets()) {
      const key = ConeRecordKey.forDotPage(set, claim.writer, pageIndex);
      keys.set(key.toString(), key);
    }
  }
  return [...keys.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([, key]) => key);
}

function evaluateClaim(claim: CandidateClaim, snapshot: ConeRecordSnapshot): readonly UnresolvedDotClaim[] {
  if (claim.target instanceof SetDotObservationTarget) {
    return evaluateSingleSet(claim, claim.target, snapshot);
  }
  return evaluateOwnerClosure(claim, claim.target.sets, snapshot);
}

function evaluateSingleSet(
  claim: CandidateClaim,
  target: SetDotObservationTarget,
  snapshot: ConeRecordSnapshot,
): readonly UnresolvedDotClaim[] {
  if (hasHistoricalOwner(snapshot, target.set, claim)) {
    return [];
  }
  const wrongSet = hasHistoricalOwner(snapshot, target.otherSet(), claim);
  return [unresolvedClaim(claim, wrongSet ? 'wrong-or-set' : 'absent-in-cut', wrongSet ? target.otherSet() : null)];
}

function evaluateOwnerClosure(
  claim: CandidateClaim,
  sets: readonly ConeDotSet[],
  snapshot: ConeRecordSnapshot,
): readonly UnresolvedDotClaim[] {
  if (sets.some((set) => hasHistoricalOwner(snapshot, set, claim))) {
    return [];
  }
  return [unresolvedClaim(claim, 'absent-in-cut', null)];
}

function unresolvedClaim(
  claim: CandidateClaim,
  intrinsicFinding: UnresolvedDotIntrinsicFinding,
  witnessedInSet: ConeDotSet | null,
): UnresolvedDotClaim {
  return new UnresolvedDotClaim({
    patchSha: claim.patchSha,
    patchWriter: claim.patchWriter,
    writer: claim.writer,
    counter: claim.counter,
    target: claim.target,
    intrinsicFinding,
    witnessedInSet,
  });
}

function hasHistoricalOwner(
  snapshot: ConeRecordSnapshot,
  set: ConeDotSet,
  claim: { readonly writer: string; readonly counter: number },
): boolean {
  const pageIndex = ConeDotPage.pageOf(claim.counter);
  return snapshot.dotPage(set, claim.writer, pageIndex).claim(claim.counter).owners.size > 0;
}
