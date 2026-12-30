/**
 * PropSet — raw/wire-format property operation.
 *
 * This is the persisted form. Edge properties use a \x01-prefixed node
 * field. See NodePropSet and EdgePropSet for the canonical (internal)
 * representations.
 */

import Op from './Op.ts';
import { OP_SCOPE_RAW } from './OpScope.ts';
import { assertNonEmptyString, assertNoReservedBytes } from './validate.ts';
import { encodePropKey, EDGE_PROP_PREFIX } from '../../services/KeyCodec.ts';
import { mutateProp, snapshotNodeProp, accumulatePropDiff } from './propHelpers.ts';
import PatchError from '../../errors/PatchError.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { EventId } from '../../utils/EventId.ts';
import { canonicalPreviousEvents } from '../../utils/previousEvents.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';
import ReceiptBuilder from '../../services/ReceiptBuilder.ts';

/** The fields of a wire property write, given as one object. */
export type PropSetFields = {
  readonly node: string;
  readonly key: string;
  readonly value: PropSet['value'];
  /** The previous-version link (#1334). Omit it, or give `undefined`, for a write that records none. */
  readonly previous?: readonly EventId[] | undefined;
};

type PropSetArguments = [node: string, key: string, value: PropSet['value']] | [fields: PropSetFields];

export default class PropSet extends Op<'PropSet'> {
  readonly receiptName = 'PropSet' as const;
  readonly node: string;
  readonly key: string;
  readonly value: unknown; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  /**
   * The events of the versions that this write's basis held (#1334), as the
   * optional wire field `previous`. An empty array is a first write. The
   * field is absent, and takes no bytes, when the write records no link (an
   * old patch): its earlier versions are then found by replay.
   */
  declare readonly previous?: readonly EventId[];

  constructor(node: string, key: string, value: unknown); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  constructor(fields: PropSetFields);
  constructor(...given: PropSetArguments) {
    super('PropSet', OP_SCOPE_RAW);
    const fields: PropSetFields = given.length === 1 ? given[0] : { node: given[0], key: given[1], value: given[2] };
    assertNonEmptyString(fields.node, 'PropSet', 'node');
    assertNonEmptyString(fields.key, 'PropSet', 'key');
    assertNoReservedBytes(fields.key, 'PropSet', 'key');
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
    if (this.node[0] === EDGE_PROP_PREFIX) {
      throw new PatchError(
        'Unnormalized legacy edge-property PropSet reached canonical apply path. ' +
        'Call normalizeRawOp() at the decode boundary.',
        { context: { opType: 'PropSet', node: this.node } },
      );
    }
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
