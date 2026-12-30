/**
 * NodePropSet — canonical node property operation (internal only).
 * Lowered to PropSet on the wire.
 */

import Op from './Op.ts';
import { OP_SCOPE_CANONICAL } from './OpScope.ts';
import { assertNonEmptyString, assertNoReservedBytes } from './validate.ts';
import { encodePropKey } from '../../services/KeyCodec.ts';
import { mutateProp, snapshotNodeProp, accumulatePropDiff } from './propHelpers.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { EventId } from '../../utils/EventId.ts';
import { canonicalPreviousEvents } from '../../utils/previousEvents.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';
import ReceiptBuilder from '../../services/ReceiptBuilder.ts';

/** The fields of a node property write, given as one object. */
export type NodePropSetFields = {
  readonly node: string;
  readonly key: string;
  readonly value: NodePropSet['value'];
  /** The previous-version link (#1334). Omit it, or give `undefined`, for a write that records none. */
  readonly previous?: readonly EventId[] | undefined;
};

type NodePropSetArguments = [node: string, key: string, value: NodePropSet['value']] | [fields: NodePropSetFields];

export default class NodePropSet extends Op<'NodePropSet'> {
  readonly receiptName = 'NodePropSet' as const;
  readonly node: string;
  readonly key: string;
  readonly value: unknown; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  /**
   * The events of the versions that this write's basis held (#1334). An empty
   * array is a first write. The field is absent when the write records no
   * link (an old patch): its earlier versions are then found by replay.
   */
  declare readonly previous?: readonly EventId[];

  constructor(node: string, key: string, value: unknown); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  constructor(fields: NodePropSetFields);
  constructor(...given: NodePropSetArguments) {
    super('NodePropSet', OP_SCOPE_CANONICAL);
    const fields: NodePropSetFields = given.length === 1 ? given[0] : { node: given[0], key: given[1], value: given[2] };
    assertNonEmptyString(fields.node, 'NodePropSet', 'node');
    assertNonEmptyString(fields.key, 'NodePropSet', 'key');
    assertNoReservedBytes(fields.node, 'NodePropSet', 'node');
    assertNoReservedBytes(fields.key, 'NodePropSet', 'key');
    this.node = fields.node;
    this.key = fields.key;
    this.value = fields.value;
    if (fields.previous !== undefined) {
      this.previous = canonicalPreviousEvents(fields.previous);
    }
    Object.freeze(this);
  }

  validate(): void { /* validated in constructor */ }

  mutate(state: WarpState, eventId: EventId): void {
    mutateProp(state, encodePropKey(this.node, this.key), eventId, { value: this.value, previous: this.previous });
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
