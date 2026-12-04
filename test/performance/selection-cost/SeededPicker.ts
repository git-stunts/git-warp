import { createRng } from '../../helpers/seededRng.ts';
import itemAt from './ListItem.ts';

/** Seeded draws: a fraction in [0, 1), a whole number in a range, or one item of a non-empty list. */
export default class SeededPicker {
  readonly #rng: ReturnType<typeof createRng>;

  constructor(seed: number) {
    this.#rng = createRng(seed);
  }

  next(): number {
    return this.#rng.next();
  }

  /** A whole number in [min, max). */
  nextInt(min: number, max: number): number {
    return this.#rng.nextInt(min, max);
  }

  /** One item of `items`, which must not be empty. */
  pick<T>(items: readonly T[]): T {
    return itemAt(items, this.#rng.nextInt(0, items.length));
  }
}
