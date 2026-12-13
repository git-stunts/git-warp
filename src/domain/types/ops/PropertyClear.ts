import Op from './Op.ts';
import { OP_SCOPE_BOTH } from './OpScope.ts';
import { assertNonEmptyString, assertNoReservedBytes } from './validate.ts';
import PatchError from '../../errors/PatchError.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { EventId } from '../../utils/EventId.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';

export default class PropertyClear extends Op<'PropertyClear'> {
  readonly receiptName = 'PropertyClear' as const;
  readonly node: string;
  readonly key: string;

  constructor(node: string, key: string) {
    super('PropertyClear', OP_SCOPE_BOTH);
    assertNonEmptyString(node, 'PropertyClear', 'node');
    assertNonEmptyString(key, 'PropertyClear', 'key');
    assertNoReservedBytes(node, 'PropertyClear', 'node');
    assertNoReservedBytes(key, 'PropertyClear', 'key');
    this.node = node;
    this.key = key;
    Object.freeze(this);
  }

  validate(): void { /* validated in constructor */ }

  mutate(_state: WarpState, _eventId: EventId): void {
    throw new PatchError('PropertyClear is not implemented yet', { code: 'E_NOT_IMPLEMENTED' });
  }

  outcome(_state: WarpState, _eventId: EventId): OpOutcomeResult {
    throw new PatchError('PropertyClear is not implemented yet', { code: 'E_NOT_IMPLEMENTED' });
  }

  snapshot(_state: WarpState): SnapshotBeforeOp {
    throw new PatchError('PropertyClear is not implemented yet', { code: 'E_NOT_IMPLEMENTED' });
  }

  accumulate(_diff: MutablePatchDiff, _state: WarpState, _before: SnapshotBeforeOp): void {
    throw new PatchError('PropertyClear is not implemented yet', { code: 'E_NOT_IMPLEMENTED' });
  }
}
