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
import { canonicalPreviousEvents } from '../../utils/previousEvents.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';
import ReceiptBuilder from '../../services/ReceiptBuilder.ts';

/** The fields of a node property clear, given as one object. */
export type PropertyClearFields = {
  readonly node: string;
  readonly key: string;
  /** The previous-version link (#1652). Omit it, or give `undefined`, for a clear that records none. */
  readonly previous?: readonly EventId[] | undefined;
};

type PropertyClearArguments = [node: string, key: string] | [fields: PropertyClearFields];

export default class PropertyClear extends Op<'PropertyClear'> {
  readonly receiptName = 'PropertyClear' as const;
  readonly node: string;
  readonly key: string;
  /**
   * The events of the versions that this clear's basis held (#1652), with the
   * rules of a property set: an empty array is a clear of a key that the basis
   * held no version of, and an absent field means that the link is not known.
   */
  declare readonly previous?: readonly EventId[];

  constructor(node: string, key: string);
  constructor(fields: PropertyClearFields);
  constructor(...given: PropertyClearArguments) {
    super('PropertyClear', OP_SCOPE_BOTH);
    const fields: PropertyClearFields = given.length === 1 ? given[0] : { node: given[0], key: given[1] };
    assertNonEmptyString(fields.node, 'PropertyClear', 'node');
    assertNonEmptyString(fields.key, 'PropertyClear', 'key');
    assertNoReservedBytes(fields.node, 'PropertyClear', 'node');
    assertNoReservedBytes(fields.key, 'PropertyClear', 'key');
    this.node = fields.node;
    this.key = fields.key;
    if (fields.previous !== undefined) {
      this.previous = canonicalPreviousEvents(fields.previous);
    }
    Object.freeze(this);
  }

  validate(): void { /* validated in constructor */ }

  mutate(state: WarpState, eventId: EventId): void {
    state.clearPropLWW(encodePropKey(this.node, this.key), eventId, this.previous);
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
