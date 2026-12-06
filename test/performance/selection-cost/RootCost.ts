import { z } from 'zod';

const AMOUNT = z.number().finite().nonnegative();

export const ROOT_COST_WIRE = z.object({ written: AMOUNT, encodeMs: AMOUNT, hashMs: AMOUNT, read: AMOUNT, readBytes: AMOUNT }).strict();

type RootCostFields = z.infer<typeof ROOT_COST_WIRE>;

/**
 * The directory-root costs of one write, or their mean over a window
 * (#1292): the root records it published, the time spent serializing them
 * and hashing their record keys, and the root records and bytes its fold
 * read. The bytes it published are the root category of the write's bytes.
 * A layout without roots costs zero.
 */
export default class RootCost {
  readonly written: number;
  readonly encodeMs: number;
  readonly hashMs: number;
  readonly read: number;
  readonly readBytes: number;

  constructor(fields: RootCostFields) {
    const valid = ROOT_COST_WIRE.parse(fields);
    this.written = valid.written;
    this.encodeMs = valid.encodeMs;
    this.hashMs = valid.hashMs;
    this.read = valid.read;
    this.readBytes = valid.readBytes;
    Object.freeze(this);
  }

  static zero(): RootCost {
    return new RootCost({ written: 0, encodeMs: 0, hashMs: 0, read: 0, readBytes: 0 });
  }

  /** The mean of `costs`; zero for none. */
  static mean(costs: readonly RootCost[]): RootCost {
    const mean = (figure: (cost: RootCost) => number): number =>
      (costs.length === 0 ? 0 : costs.reduce((sum, cost) => sum + figure(cost), 0) / costs.length);
    return new RootCost({
      written: mean((cost) => cost.written), encodeMs: mean((cost) => cost.encodeMs), hashMs: mean((cost) => cost.hashMs),
      read: mean((cost) => cost.read), readBytes: mean((cost) => cost.readBytes),
    });
  }

  toJSON(): RootCostFields {
    return { written: this.written, encodeMs: this.encodeMs, hashMs: this.hashMs, read: this.read, readBytes: this.readBytes };
  }
}
