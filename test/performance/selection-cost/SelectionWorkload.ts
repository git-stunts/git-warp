import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import type { WorkloadRole } from './WorkloadCost.ts';

/**
 * A deterministic stream of patches, each folded as one write, of which the
 * last `window` writes are measured. Every run of `patches()` yields the
 * same patches, so the baseline and the candidate fold the same history.
 */
export default class SelectionWorkload {
  readonly name: string;
  readonly role: WorkloadRole;
  readonly window: number;
  readonly #patches: () => Iterable<PatchEntry>;

  constructor(fields: { name: string; role: WorkloadRole; window: number; patches: () => Iterable<PatchEntry> }) {
    if (!/^[a-z0-9-]+$/.test(fields.name) || !Number.isSafeInteger(fields.window) || fields.window < 1) {
      throw new RangeError('A selection workload needs a lower-case name and a positive window');
    }
    this.name = fields.name;
    this.role = fields.role;
    this.window = fields.window;
    this.#patches = fields.patches;
    Object.freeze(this);
  }

  patches(): Iterable<PatchEntry> {
    return this.#patches();
  }
}
