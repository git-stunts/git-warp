import ConeContendedObstruction from '../services/cone/ConeContendedObstruction.ts';
import ConeDirectoryCapacityObstruction from '../services/cone/ConeDirectoryCapacityObstruction.ts';
import type ConeObstruction from '../services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../services/cone/ConeOwnedReferenceObstruction.ts';
import ConeRecoveryObstruction from '../services/cone/ConeRecoveryObstruction.ts';
import ConeSharedDotObstruction from '../services/cone/ConeSharedDotObstruction.ts';
import ConeWriterDeletedObstruction, { E_WRITER_REF_DELETED } from '../services/cone/ConeWriterDeletedObstruction.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import HistoricalPatchUnavailableObstruction, {
  E_HISTORICAL_PATCH_UNAVAILABLE,
} from '../services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import type { RepairHint } from './ReceiptSupport.ts';

/** How a public receipt reports a lane whose cone basis could not advance (#1039). */
export type ConeObstructionFailure = {
  readonly outcome: 'obstructed' | 'underdetermined';
  readonly reason: string;
  readonly repairHints: readonly RepairHint[];
};

const SHARED_DOT: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: 'cone_shared_dot',
  repairHints: Object.freeze([Object.freeze({
    code: 'repair_duplicate_dot',
    message: 'Several elements share a dot that a remove names, so this lane cone cannot advance. No supported duplicate-dot repair exists; a retry gives the same result.',
  })]),
});

const CONTENDED: ConeObstructionFailure = Object.freeze({
  outcome: 'underdetermined',
  reason: 'cone_contended',
  repairHints: Object.freeze([Object.freeze({
    code: 'retry_cone_advance',
    message: 'Other folds kept moving the lane cone basis; retry the read or write.',
  })]),
});

const RECOVERY: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: 'cone_recovery',
  repairHints: Object.freeze([Object.freeze({
    code: 'restore_patch_history',
    message: 'A value this lane evicted could not be recovered from its patch; restore that history, then retry.',
  })]),
});

const WRITER_DIVERGED: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: 'cone_writer_diverged',
  repairHints: Object.freeze([Object.freeze({
    code: 'rebuild_cone_basis',
    message: 'A writer chain no longer extends what this clone folded; delete the clone-local cone head ref of the lane so it refolds from the writer chains, then retry.',
  })]),
});

const WRITER_DELETED: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: E_WRITER_REF_DELETED,
  repairHints: Object.freeze([Object.freeze({
    code: 'restore_deleted_writer_ref',
    message: 'A writer ref covered by this lane vanished from the live namespace; restore the missing writer ref or run an explicit verified rebuild before retrying.',
  })]),
});

const HISTORICAL_PATCH_UNAVAILABLE: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: E_HISTORICAL_PATCH_UNAVAILABLE,
  repairHints: RECOVERY.repairHints,
});

const DOT_PAGE_UNAVAILABLE: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: E_CONE_DOT_PAGE_UNAVAILABLE,
  repairHints: Object.freeze([Object.freeze({
    code: 'restore_cone_dot_pages',
    message: 'Required ConeDotPage records are unavailable; restore retained cone objects or rebuild from authoritative writer chains, then retry.',
  })]),
});

/**
 * The lane's history or cone records hold an owned graph reference while
 * owned-reference admission is closed (#819, F-24). The cause is the
 * admission code itself, as on every other refusal of an owned reference.
 * A rebuild of the cone basis folds the same history again, so the hint
 * says that no retry or rebuild helps on this version.
 */
const OWNED_REFERENCE_HINTS: readonly RepairHint[] = Object.freeze([Object.freeze({
  code: 'await_owned_reference_admission',
  message: 'History on this lane holds an owned graph reference, and this version does not admit owned graph references (#821). Retrying, or rebuilding the cone basis, gives the same result.',
})]);

function ownedReferenceFailure(obstruction: ConeOwnedReferenceObstruction): ConeObstructionFailure {
  return Object.freeze({ outcome: 'obstructed', reason: obstruction.code, repairHints: OWNED_REFERENCE_HINTS });
}

/**
 * A selection directory record would break the decode bound (#1292 F-1,
 * ruling A). The fold folds the same history to the same record, so no
 * retry or rebuild helps; a directory of more than one level (#1344) would.
 */
const DIRECTORY_CAPACITY: ConeObstructionFailure = Object.freeze({
  outcome: 'obstructed',
  reason: 'cone_directory_capacity',
  repairHints: Object.freeze([Object.freeze({
    code: 'await_multilevel_directory',
    message: 'A selection directory of this lane is at the capacity of one record, so this lane cone cannot advance. '
      + 'The history is kept. Retrying, or rebuilding the cone basis, gives the same result. A directory of more than one level (#1344) removes the limit.',
  })]),
});

/** The receipt fields for one cone obstruction. */
export function coneObstructionFailure(obstruction: ConeObstruction): ConeObstructionFailure {
  if (obstruction instanceof ConeOwnedReferenceObstruction) {
    return ownedReferenceFailure(obstruction);
  }
  if (obstruction instanceof ConeSharedDotObstruction) {
    return SHARED_DOT;
  }
  if (obstruction instanceof ConeDirectoryCapacityObstruction) {
    return DIRECTORY_CAPACITY;
  }
  return historyFailure(obstruction);
}

/** The receipt fields of an obstruction of the lane's history or of the race to publish. */
function historyFailure(obstruction: ConeObstruction): ConeObstructionFailure {
  if (obstruction instanceof ConeWriterDeletedObstruction) {
    return WRITER_DELETED;
  }
  if (obstruction instanceof ConeDotPageUnavailableObstruction) {
    return DOT_PAGE_UNAVAILABLE;
  }
  if (obstruction instanceof HistoricalPatchUnavailableObstruction) {
    return HISTORICAL_PATCH_UNAVAILABLE;
  }
  return recoveryOrContentionFailure(obstruction);
}

function recoveryOrContentionFailure(obstruction: ConeObstruction): ConeObstructionFailure {
  if (obstruction instanceof ConeRecoveryObstruction) {
    return RECOVERY;
  }
  return obstruction instanceof ConeContendedObstruction ? CONTENDED : WRITER_DIVERGED;
}
