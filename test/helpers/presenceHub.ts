import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBranch from '../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import Patch from '../../src/domain/types/Patch.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from './InMemoryConeRecordStore.ts';
import { directoryRoots, writerAt } from './selectionDirectoryFixtures.ts';

/*
 * The property-key bound of the shared presence directory (#1281 C3c, #1293).
 * Every listed writer fills the same keys on its own node. Then a newcomer
 * adds its own node with K of those keys. Imports no test runner, so the
 * unit test and the performance script measure the same fold.
 */

/** Listed writers sort after the newcomer. */
const LISTED_OFFSET = 1_024;
const CODEC = new ConeRecordCborCodec(new CborCodec());
export const NEWCOMER = writerAt(0);
export const listedWriter = (position: number): string => writerAt(LISTED_OFFSET + position);

export type PresenceSeed = { readonly store: InMemoryConeRecordStore; readonly root: ConeRoot };

/** The writes of one fold: the unchanged S2 plane, the shared presence directory and the presence blocks. */
export type PresenceFoldWrites = {
  readonly root: ConeRoot;
  readonly presenceDirectory: readonly string[];
  readonly presenceDirectoryBytes: number;
  readonly presenceBlocks: number;
  readonly presenceBlockBytes: number;
  readonly otherSelection: readonly string[];
};

let shas = 0;
function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

/** `writer` adds its own node, at `counter`, with the first `keys` property keys. */
export function ownNode(writer: string, keys: number, counter = 1): PatchEntry {
  const id = `n-${writer}-${String(counter)}`;
  return entry(writer, [
    new NodeAdd(id, new Dot(writer, counter)),
    ...Array.from({ length: keys }, (_unused, key) => new NodePropSet(id, `key-${String(key)}`, key)),
  ]);
}

async function foldInto(session: ConeFoldSession, patch: PatchEntry): Promise<void> {
  if (!(await ConeFold.fold(session, patch) instanceof ConeFolded)) {
    throw new Error('The fixture patch did not fold');
  }
}

/** `listed` writers that each filled the same `keys` keys on its own node. */
export async function presenceSeed(listed: number, keys: number): Promise<PresenceSeed> {
  const store = new InMemoryConeRecordStore();
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  for (let position = 0; position < listed; position += 1) {
    await foldInto(session, ownNode(listedWriter(position), keys));
  }
  return { store, root: await session.commit() };
}

/** Folds one patch and separates what it wrote. */
export async function presenceWrites({ store, root }: PresenceSeed, patch: PatchEntry): Promise<PresenceFoldWrites> {
  const staged: ConeRecord[] = [];
  const write = store.writeRecords.bind(store);
  store.writeRecords = async (at, records) => {
    staged.push(...records);
    return await write(at, records);
  };
  const session = new ConeFoldSession({ store, root });
  await foldInto(session, patch);
  const next = await session.commit();
  store.writeRecords = write;
  const shared = directoryRoots({ index: SelectionIndex.content(), set: 'node' })[0].directory;
  const selection = staged.filter((record) => record.key().family === 'selection');
  const blocks = selection.filter((record) => record instanceof OrdinalBitmapBlock && record.index.isPresence());
  const directory = selection.filter((record) =>
    (record instanceof SelectionDirectoryBranch || record instanceof SelectionDirectoryBucket) && record.address.directory === shared);
  const presence = new Set<ConeRecord>([...blocks, ...directory]);
  return {
    root: next,
    presenceDirectory: directory.map((record) => record.key().toString()).sort(),
    presenceDirectoryBytes: bytesOf(directory),
    presenceBlocks: blocks.length,
    presenceBlockBytes: bytesOf(blocks),
    otherSelection: selection.filter((record) => !presence.has(record)).map((record) => record.key().toString()).sort(),
  };
}

function bytesOf(records: readonly ConeRecord[]): number {
  return records.reduce((sum, record) => sum + CODEC.encode(record).byteLength, 0);
}
