import WarpError from '../../errors/WarpError.ts';
import type { ObservationUnretainedReason } from '../custody/ObservationUnretained.ts';
import { requireWriteCommit } from './WriteCommitText.ts';

/**
 * Custody will never hold this core, so repeating `settle` cannot help. This build never keeps a
 * `settlement-conflict` outcome, since no evidence can establish one (#1074 review F-27(1)). It still
 * reads one, as earlier pre-release builds or an altered ledger wrote it, and never answers it as final.
 */
export type FinalUnretainedReason = Extract<ObservationUnretainedReason, 'evidence-too-large' | 'evidence-undecodable' | 'settlement-conflict'>;
const FINAL_REASONS: ReadonlySet<string> = new Set<FinalUnretainedReason>(['evidence-too-large', 'evidence-undecodable', 'settlement-conflict']);

/** The write published at `commit`, and custody can never retain it, for `retention`. */
export default class UnretainedWriteOutcome {
  readonly commit: string;
  readonly retention: FinalUnretainedReason;

  constructor(fields: { readonly commit: string; readonly retention: FinalUnretainedReason }) {
    requireWriteCommit(fields.commit, 'An unretained write outcome');
    if (!UnretainedWriteOutcome.isFinal(fields.retention)) {
      throw new WarpError('Only a final unretained answer is a write outcome; any other stays pending', 'E_WRITE_OUTCOME');
    }
    this.commit = fields.commit;
    this.retention = fields.retention;
    Object.freeze(this);
  }

  /** True when no repeated `settle` can retain the core: only then is the answer final. */
  static isFinal(reason: ObservationUnretainedReason): reason is FinalUnretainedReason {
    return FINAL_REASONS.has(reason);
  }
}
