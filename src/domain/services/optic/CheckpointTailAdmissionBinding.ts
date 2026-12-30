import WarpError from '../../errors/WarpError.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';
import SavedOwnedReferenceMark from '../SavedOwnedReferenceMark.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';

/** The code of every refusal of this binding. */
const SOURCE_ERROR_CODE = 'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE';
/** The refusal context of a read through a source that bound no admission. */
const UNBOUND = Object.freeze({ field: 'admission', reason: 'unbound' });
/** The refusal context of a second bind on one source. */
const ALREADY_BOUND = Object.freeze({ field: 'admission', reason: 'already-bound' });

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
 * A source binds once, and an unbound source is refused (#1324). There is no
 * fallback policy: a source that missed its bind cannot read under the
 * production gate and ignore a stricter policy when #821 opens that gate, and
 * a built source cannot be widened by a later bind. The binding is by
 * identity, so a proxy or a copy of a bound source is unbound.
 *
 * The tail patches and the basis mark pass the admission step under the
 * bound policy (#1313); the step never receives an absent policy here.
 */
export default class CheckpointTailAdmissionBinding {
  static readonly #bindings = new WeakMap<CheckpointTailOpticSource, ReferenceAdmissionPolicy>();

  /**
   * Binds `admission` to `source`, once. A look-alike policy is refused, so a
   * read cannot skip admission; a second bind is refused, so it cannot widen
   * the admission of a built source (#1324, F-35).
   */
  static bind(source: CheckpointTailOpticSource, admission: ReferenceAdmissionPolicy): void {
    if (!(admission instanceof ReferenceAdmissionPolicy)) {
      throw new WarpError(
        'A checkpoint-tail optic source binds a ReferenceAdmissionPolicy',
        SOURCE_ERROR_CODE,
        { context: { field: 'admission' } },
      );
    }
    if (CheckpointTailAdmissionBinding.#bindings.has(source)) {
      throw new WarpError('A checkpoint-tail optic source binds its admission once', SOURCE_ERROR_CODE, { context: ALREADY_BOUND });
    }
    CheckpointTailAdmissionBinding.#bindings.set(source, admission);
  }

  /** The admission bound to `source`. An unbound source is refused; it never reads under a fallback policy (#1324, F-34). */
  static of(source: CheckpointTailOpticSource): ReferenceAdmissionPolicy {
    const admission = CheckpointTailAdmissionBinding.#bindings.get(source);
    if (admission === undefined) {
      throw new WarpError('A checkpoint-tail optic source reads only under the admission that was bound to it', SOURCE_ERROR_CODE, { context: UNBOUND });
    }
    return admission;
  }

  /**
   * The admission step that the tail patches and the basis mark of `source`
   * pass, under its bound admission (#1313). An unbound source is refused.
   */
  static stepOf(source: CheckpointTailOpticSource): ReferenceAdmissionStep {
    return ReferenceAdmissionStep.under(CheckpointTailAdmissionBinding.of(source));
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
        SOURCE_ERROR_CODE,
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
