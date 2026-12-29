import WarpError from '../../errors/WarpError.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';
import SavedOwnedReferenceMark from '../SavedOwnedReferenceMark.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';

/**
 * The owned-reference admission that the tail patches of a checkpoint-tail
 * optic source pass, each as a whole, before the read reads any op (#819,
 * F-23).
 *
 * The binding is module-internal on purpose. `CheckpointTailOpticSource` is
 * reachable from the public `Optic` and `Coordinate` declarations, so a
 * policy member on it would publish the policy and its refusal types. The
 * source that owns the policy binds it here; the tail scan reads it here.
 *
 * An unbound source reads under the policy that the admission step
 * resolves for an absent one (#1313), the closed production gate: a missing
 * binding can refuse more history, never admit more.
 */
export default class CheckpointTailAdmissionBinding {
  static readonly #bindings = new WeakMap<CheckpointTailOpticSource, ReferenceAdmissionPolicy>();

  /** Binds `admission` to `source`; a look-alike policy is refused, so a read cannot skip admission. */
  static bind(source: CheckpointTailOpticSource, admission: ReferenceAdmissionPolicy): void {
    if (!(admission instanceof ReferenceAdmissionPolicy)) {
      throw new WarpError(
        'A checkpoint-tail optic source binds a ReferenceAdmissionPolicy',
        'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE',
        { context: { field: 'admission' } },
      );
    }
    CheckpointTailAdmissionBinding.#bindings.set(source, admission);
  }

  /** The admission bound to `source`; the closed production gate when nothing is bound. */
  static of(source: CheckpointTailOpticSource): ReferenceAdmissionPolicy {
    return CheckpointTailAdmissionBinding.stepOf(source).policy;
  }

  /** The admission step that the tail patches and the basis mark of `source` pass (#1313). */
  static stepOf(source: CheckpointTailOpticSource): ReferenceAdmissionStep {
    return ReferenceAdmissionStep.under(CheckpointTailAdmissionBinding.#bindings.get(source));
  }

  /**
   * Refuses the checkpoint basis that `source` is about to admit when it was
   * marked at creation as holding owned graph reference facts and the bound
   * admission is closed (#1310). It reads only the mark, never the checkpoint
   * state. A look-alike mark is refused, so a basis cannot skip the check.
   * #814 deletes the mark with the legacy checkpoint-tail readers.
   */
  static requireAdmittedMark(source: CheckpointTailOpticSource, checkpointSha: string, mark: SavedOwnedReferenceMark): void {
    if (!(mark instanceof SavedOwnedReferenceMark)) {
      throw new WarpError(
        'A checkpoint-tail basis carries a SavedOwnedReferenceMark',
        'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE',
        { context: { field: 'ownedReferences' } },
      );
    }
    if (!mark.holdsOwnedFacts) {
      return;
    }
    const refusal = CheckpointTailAdmissionBinding.stepOf(source).refusedMark(`checkpoint ${checkpointSha}`);
    if (refusal !== null) {
      throw refusal.toError();
    }
  }
}
