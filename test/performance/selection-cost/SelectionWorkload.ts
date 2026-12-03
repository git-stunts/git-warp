import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import type { WorkloadRole } from './WorkloadCost.ts';

/** Labels a measured patch with the operation it performs, or null. */
export type OperationLabel = (entry: PatchEntry) => string | null;

const UNLABELLED: OperationLabel = () => null;

/**
 * A deterministic stream of patches, each folded as one write, of which the
 * last `window` writes are measured. Every run of `patches()` yields the
 * same patches, so the baseline and the candidate fold the same history.
 * `operationOf` labels measured writes for the per-operation cost.
 */
export default class SelectionWorkload {
  readonly name: string;
  readonly role: WorkloadRole;
  readonly window: number;
  readonly operationOf: OperationLabel;
  readonly #patches: () => Iterable<PatchEntry>;

  constructor(fields: { name: string; role: WorkloadRole; window: number; patches: () => Iterable<PatchEntry>; operationOf?: OperationLabel }) {
    if (!/^[a-z0-9-]+$/.test(fields.name) || !Number.isSafeInteger(fields.window) || fields.window < 1) {
      throw new RangeError('A selection workload needs a lower-case name and a positive window');
    }
    this.name = fields.name;
    this.role = fields.role;
    this.window = fields.window;
    this.operationOf = fields.operationOf ?? UNLABELLED;
    this.#patches = fields.patches;
    Object.freeze(this);
  }

  patches(): Iterable<PatchEntry> {
    return this.#patches();
  }
}
