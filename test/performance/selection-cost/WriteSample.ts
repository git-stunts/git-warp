import RootCost from './RootCost.ts';

/** Constructor fields of a write sample; `roots` defaults to zero, the cost of a layout without directory roots. */
type WriteSampleFields = {
  bytes: ReadonlyMap<string, number>;
  directoryPages: number;
  latencyMs: number;
  operation: string | null;
  roots?: RootCost;
};

/**
 * What one measured write stored: the encoded bytes by record category, the
 * selection directory records it rewrote (pages before #1292; leaves and
 * roots after), how long its fold and commit took, the operation its
 * workload labels it with (null when unlabelled), and its directory-root
 * costs.
 */
export default class WriteSample {
  readonly bytes: ReadonlyMap<string, number>;
  readonly directoryPages: number;
  readonly latencyMs: number;
  readonly operation: string | null;
  readonly roots: RootCost;

  constructor(fields: WriteSampleFields) {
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
    this.roots = fields.roots ?? RootCost.zero();
    Object.freeze(this);
  }
}
