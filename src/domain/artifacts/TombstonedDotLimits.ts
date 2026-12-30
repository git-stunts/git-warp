import { Dot } from '../crdt/Dot.ts';
import WarpError from '../errors/WarpError.ts';
import { compareStrings } from '../utils/StringComparison.ts';

/**
 * For each writer, the highest counter among the tombstoned node dots that
 * the node entries of a checkpoint hold (#1648).
 *
 * A remove deletes the dots that it lists, whichever node it names, so the
 * tombstone of a dot can lie under a node other than the one that a tail
 * patch adds with that dot. The checkpoint lists such a tombstone only in the
 * record of the node that holds it. This summary bounds what a read must
 * know: a dot above the limit of its writer has no tombstone under any node.
 * A dot at or below it can have one. It holds one dot for each writer.
 */
export default class TombstonedDotLimits {
  /** One encoded dot for each writer, in ascending writer id order. */
  readonly dots: readonly string[];
  readonly #counters: ReadonlyMap<string, number>;

  constructor(dots: readonly string[]) {
    this.#counters = requireAscendingWriters(dots);
    this.dots = Object.freeze([...dots]);
    Object.freeze(this);
  }

  /** The limits of a set of tombstoned dots. */
  static of(tombstonedDots: Iterable<string>): TombstonedDotLimits {
    const highest = new Map<string, Dot>();
    for (const encoded of tombstonedDots) {
      const dot = Dot.decode(encoded);
      if (dot.counter > (highest.get(dot.writerId)?.counter ?? 0)) {
        highest.set(dot.writerId, dot);
      }
    }
    return new TombstonedDotLimits([...highest.values()]
      .sort((left, right) => compareStrings(left.writerId, right.writerId))
      .map((dot) => Dot.encode(dot)));
  }

  /** Whether a node entry can hold a tombstone for the dot. */
  covers(encodedDot: string): boolean {
    const dot = Dot.decode(encodedDot);
    return dot.counter <= (this.#counters.get(dot.writerId) ?? 0);
  }
}

function requireAscendingWriters(dots: readonly string[]): ReadonlyMap<string, number> {
  const counters = new Map<string, number>();
  let previous = '';
  for (const encoded of dots) {
    const dot = Dot.decode(encoded);
    if (previous >= dot.writerId) {
      throw new WarpError('Tombstoned dot limits must name each writer once, in ascending order', 'E_INVALID_SHARD');
    }
    counters.set(dot.writerId, dot.counter);
    previous = dot.writerId;
  }
  return counters;
}
