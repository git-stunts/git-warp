import type Patch from '../../types/Patch.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';

/** Reads one stored patch by its commit id. */
export type CheckpointTailPatchReader = (sha: string) => Promise<Patch>;

/**
 * The single-patch reader of a checkpoint-tail optic source.
 *
 * A bounded read uses it to read the one checkpoint patch that last added its
 * node (#1648). The binding is module-internal for the same reason as
 * `CheckpointTailAdmissionBinding`: `CheckpointTailOpticSource` is reachable
 * from public declarations. A source that bound no reader is not refused; a
 * read that needs the patch then refuses, because it cannot decide.
 */
export default class CheckpointTailPatchBinding {
  static readonly #bindings = new WeakMap<CheckpointTailOpticSource, CheckpointTailPatchReader>();

  static bind(source: CheckpointTailOpticSource, reader: CheckpointTailPatchReader): void {
    CheckpointTailPatchBinding.#bindings.set(source, reader);
  }

  static of(source: CheckpointTailOpticSource): CheckpointTailPatchReader | null {
    return CheckpointTailPatchBinding.#bindings.get(source) ?? null;
  }
}
