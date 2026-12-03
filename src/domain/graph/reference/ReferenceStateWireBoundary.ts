import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { EventId } from '../../utils/EventId.ts';
import AttachmentKey from '../AttachmentKey.ts';
import GraphIdentity from './GraphIdentity.ts';
import type GraphReferenceCodecPort from '../../../ports/GraphReferenceCodecPort.ts';
import type GraphReference from './GraphReference.ts';
import GraphReferenceWireBoundary from './GraphReferenceWireBoundary.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import LiveSlotRegister from './LiveSlotRegister.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import OwnershipFact, { type ReferenceOwner } from './OwnershipFact.ts';
import ReferenceAttachmentId from './ReferenceAttachmentId.ts';
import ReferenceState from './ReferenceState.ts';

/** One ownership fact and its incarnation dots in a checkpoint. */
export type OwnedReferenceWire = {
  readonly graph: string;
  readonly owner: readonly string[];
  readonly slot: string;
  readonly attachment: string;
  readonly reference: Uint8Array;
  readonly incarnation: readonly string[];
};

/** The event id that orders one live value. */
export type ReferenceEventWire = { readonly lamport: number; readonly writerId: string; readonly patchSha: string; readonly opIndex: number };

/** One live slot value in a checkpoint. */
export type LiveReferenceWire = {
  readonly owner: readonly string[];
  readonly slot: string;
  readonly reference: Uint8Array;
  readonly eventId: ReferenceEventWire;
};

/** The `references` field of a full-v8 checkpoint state (#819). */
export type ReferenceStateWire = {
  readonly owned: readonly OwnedReferenceWire[];
  readonly live: readonly LiveReferenceWire[];
};

/**
 * The boundary between a materialized reference state and its typed
 * checkpoint fields (#819). Ownership facts are written with their
 * incarnation dots, so snapshot, compaction and reopen keep every fact and
 * the owner incarnation it binds to. Readers of untyped bytes check field
 * types first; the domain constructors validate every part.
 */
export default class ReferenceStateWireBoundary {
  /** The checkpoint fields of `state`, in attachment and slot order. */
  static wireOf(state: ReferenceState, codec: GraphReferenceCodecPort): ReferenceStateWire {
    return {
      owned: state.ownedEntries().map(({ fact, incarnation }) => ({
        graph: fact.parent.toString(),
        owner: GraphReferenceWireBoundary.ownerWireOf(fact.owner),
        slot: fact.slot.toString(),
        attachment: fact.attachment.toString(),
        reference: codec.encode(fact.reference),
        incarnation: [...incarnation],
      })),
      live: state.liveRegisters().map((register) => ({
        owner: GraphReferenceWireBoundary.ownerWireOf(register.owner),
        slot: register.slot.toString(),
        reference: codec.encode(register.reference),
        eventId: {
          lamport: register.eventId.lamport,
          writerId: register.eventId.writerId,
          patchSha: register.eventId.patchSha,
          opIndex: register.eventId.opIndex,
        },
      })),
    };
  }

  /** The reference state of `wire`. */
  static stateOf(wire: ReferenceStateWire, codec: GraphReferenceCodecPort): ReferenceState {
    return ReferenceState.from({
      owned: wire.owned.map((entry) => ({
        fact: new OwnershipFact({
          parent: new GraphIdentity(entry.graph),
          owner: ownerOf(entry.owner),
          slot: new AttachmentKey(entry.slot),
          attachment: new ReferenceAttachmentId(entry.attachment),
          reference: referenceOf(codec.decode(entry.reference), OwnedGraphReference),
        }),
        incarnation: entry.incarnation,
      })),
      live: wire.live.map((entry) => new LiveSlotRegister({
        owner: ownerOf(entry.owner),
        slot: new AttachmentKey(entry.slot),
        reference: referenceOf(codec.decode(entry.reference), LiveGraphReference),
        eventId: new EventId(entry.eventId.lamport, entry.eventId.writerId, entry.eventId.patchSha, entry.eventId.opIndex),
      })),
    });
  }
}

function ownerOf(wire: readonly string[]): ReferenceOwner {
  const owner = GraphReferenceWireBoundary.ownerOf(wire);
  if (owner === null) {
    throw new GraphReferenceError('A checkpoint reference owner must be [node] or [from, to, label]', 'E_GRAPH_REFERENCE_INVALID');
  }
  return owner;
}

function referenceOf<TReference extends OwnedGraphReference | LiveGraphReference>(
  reference: GraphReference,
  kind: abstract new (...args: never[]) => TReference,
): TReference {
  if (!(reference instanceof kind)) {
    throw new GraphReferenceError('A checkpoint reference entry holds the wrong reference kind', 'E_GRAPH_REFERENCE_INVALID');
  }
  return reference;
}
