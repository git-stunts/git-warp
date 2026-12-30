import ConeContendedObstruction from '../cone/ConeContendedObstruction.ts';
import ConeOwnedReferenceObstruction from '../cone/ConeOwnedReferenceObstruction.ts';
import type ConeObstruction from '../cone/ConeObstruction.ts';
import type { RepairHint } from '../../api/ReceiptSupport.ts';
import UnprovenAdmissionError from '../../errors/UnprovenAdmissionError.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../errors/ConeStoreUnavailableError.ts';
import DerivedBasisRebuildRequiredError from '../../errors/DerivedBasisRebuildRequiredError.ts';
import HistoricalBasisUnavailableError from '../../errors/HistoricalBasisUnavailableError.ts';
import InvalidWriterRefNamespaceError from '../../errors/InvalidWriterRefNamespaceError.ts';
import PersistenceError from '../../errors/PersistenceError.ts';
import RecoveryBudgetError from '../../errors/RecoveryBudgetError.ts';
import SelectionPhysicalGuardError from '../../errors/SelectionPhysicalGuardError.ts';
import TraversalPhysicalGuardError from '../../errors/TraversalPhysicalGuardError.ts';
import StrandError from '../../errors/StrandError.ts';
import SyncError from '../../errors/SyncError.ts';
import WarpError from '../../errors/WarpError.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../cone/recovery/CausalClosureWitness.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../cone/recovery/DotMembershipAssessment.ts';

const RECORD_FAILURES: ReadonlySet<string> = new Set([
  'E_CONE_RECORD_CORRUPT',
  'E_CONE_LAYOUT_UNSUPPORTED',
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_DOT_REFUTED,
  E_DERIVATION_DOT_MISSING_EVIDENCE,
]);
const PERSISTENCE_FAILURES: ReadonlySet<string> = new Set([
  PersistenceError.E_MISSING_OBJECT, PersistenceError.E_REF_NOT_FOUND, PersistenceError.E_REF_IO,
]);
const SUBSTRATE_FAILURES: ReadonlySet<string> = new Set([
  'E_SUBSTRATE_VERSION_UNSUPPORTED', 'E_SUBSTRATE_MARKER_MISSING', 'E_SUBSTRATE_MIGRATION_REQUIRED',
]);
const STRAND_FAILURES: ReadonlySet<string> = new Set([
  StrandError.E_STRAND_NOT_FOUND, StrandError.E_STRAND_CORRUPT, StrandError.E_STRAND_GRAPH_MISMATCH, StrandError.E_STRAND_CONE_CEILING,
]);
const HISTORY_FAILURES: ReadonlySet<string> = new Set(['E_SYNC_PATCH_HISTORY']);

/**
 * The operational failures that the cone and storage boundaries actually produce: each one
 * settles the read's receipt as failed, with its code as the cause. Anything else is a defect:
 * a constructor invariant, an unrecognized code, or an error of the wrong family. A defect
 * while the basis opens or advances rejects `read()`. A defect while the read runs reaches a
 * consumer that iterates it as an exception. On a read nobody iterates (receipt demand alone),
 * the receipt settles as failed with cause `observation-failed`, and the error goes to the
 * Warp's logger at error level. Substrate admission uses WarpError directly, and is recognized
 * only while opening.
 */
export default function readOperationalFailure(error: Error, phase: 'opening' | 'reading'): string | null {
  if (!(error instanceof WarpError)) { return null; }
  const guard = physicalGuardFailure(error);
  if (guard !== null) { return guard; }
  if (isDirectOperationalFailure(error)) {
    return error.code;
  }
  const codes = failureCodes(error);
  return codes === null ? substrateFailure(error, phase) : codeIn(error, codes);
}

function physicalGuardFailure(error: WarpError): string | null {
  if (error instanceof SelectionPhysicalGuardError) { return SelectionPhysicalGuardError.CAUSE; }
  return error instanceof TraversalPhysicalGuardError ? TraversalPhysicalGuardError.CAUSE : null;
}

function isDirectOperationalFailure(error: WarpError): boolean {
  return isBasisOperationalFailure(error) || isAcquisitionOperationalFailure(error);
}

function isBasisOperationalFailure(error: WarpError): boolean {
  return error instanceof ConeStoreUnavailableError
    || error instanceof UnprovenAdmissionError
    || error instanceof DerivedBasisRebuildRequiredError;
}

function isAcquisitionOperationalFailure(error: WarpError): boolean {
  return error instanceof InvalidWriterRefNamespaceError
    || error instanceof RecoveryBudgetError
    || error instanceof HistoricalBasisUnavailableError;
}

function failureCodes(error: WarpError): ReadonlySet<string> | null {
  if (error instanceof StrandError) { return STRAND_FAILURES; }
  if (error instanceof ConeRecordError) { return RECORD_FAILURES; }
  if (error instanceof PersistenceError) {
    return PERSISTENCE_FAILURES;
  }
  return error instanceof SyncError ? HISTORY_FAILURES : null;
}

function substrateFailure(error: WarpError, phase: 'opening' | 'reading'): string | null {
  return phase === 'opening' ? codeIn(error, SUBSTRATE_FAILURES) : null;
}

function codeIn(error: WarpError, codes: ReadonlySet<string>): string | null {
  return codes.has(error.code) ? error.code : null;
}

/** Read hint code: this version refuses reads of owned graph references. */
export const AWAIT_OWNED_REFERENCE_ADMISSION = 'await_owned_reference_admission';
/** Read hint code: concurrent folds interrupted the read; a retry can complete it. */
export const RETRY_READ = 'retry_read';

const OWNED_REFERENCE_READ_HINTS: readonly RepairHint[] = Object.freeze([Object.freeze({
  code: AWAIT_OWNED_REFERENCE_ADMISSION, message: 'This version cannot read owned graph references.',
})]);
const CONTENDED_READ_HINTS: readonly RepairHint[] = Object.freeze([Object.freeze({
  code: RETRY_READ, message: 'Concurrent changes interrupted the read. Retry the read.',
})]);
const NO_READ_HINTS: readonly RepairHint[] = Object.freeze([]);

/** Repair hints an observer can act on for a read that a cone obstruction ends (#1052). */
export function readObstructionHints(obstruction: ConeObstruction): readonly RepairHint[] {
  if (obstruction instanceof ConeOwnedReferenceObstruction) {
    return OWNED_REFERENCE_READ_HINTS;
  }
  if (obstruction instanceof ConeContendedObstruction) {
    return CONTENDED_READ_HINTS;
  }
  return NO_READ_HINTS;
}

/** Convert an operational failure at the storage call boundary and preserve all other thrown values. */
export async function readStorage<T, Failure>(read: () => Promise<T>, failed: (code: string) => Failure): Promise<T | Failure> {
  try {
    return await read();
  } catch (error) {
    const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
    if (cause === null) { throw error; }
    return failed(cause);
  }
}
