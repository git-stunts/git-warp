import WarpError from './WarpError.ts';

/** The part of a finalized write outcome that the evidence contradicts. */
export type WriteOutcomeClaim = 'commit' | 'attempt' | 'outcome' | 'cause';

/**
 * Custody or the writer's chain contradicts the finalized outcome that the outcome ledger holds
 * for a write attempt (#1074 review F-11), so no receipt can be rebuilt from it. The entry is
 * altered or corrupt: it is kept, and should be reported. Evidence that could not be read is not
 * a contradiction, and gives an indeterminate receipt instead.
 */
export default class WriteOutcomeEvidenceMismatchError extends WarpError {
  readonly attempt: string;
  readonly claim: WriteOutcomeClaim;

  constructor(attempt: string, claim: WriteOutcomeClaim) {
    super(`The finalized outcome of write attempt ${attempt} names a ${claim} that custody or the writer's chain contradicts; the outcome ledger entry is altered or corrupt, so it is kept: report this`, 'E_WRITE_OUTCOME_EVIDENCE_MISMATCH');
    this.attempt = attempt;
    this.claim = claim;
  }
}
