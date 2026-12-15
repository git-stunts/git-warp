/**
 * PropertyClear — explicit node property clear operation (raw and canonical).
 *
 * Emits an LWW cleared register tombstone so `Intent.unset()` and `putNode`
 * clear properties without overloading `null` or `undefined`.
 */

import Op from './Op.ts';
import { OP_SCOPE_BOTH } from './OpScope.ts';
import { assertNonEmptyString, assertNoReservedBytes } from './validate.ts';
import { encodePropKey } from '../../services/KeyCodec.ts';
import { snapshotNodeProp, accumulatePropDiff } from './propHelpers.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { EventId } from '../../utils/EventId.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';
import ReceiptBuilder from '../../services/ReceiptBuilder.ts';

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

  mutate(state: WarpState, eventId: EventId): void {
    state.clearPropLWW(encodePropKey(this.node, this.key), eventId);
  }

  outcome(state: WarpState, eventId: EventId): OpOutcomeResult {
    return ReceiptBuilder.propSetOutcome(state, { node: this.node, key: this.key }, eventId);
  }

  snapshot(state: WarpState): SnapshotBeforeOp {
    return snapshotNodeProp(state, this.node, encodePropKey(this.node, this.key));
  }

  accumulate(diff: MutablePatchDiff, state: WarpState, before: SnapshotBeforeOp): void {
    accumulatePropDiff(diff, state, this.node, this.key, before);
  }
}
