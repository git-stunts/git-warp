import PatchError from '../errors/PatchError.ts';
import type { MutablePatchDiff } from '../types/PatchDiff.ts';
import type OpOutcomeResult from '../types/ops/OpOutcomeResult.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import type { SnapshotBeforeOp } from '../types/ops/SnapshotBeforeOp.ts';
import type { EventId } from '../utils/EventId.ts';
import OpStrategy from './OpStrategy.ts';
import type WarpState from './state/WarpState.ts';

/**
 * The strategy registry entry of `ReferenceAttach` (#819). It accepts only a
 * hydrated `ReferenceAttach` and delegates to the operation, so the registry
 * and the reducer apply the same effect.
 */
export default class ReferenceAttachStrategy extends OpStrategy {
  readonly receiptName = 'ReferenceAttach';

  validate(op: object): void {
    requireAttach(op);
  }

  mutate(state: WarpState, op: object, eventId: EventId): void {
    requireAttach(op).mutate(state, eventId);
  }

  outcome(state: WarpState, op: object, eventId: EventId): OpOutcomeResult {
    return requireAttach(op).outcome(state, eventId);
  }

  snapshot(state: WarpState, op: object): SnapshotBeforeOp {
    return requireAttach(op).snapshot(state);
  }

  // eslint-disable-next-line max-params -- #819: OpStrategy.accumulate fixes this four-parameter signature for every registry entry.
  accumulate(diff: MutablePatchDiff, state: WarpState, op: object, before: SnapshotBeforeOp): void {
    requireAttach(op).accumulate(diff, state, before);
  }
}

function requireAttach(op: object): ReferenceAttach {
  if (!(op instanceof ReferenceAttach)) {
    throw new PatchError('ReferenceAttach strategy requires a hydrated ReferenceAttach', { code: 'E_PATCH_UNHYDRATED_OP' });
  }
  return op;
}
