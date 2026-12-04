import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { compareEventIds, EventId } from '../../utils/EventId.ts';
import AttachmentKey from '../AttachmentKey.ts';
import EdgeRecord from '../EdgeRecord.ts';
import NodeRecord from '../NodeRecord.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import type { ReferenceOwner } from './OwnershipFact.ts';

/**
 * The last-writer-wins live value of one reference slot (#819, #1200 ruling
 * M2: live plus live keeps the existing LWW policy). The event id of the
 * attach that wrote it orders concurrent live writes.
 *
 * A live value is not an ownership fact. An owned fact in the same slot takes
 * precedence over it in the slot projection, which discloses the live value.
 */
export default class LiveSlotRegister {
  readonly owner: ReferenceOwner;
  readonly slot: AttachmentKey;
  readonly reference: LiveGraphReference;
  readonly eventId: EventId;

  constructor(parts: { readonly owner: ReferenceOwner; readonly slot: AttachmentKey; readonly reference: LiveGraphReference; readonly eventId: EventId }) {
    const checks = [
      parts.owner instanceof NodeRecord || parts.owner instanceof EdgeRecord,
      parts.slot instanceof AttachmentKey,
      parts.reference instanceof LiveGraphReference,
      parts.eventId instanceof EventId,
    ];
    if (checks.includes(false)) {
      throw new GraphReferenceError('A live slot register needs an owner, a slot, a live reference and an event id', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.owner = parts.owner;
    this.slot = parts.slot;
    this.reference = parts.reference;
    this.eventId = parts.eventId;
    Object.freeze(this);
  }

  /** The register that wins last-writer-wins between this one and `other`. */
  winner(other: LiveSlotRegister): LiveSlotRegister {
    return compareEventIds(other.eventId, this.eventId) > 0 ? other : this;
  }
}
