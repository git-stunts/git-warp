import WarpError from '../../domain/errors/WarpError.ts';
import type { NodeLifecycleShard } from '../../domain/artifacts/NodeLifecycleShard.ts';
import type NodeLiveDots from '../../domain/artifacts/NodeLiveDots.ts';
import type { EventId } from '../../domain/utils/EventId.ts';
import type LegacyEventId from '../../domain/utils/LegacyEventId.ts';

type EncodedEventId = readonly [number, string, string, number];
type EncodedRegisterEntry =
  | readonly [string, EncodedEventId]
  | readonly [string, EncodedEventId, true];
type EncodedNodeLifecycleRecord = readonly [
  EncodedEventId | null,
  EncodedEventId | null,
  readonly EncodedEventId[],
  readonly EncodedRegisterEntry[],
  readonly string[],
  readonly string[],
  ...(readonly [] | readonly [true]),
];

/**
 * The current-schema payload of one node lifecycle shard. Records, pending
 * removes, registers, tombstoned dots and live dots are already in canonical order on
 * the shard, so equal shards encode to equal bytes. `NodeLifecycleShardReader`
 * is the decoder.
 */
export function nodeLifecycleShardPayload(shard: NodeLifecycleShard): {
  readonly schemaVersion: number;
  readonly entries: readonly (readonly [string, EncodedNodeLifecycleRecord])[];
} {
  return {
    schemaVersion: shard.schemaVersion,
    entries: shard.records.map((record) => [record.nodeId, [
      optionalEvent(record.birth),
      optionalEvent(record.clear),
      record.pendingRemoves.map(encodeEvent),
      [...record.registers].map(([key, event]) => encodeRegister(key, event, record.isRegisterCleared(key))),
      [...record.tombstonedDots],
      ...encodeLiveDots(record.liveDots),
    ]]),
  };
}

/** Writes no record that does not know its live dots: only an earlier schema has one. */
function encodeLiveDots(liveDots: NodeLiveDots | null): readonly [readonly string[], ...(readonly [] | readonly [true])] {
  if (liveDots === null) {
    throw new WarpError('Node lifecycle record without live dots cannot be written', 'E_INDEX_SHARD_SCHEMA');
  }
  return liveDots.complete ? [liveDots.dots] : [liveDots.dots, true];
}

function encodeRegister(key: string, event: EventId | LegacyEventId, cleared: boolean): EncodedRegisterEntry {
  return cleared ? [key, encodeEvent(event), true] : [key, encodeEvent(event)];
}

function optionalEvent(event: EventId | null): EncodedEventId | null {
  return event === null ? null : encodeEvent(event);
}

function encodeEvent(event: EventId | LegacyEventId): EncodedEventId {
  return [event.lamport, event.writerId, event.patchSha, event.opIndex];
}
