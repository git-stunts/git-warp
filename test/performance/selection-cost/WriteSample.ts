/**
 * What one measured write stored: the encoded bytes by record category, the
 * selection directory pages it rewrote, how long its fold and commit took,
 * and the operation its workload labels it with (null when unlabelled).
 */
export default class WriteSample {
  readonly bytes: ReadonlyMap<string, number>;
  readonly directoryPages: number;
  readonly latencyMs: number;
  readonly operation: string | null;

  constructor(fields: { bytes: ReadonlyMap<string, number>; directoryPages: number; latencyMs: number; operation: string | null }) {
    if (!Number.isSafeInteger(fields.directoryPages) || fields.directoryPages < 0 || !(fields.latencyMs >= 0)) {
      throw new RangeError('A write sample needs a whole number of directory pages and a non-negative latency');
    }
    if (fields.operation === '') {
      throw new RangeError('A write sample operation label must not be empty');
    }
    this.bytes = new Map(fields.bytes);
    this.directoryPages = fields.directoryPages;
    this.latencyMs = fields.latencyMs;
    this.operation = fields.operation;
    Object.freeze(this);
  }
}
