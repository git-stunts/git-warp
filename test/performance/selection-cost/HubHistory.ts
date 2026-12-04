import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import PatchMint from './PatchMint.ts';

/** Edges per writer that the existing-writer workload measures after the newcomer. */
export const EXISTING_WRITER_WRITES = 200;

/** A writer id of the generated form (`w_` and 26 base32 digits) that sorts at `index`. */
export function hubWriter(index: number): string {
  return `w_${index.toString(32).padStart(26, '0')}`;
}

/**
 * Hub histories for the directory worst case (#816 ruling of 2026-12-03):
 * writers that each add edges into one hub node under one label.
 */
export default class HubHistory {
  readonly #mint = new PatchMint();

  /** `listed` writers (ids 1 to `listed`) each add one edge into the hub, then writer 0, which sorts first, adds its first edge. */
  *newcomer(listed: number): Generator<PatchEntry> {
    yield* this.#listed(listed);
    yield this.#edge(0, 'n-0');
  }

  /**
   * After the newcomer, writers already listed keep adding edges into the hub:
   * the newcomer and the last listed writer alternate, EXISTING_WRITER_WRITES
   * times, inside the blocks they already hold.
   */
  *existingWriters(listed: number): Generator<PatchEntry> {
    yield* this.newcomer(listed);
    for (let write = 0; write < EXISTING_WRITER_WRITES; write += 1) {
      yield this.#edge(write % 2 === 0 ? 0 : listed, 'm');
    }
  }

  /** `count` writers arrive in descending id order, so each one sorts before every writer listed so far, and adds one edge into the hub. */
  *successiveNewcomers(count: number): Generator<PatchEntry> {
    const owner = hubWriter(count + 1);
    yield this.#mint.patch(owner, [new NodeAdd('hub', this.#mint.dot(owner))]);
    for (let index = count; index >= 1; index -= 1) {
      yield this.#edge(index, `n-${String(index)}`);
    }
  }

  *#listed(listed: number): Generator<PatchEntry> {
    const owner = hubWriter(1);
    yield this.#mint.patch(owner, [new NodeAdd('hub', this.#mint.dot(owner))]);
    for (let index = 1; index <= listed; index += 1) {
      yield this.#edge(index, `n-${String(index)}`);
    }
  }

  #edge(index: number, from: string): PatchEntry {
    const writer = hubWriter(index);
    return this.#mint.patch(writer, [new EdgeAdd({ from, to: 'hub', label: 'cites', dot: this.#mint.dot(writer) })]);
  }
}
