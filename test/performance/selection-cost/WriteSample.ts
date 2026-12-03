/**
 * What one measured write stored: the encoded bytes by record category, the
 * selection directory pages it rewrote, and how long its fold and commit took.
 */
export default class WriteSample {
  readonly bytes: ReadonlyMap<string, number>;
  readonly directoryPages: number;
  readonly latencyMs: number;

  constructor(fields: { bytes: ReadonlyMap<string, number>; directoryPages: number; latencyMs: number }) {
    if (!Number.isSafeInteger(fields.directoryPages) || fields.directoryPages < 0 || !(fields.latencyMs >= 0)) {
      throw new RangeError('A write sample needs a whole number of directory pages and a non-negative latency');
    }
    this.bytes = new Map(fields.bytes);
    this.directoryPages = fields.directoryPages;
    this.latencyMs = fields.latencyMs;
    Object.freeze(this);
  }
}
