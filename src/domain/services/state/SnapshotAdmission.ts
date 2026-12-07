import DerivedBasisRebuildRequiredError from '../../errors/DerivedBasisRebuildRequiredError.ts';
import type { WarpStateSnapshotRecord } from '../../../ports/WarpStateCachePort.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from './DerivedBasisAdmissionEpoch.ts';

export function requireCurrentSnapshotAdmission(snapshot: WarpStateSnapshotRecord): void {
  if (snapshot.basisAdmissionEpoch !== DERIVED_BASIS_ADMISSION_EPOCH) {
    throw new DerivedBasisRebuildRequiredError(snapshot.snapshotId);
  }
}

/** The cache identity keeps earlier snapshot objects addressable across admission changes. */
export function currentSnapshotId(stateHash: string): string {
  return `snapshot:${DERIVED_BASIS_ADMISSION_EPOCH}:${stateHash}`;
}
