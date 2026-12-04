import WarpError from '../../errors/WarpError.ts';

/**
 * Diagnostics of one graph-local write-attempt journal (#1074 decision A): the pending
 * attempts it holds as recovery obligations, the finalized outcomes it keeps as evidence and
 * their encoded bytes, how many finalized outcomes retention has evicted, and the last
 * finalization sequence it assigned. Reading it changes nothing.
 */
export default class WriteJournalUsage {
  readonly pending: number;
  readonly finalized: number;
  readonly finalizedBytes: number;
  readonly evicted: number;
  readonly lastSequence: number;

  constructor(fields: {
    readonly pending: number;
    readonly finalized: number;
    readonly finalizedBytes: number;
    readonly evicted: number;
    readonly lastSequence: number;
  }) {
    for (const value of Object.values(fields)) {
      if (!Number.isSafeInteger(value) || value < 0) {
        throw new WarpError('Write journal usage counts are non-negative safe integers', 'E_WRITE_JOURNAL_USAGE');
      }
    }
    this.pending = fields.pending;
    this.finalized = fields.finalized;
    this.finalizedBytes = fields.finalizedBytes;
    this.evicted = fields.evicted;
    this.lastSequence = fields.lastSequence;
    Object.freeze(this);
  }
}
