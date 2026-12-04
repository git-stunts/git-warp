import WarpError from '../../errors/WarpError.ts';
import RetainedWriteOutcome from './RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from './UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from './UnretainedWriteOutcome.ts';
import type WriteAttemptRecord from './WriteAttemptRecord.ts';

/** The authoritative final answer of one write attempt. */
export type FinalWriteOutcome = RetainedWriteOutcome | UnretainedWriteOutcome | UnpublishedWriteOutcome;

/**
 * One finalized write attempt: bounded evidence, kept until later finalized attempts evict it
 * (#1074 decision A). `sequence` is its place in the journal's finalization order, which only a
 * finalization assigns; a read never changes it.
 */
export default class FinalizedWriteAttempt {
  readonly record: WriteAttemptRecord;
  readonly sequence: number;
  readonly outcome: FinalWriteOutcome;

  constructor(fields: { readonly record: WriteAttemptRecord; readonly sequence: number; readonly outcome: FinalWriteOutcome }) {
    if (!Number.isSafeInteger(fields.sequence) || fields.sequence < 1) {
      throw new WarpError('A finalization sequence is a positive safe integer', 'E_WRITE_OUTCOME');
    }
    if (!isFinalOutcome(fields.outcome)) {
      throw new WarpError('A finalized write attempt holds a final outcome', 'E_WRITE_OUTCOME');
    }
    this.record = fields.record;
    this.sequence = fields.sequence;
    this.outcome = fields.outcome;
    Object.freeze(this);
  }

  get writer(): string {
    return this.record.premise.writerId;
  }
}

function isFinalOutcome(outcome: object): boolean {
  return outcome instanceof RetainedWriteOutcome || outcome instanceof UnretainedWriteOutcome || outcome instanceof UnpublishedWriteOutcome;
}
