import WarpError from '../../errors/WarpError.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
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
 * An unbound source reads under `ReferenceAdmissionPolicy.CURRENT`, the
 * closed production gate: a missing binding can refuse more history, never
 * admit more.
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
    return CheckpointTailAdmissionBinding.#bindings.get(source) ?? ReferenceAdmissionPolicy.CURRENT;
  }
}
