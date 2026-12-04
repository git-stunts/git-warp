import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import Patch from '../../../src/domain/types/Patch.ts';

/**
 * Mints the dots, Lamport ticks and commit ids of generated patches: each
 * writer's counter and Lamport clock grow by one per dot and per patch, and
 * every patch gets the next commit id.
 */
export default class PatchMint {
  readonly #counters = new Map<string, number>();
  readonly #clocks = new Map<string, number>();
  #shas = 0;

  /** The next dot of `writer`. */
  dot(writer: string): Dot {
    const counter = (this.#counters.get(writer) ?? 0) + 1;
    this.#counters.set(writer, counter);
    return new Dot(writer, counter);
  }

  /** A patch of `writer` holding `ops`, at its next Lamport tick. */
  patch(writer: string, ops: readonly PatchOp[]): PatchEntry {
    const lamport = (this.#clocks.get(writer) ?? 0) + 1;
    this.#clocks.set(writer, lamport);
    this.#shas += 1;
    const patch = new Patch({ writer, lamport, context: {}, ops: [...ops] });
    return new PatchEntry({ patch, sha: this.#shas.toString(16).padStart(40, '0') });
  }
}
