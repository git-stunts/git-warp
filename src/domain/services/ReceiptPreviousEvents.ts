import EdgePropSet from '../types/ops/EdgePropSet.ts';
import PropertyClear from '../types/ops/PropertyClear.ts';
import NodePropSet from '../types/ops/NodePropSet.ts';
import type Op from '../types/ops/Op.ts';
import OpApplied from '../types/ops/OpApplied.ts';
import type OpOutcomeResult from '../types/ops/OpOutcomeResult.ts';
import type { OpOutcome } from '../types/TickReceipt.ts';
import type { EventId } from '../utils/EventId.ts';

/** The previous-version link of a canonical property set; `undefined` for any other operation. */
function previousEventsOf(op: Op): readonly EventId[] | undefined {
  return op instanceof NodePropSet || op instanceof EdgePropSet || op instanceof PropertyClear ? op.previous : undefined;
}

/**
 * Adds the previous-version link (#1334) to the receipt entry of a property
 * set or clear that was applied. The receipt keeps the distinction of the write: an
 * empty array is a first write, and an entry without the field is a write
 * that recorded no link. An operation that was not applied reports no link,
 * because the register keeps another write.
 */
export function reportPreviousEvents(entry: OpOutcome, op: Op, outcome: OpOutcomeResult): OpOutcome {
  const previous = outcome instanceof OpApplied ? previousEventsOf(op) : undefined;
  return previous === undefined ? entry : { ...entry, previous };
}
