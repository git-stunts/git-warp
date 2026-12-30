// Test-support verifier. Production code does not read the presence indexes today.
// The tests use it to verify the persisted presence records that the cone fold
// writes (#1293). #816 S4 (the selection query plane) adds the production read.

import ConeRecordError from '../../../src/domain/errors/ConeRecordError.ts';
import type GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../../src/domain/retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../../src/domain/retained/OrdinalGeometry.ts';
import type SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import type ConeEdgeRecord from '../../../src/domain/services/cone/ConeEdgeRecord.ts';
import type ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordKey, { type ConeDotSet } from '../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import type ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import { decodeEdgeKey } from '../../../src/domain/services/KeyCodec.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import type ConeRecordStorePort from '../../../src/ports/ConeRecordStorePort.ts';
import PresenceReadCost from './PresenceReadCost.ts';
import PresenceSelection from './PresenceSelection.ts';

const CODEC = new ConeRecordCborCodec(new CborCodec());
const ADDRESSES = OrdinalGeometry.dotPages();

/**
 * Selects the visible owners of one property key, or of byte content, from
 * the persisted presence records of one root.
 *
 * It opens the shared directory of the OR-Set and probes one block at each
 * marked position; a probe can miss, because another key can have marked the
 * position. Node members are intersected with the liveness blocks. Edge
 * members are not: a representative can be dead while the edge lives. Then
 * it resolves the members through their address pages, checks both endpoints
 * of each edge, and only then opens each owner's record, once.
 *
 * A member that two elements tagged (#1022) is ambiguous, and the read
 * refuses it with E_RETAINED_ADDRESS_DUPLICATE before it opens a payload.
 */
export default class PresenceSelectionReader {
  readonly #store: ConeRecordStorePort;

  constructor(store: ConeRecordStorePort) {
    this.#store = store;
  }

  async select(root: ConeRoot, set: ConeDotSet, index: SelectionIndex): Promise<PresenceSelection> {
    const read = (keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> => this.#store.readRecords(root, keys);
    const directory = await ConeSelectionDirectory.read(read, { index, set });
    const probes = directory.entries.flatMap((entry) => entry.blocks().map((block) => OrdinalBitmapBlock.empty(index, entry.chunk, block)));
    const stored = await read(probes.map((probe) => probe.key()));
    const hits = probes.flatMap((probe) => stored.selectionBlock(index, probe.chunk, probe.block) ?? []);
    const occupied = hits.filter((block) => block.cardinality > 0);
    const members = set === 'edge' ? occupied.flatMap((block) => block.ordinals()) : await liveMembers(read, occupied);
    const pageKeys = new Map(members.map((ordinal) => {
      const key = OrdinalAddressPage.keyOf(ordinal, ADDRESSES);
      return [key.toString(), key] as const;
    }));
    const pages = await read([...pageKeys.values()]);
    const named = [...new Set(members.map((ordinal) =>
      new OrdinalAddressPage(ADDRESSES, pages.dotPage(set, ordinal.writerId, ADDRESSES.pageIndexOf(ordinal.counter))).element(ordinal)))];
    const { visible, checks } = set === 'edge' ? await visibleEdges(read, named) : { visible: named, checks: 0 };
    const payloads = await read(visible.map((owner) => (set === 'edge' ? ConeRecordKey.forEdge(owner) : ConeRecordKey.forNode(owner))));
    const records = new Map(visible.map((owner) => [owner, requireOwner(payloads, set, owner)]));
    return new PresenceSelection(records, new PresenceReadCost({
      directoryVisits: directory.keys.length,
      blockHits: hits.length,
      blockMisses: probes.length - hits.length,
      liveBlocks: set === 'node' ? occupied.length : 0,
      addressPages: pageKeys.size,
      endpointChecks: checks,
      payloads: records.size,
      payloadBytes: [...records.values()].reduce((sum, record) => sum + CODEC.encode(record).byteLength, 0),
    }));
  }
}

type Read = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

async function liveMembers(read: Read, blocks: readonly OrdinalBitmapBlock[]): Promise<GraphOrdinal[]> {
  const live = await read(blocks.map(({ chunk, block }) => OrdinalBitmapBlock.empty(LIVENESS_INDEX, chunk, block).key()));
  return blocks.flatMap((block) => {
    const alive = new Set((live.selectionBlock(LIVENESS_INDEX, block.chunk, block.block)?.ordinals() ?? []).map(String));
    return block.ordinals().filter((ordinal) => alive.has(ordinal.toString()));
  });
}

async function visibleEdges(read: Read, edgeKeys: readonly string[]): Promise<{ readonly visible: string[]; readonly checks: number }> {
  const endpoints = [...new Set(edgeKeys.flatMap((edgeKey) => {
    const { from, to } = decodeEdgeKey(edgeKey);
    return [from, to];
  }))];
  const nodes = await read(endpoints.map((nodeId) => ConeRecordKey.forNode(nodeId)));
  const alive = new Set(endpoints.filter((nodeId) => nodes.node(nodeId).isAlive()));
  const visible = edgeKeys.filter((edgeKey) => {
    const { from, to } = decodeEdgeKey(edgeKey);
    return alive.has(from) && alive.has(to);
  });
  return { visible, checks: endpoints.length };
}

function requireOwner(payloads: ConeRecordSnapshot, set: ConeDotSet, owner: string): ConeNodeRecord | ConeEdgeRecord {
  const record = set === 'edge' ? payloads.storedEdge(owner) : payloads.storedNode(owner);
  if (record === null) {
    throw new ConeRecordError('Presence index names an owner whose record is absent', { code: 'E_CONE_RECORD_CORRUPT', context: { set, owner } });
  }
  return record;
}
