import type { WarpStateSnapshotRecord } from '../../../ports/WarpStateCachePort.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from './DerivedBasisAdmissionEpoch.ts';

export function requireCurrentSnapshotAdmission(snapshot: WarpStateSnapshotRecord): void {
  if (snapshot.basisAdmissionEpoch === DERIVED_BASIS_ADMISSION_EPOCH) {
    return;
  }
  // RED stub: refusal implemented in the GREEN commit.
}

/** The cache identity keeps earlier snapshot objects addressable across admission changes. */
export function currentSnapshotId(stateHash: string): string {
  return `snapshot:${stateHash}`;
}
