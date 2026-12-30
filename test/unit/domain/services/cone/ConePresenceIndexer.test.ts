import { describe, expect, it, vi } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRecordKey, { type ConeDotSet } from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import { edgeAdd, foldSelection, indexMembers, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { chunkOf, entryOfChunk, oneBucketDirectory } from '../../../../helpers/selectionDirectoryFixtures.ts';

const TITLE = SelectionIndex.property('title');
const CONTENT = SelectionIndex.content();
const CONTENT_KEY = SelectionIndex.property('_content');
const BLOCK = 1_024;

const nodeProp = (id: string, key: string, value: string | number | null): NodePropSet => new NodePropSet(id, key, value);
const edgeProp = (to: string, value: string | null, key = 'title'): EdgePropSet => new EdgePropSet({ from: 'a', to, label: 'l', key, value });

async function folded(entries: readonly PatchEntry[]): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  return { store, root: await foldSelection(store, entries) };
}

/** The block of `index` that holds `dot`, or null when it has no record. */
async function blockOf(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex, dot: Dot, set: ConeDotSet = 'node'): Promise<OrdinalBitmapBlock | null> {
  const empty = OrdinalBitmapBlock.emptyOfOrdinal(index, GraphOrdinal.fromDot(set, dot), SelectionGeometry.chunks());
  return (await store.readRecords(root, [empty.key()])).selectionBlock(index, empty.chunk, empty.block);
}

async function directoryOf(store: InMemoryConeRecordStore, root: ConeRoot, set: ConeDotSet): Promise<string[]> {
  const read = await ConeSelectionDirectory.read((keys) => store.readRecords(root, keys), { index: TITLE, set });
  return read.entries.map((entry) => `${entry.chunk.toString()}:${entry.blocks().join(',')}`);
}

/** The records that a fold of one patch stages. */
async function staged(store: InMemoryConeRecordStore, root: ConeRoot, patch: PatchEntry): Promise<string[]> {
  const before = new Map(store.allRecords(root).map((record) => [record.key().toString(), record]));
  const next = await foldSelection(store, [patch], root);
  return store.allRecords(next).filter((record) => before.get(record.key().toString()) !== record).map((record) => record.key().toString()).sort();
}

describe('presence members (#816 S3, #1293)', () => {
  it.each([
    ['a handle', 'handle', ['w1:1'], ['w1:1']],
    ['null', null, ['w1:1'], []],
    ['an empty string', '', ['w1:1'], []],
    ['a string with a NUL', 'a\0b', ['w1:1'], []],
    ['a number', 7, ['w1:1'], []],
  ])('_content holding %s shows the property, and byte content only for a handle', async (_name, value, property, content) => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', '_content', value)])]);
    expect(indexMembers(store, root, CONTENT_KEY)).toEqual(property.map((dot) => `node/${dot}`));
    expect(indexMembers(store, root, CONTENT)).toEqual(content.map((dot) => `node/${dot}`));
    // The retained register gives both indexes their block, with or without members.
    expect(await blockOf(store, root, CONTENT, new Dot('w1', 1))).not.toBeNull();
  });

  it('size and MIME registers alone show no byte content and allocate no content block', async () => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', '_content.size', 3), nodeProp('a', '_content.mime', 'text/plain')])]);
    expect(indexMembers(store, root, SelectionIndex.property('_content.size'))).toEqual(['node/w1:1']);
    expect(await blockOf(store, root, CONTENT, new Dot('w1', 1))).toBeNull();
  });

  it('a cleared register shows neither index and keeps both empty blocks', async () => {
    const { store, root } = await folded([
      selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', '_content', 'handle')]),
      selectionEntry('w1', [new PropertyClear('a', '_content')]),
    ]);
    for (const index of [CONTENT_KEY, CONTENT]) {
      expect((await blockOf(store, root, index, new Dot('w1', 1)))?.cardinality).toBe(0);
    }
    expect(await directoryOf(store, root, 'node')).toEqual(['node/w1/0/0:0']);
  });

  it('a node is a member on every add-dot, also a removed one, and a node removal makes its registers stale', async () => {
    const { store, root } = await folded([
      selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')]),
      selectionEntry('w1', [nodeAdd('a', 'w1', BLOCK + 1)]),
    ]);
    expect(indexMembers(store, root, TITLE)).toEqual(['node/w1:1', `node/w1:${String(BLOCK + 1)}`]);
    const removed = await foldSelection(store, [selectionEntry('w1', [new NodeRemove('a', ['w1:1', `w1:${String(BLOCK + 1)}`])])], root);
    expect(indexMembers(store, removed, TITLE)).toEqual([]);
    // A new write shows the key again on all the add-dots, while the node stays dead: the read intersects with liveness.
    const rewritten = await foldSelection(store, [selectionEntry('w1', [nodeProp('a', 'title', 'y')])], removed);
    expect(indexMembers(store, rewritten, TITLE)).toEqual(['node/w1:1', `node/w1:${String(BLOCK + 1)}`]);
  });

  it('an edge is a member on its least add-dot of each writer while it is alive, and a removal takes the bit out', async () => {
    const { store, root } = await folded([
      selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w1', 1)), edgeAdd('a', 'b', 'l', new Dot('w1', 2)), edgeProp('b', 'x')]),
      selectionEntry('w2', [edgeAdd('a', 'b', 'l', new Dot('w2', 5)), edgeProp('b', 'y')]),
    ]);
    expect(indexMembers(store, root, TITLE)).toEqual(['edge/w1:1', 'edge/w2:5']);
    // The representative w1:1 dies, but the edge lives through w1:2.
    const half = await foldSelection(store, [selectionEntry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'l', observedDots: ['w1:1', 'w2:5'] }), edgeProp('b', 'z')])], root);
    expect(indexMembers(store, half, TITLE)).toEqual(['edge/w1:1', 'edge/w2:5']);
    const dead = await foldSelection(store, [selectionEntry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'l', observedDots: ['w1:2'] })])], half);
    expect(indexMembers(store, dead, TITLE)).toEqual([]);
  });

  it('an edge has a block at every add-dot, and a member only on its representative', async () => {
    const { store, root } = await folded([
      selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w1', 1)), edgeProp('b', 'x')]),
      selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w1', BLOCK + 1)), edgeProp('b', 'y')]),
    ]);
    expect((await blockOf(store, root, TITLE, new Dot('w1', 1), 'edge'))?.cardinality).toBe(1);
    expect((await blockOf(store, root, TITLE, new Dot('w1', BLOCK + 1), 'edge'))?.cardinality).toBe(0);
    expect(await directoryOf(store, root, 'edge')).toEqual(['edge/w1/0/0:0,1']);
  });

  it('a re-add that changes no representative still makes an older edge register stale', async () => {
    const { store, root } = await folded([selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w1', 1)), edgeProp('b', 'x')])]);
    const readded = await foldSelection(store, [
      selectionEntry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'l', observedDots: ['w1:1'] })]),
      selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w1', 2))]),
    ], root);
    expect(indexMembers(store, readded, SelectionIndex.label('l'))).toEqual(['edge/w1:1']);
    expect(indexMembers(store, readded, TITLE)).toEqual([]);
  });
});

describe('presence writes (#1293)', () => {
  it('stages no presence record when neither the members nor the allocation change', async () => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')])]);
    expect(await staged(store, root, selectionEntry('w1', [nodeProp('a', 'title', 'y')]))).toEqual([ConeRecordKey.forNode('a').toString()]);
  });

  it('a second key at a marked position writes its block and no directory record', async () => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')])]);
    const block = OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.property('score'), GraphOrdinal.fromDot('node', new Dot('w1', 1)), SelectionGeometry.chunks());
    expect(await staged(store, root, selectionEntry('w1', [nodeProp('a', 'score', 1)])))
      .toEqual([ConeRecordKey.forNode('a').toString(), block.key().toString()].sort());
  });

  it('keeps the bit of a shared legacy dot (#1022) while one owner shows the key, and clears it with the last', async () => {
    const shared = new Dot('w1', 9);
    const { store, root } = await folded([
      selectionEntry('w1', [edgeAdd('a', 'b', 'l', shared), edgeAdd('a', 'c', 'l', shared), edgeProp('b', 'x', '_content'), edgeProp('c', 'y', '_content')]),
    ]);
    const one = await foldSelection(store, [selectionEntry('w1', [edgeProp('b', null, '_content')])], root);
    expect(indexMembers(store, one, CONTENT)).toEqual(['edge/w1:9']);
    const none = await foldSelection(store, [selectionEntry('w1', [edgeProp('c', null, '_content')])], one);
    expect(indexMembers(store, none, CONTENT)).toEqual([]);
    const both = await foldSelection(store, [selectionEntry('w1', [edgeProp('b', null, '_content'), edgeProp('c', null, '_content')])], root);
    expect(indexMembers(store, both, CONTENT)).toEqual([]);
  });

  it('keeps the bit of a shared legacy node dot (#1022) while the other node shows the key', async () => {
    const { store, root } = await folded([
      selectionEntry('w1', [nodeAdd('a', 'w1', 9), nodeAdd('b', 'w1', 9), nodeProp('a', 'title', 'x'), nodeProp('b', 'title', 'y')]),
    ]);
    const one = await foldSelection(store, [selectionEntry('w1', [new PropertyClear('a', 'title')])], root);
    expect(indexMembers(store, one, TITLE)).toEqual(['node/w1:9']);
    const none = await foldSelection(store, [selectionEntry('w1', [new PropertyClear('b', 'title')])], one);
    expect(indexMembers(store, none, TITLE)).toEqual([]);
  });
});

describe('presence folds fail closed (#1293, #1317)', () => {
  const ADD = new Dot('w1', 1);
  const TITLE_BLOCK = OrdinalBitmapBlock.emptyOfOrdinal(TITLE, GraphOrdinal.fromDot('node', ADD), SelectionGeometry.chunks());

  const SHOWN = [selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')])];

  /** The fold of `entries`, by default a node that shows `title`, in a store that lost the records at `lost`. */
  async function damaged(
    lost: (store: InMemoryConeRecordStore, root: ConeRoot) => Promise<readonly ConeRecordKey[]>, entries: readonly PatchEntry[] = SHOWN,
  ): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
    const { store, root } = await folded(entries);
    const gone = new Set((await lost(store, root)).map(String));
    const copy = new InMemoryConeRecordStore();
    const kept = store.allRecords(root).filter((record) => !gone.has(record.key().toString()));
    expect(kept).toHaveLength(store.allRecords(root).length - gone.size);
    return { store: copy, root: await copy.writeRecords(ConeRoot.empty(), kept) };
  }

  const directoryKeys = async (store: InMemoryConeRecordStore, root: ConeRoot): Promise<readonly ConeRecordKey[]> =>
    (await ConeSelectionDirectory.read((keys) => store.readRecords(root, keys), { index: TITLE, set: 'node' })).keys;

  const UNMARKED = 'Presence directory does not mark a position that a stored block or an element record proves';
  const LOST = {
    code: 'E_CONE_RECORD_CORRUPT',
    message: 'Selection directory is lost: an element record of the patch proves that it exists',
  };
  const PROVEN = {
    code: 'E_CONE_RECORD_CORRUPT',
    message: 'Presence fold needs a block that the element record proves, and the block has no record',
    context: { index: 'property/title', chunk: 'node/w1/0/0', block: 0 },
  };

  it('refuses a lost block that the prior record proves', async () => {
    const { store, root } = await damaged(async () => [TITLE_BLOCK.key()]);
    await expect(foldSelection(store, [selectionEntry('w1', [new PropertyClear('a', 'title')])], root)).rejects.toMatchObject(PROVEN);
  });

  it('refuses a lost block when the whole shared directory is lost with it', async () => {
    const { store, root } = await damaged(async (from, at) => [TITLE_BLOCK.key(), ...await directoryKeys(from, at)]);
    await expect(foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', 2)])], root)).rejects.toMatchObject(PROVEN);
  });

  it('refuses a stored block whose position the shared directory does not mark', async () => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')])]);
    const unmarked = await store.writeRecords(root, oneBucketDirectory({ index: TITLE, set: 'node' }, [entryOfChunk(chunkOf('w1'), 0n)]));
    const clearing = [new PropertyClear('a', 'title'), nodeProp('a', 'score', 1)];
    // The new node has no prior record, so only the stored `title` block proves the mark.
    const joining = [nodeAdd('b', 'w1', 2), nodeProp('b', 'title', 'y'), nodeProp('b', 'score', 1)];
    for (const ops of [clearing, joining]) {
      await expect(foldSelection(store, [selectionEntry('w1', ops)], unmarked)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: UNMARKED });
    }
  });

  it('refuses the first block of another key when the whole shared directory is lost, and publishes no new directory', async () => {
    // Read as absent, the directory would come back with this one position, and `title` would silently omit the owners at every other one.
    const { store, root } = await damaged(directoryKeys);
    await expect(foldSelection(store, [selectionEntry('w1', [nodeProp('a', 'score', 1)])], root)).rejects.toMatchObject(LOST);
  });

  /** `a` and `b` show `title` in block 0, and `bare` has no register there. */
  const pair = [
    selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')]),
    selectionEntry('w1', [nodeAdd('b', 'w1', 2), nodeProp('b', 'title', 'x')]),
    selectionEntry('w1', [nodeAdd('bare', 'w1', 3)]),
  ];

  it.each([
    ['is added again in another block', [nodeAdd('a', 'w1', 9_000)]],
    ['is added again by another writer', [nodeAdd('a', 'w2', 1)]],
    ['gets another value while another node gets its first register', [nodeProp('b', 'title', 'y'), nodeProp('bare', 'score', 1)]],
    ['gets another value while a new node shows the key in another chunk', [nodeProp('b', 'title', 'y'), nodeAdd('new', 'w2', 1), nodeProp('new', 'title', 'z')]],
  ])('refuses a lost shared directory when a node that holds a register %s', async (_what, ops) => {
    const { store, root } = await damaged(directoryKeys, pair);
    await expect(foldSelection(store, [selectionEntry('w1', ops)], root)).rejects.toMatchObject(LOST);
  });

  it('refuses a lost edge directory, and takes the node directory of the same patch as new', async () => {
    const entries = [selectionEntry('w1', [edgeAdd('a', 'b', 'l', ADD), edgeProp('b', 'x')])];
    const { store, root } = await folded(entries);
    const first = await foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', 2), nodeProp('a', 'title', 'x'), edgeProp('b', 'y')])], root);
    expect(await directoryOf(store, first, 'node')).toEqual(['node/w1/0/0:0']);
    const lost = await damaged(async (from, at) => (await ConeSelectionDirectory.read((keys) => from.readRecords(at, keys), { index: TITLE, set: 'edge' })).keys, entries);
    await expect(foldSelection(lost.store, [selectionEntry('w1', [edgeAdd('a', 'b', 'l', new Dot('w2', 1))])], lost.root)).rejects.toMatchObject(LOST);
  });

  it('refuses a lost block that another node of the patch proves', async () => {
    const { store, root } = await damaged(async () => [TITLE_BLOCK.key()], pair);
    await expect(foldSelection(store, [selectionEntry('w1', [nodeProp('b', 'title', 'y'), nodeProp('bare', 'title', 'z')])], root)).rejects.toMatchObject(PROVEN);
  });

  it('refuses a lost block that one of several nodes at its position proves', async () => {
    const entry = selectionEntry('w1', [
      nodeAdd('l', 'w1', 1), nodeProp('l', 'other', 1), nodeAdd('m', 'w1', 2), nodeProp('m', 'title', 'x'), nodeAdd('n', 'w1', 3), nodeProp('n', 'other', 1), nodeAdd('bare', 'w1', 4),
    ]);
    const { store, root } = await damaged(async () => [TITLE_BLOCK.key()], [entry]);
    const patch = selectionEntry('w1', [nodeProp('l', 'other', 2), nodeProp('m', 'title', 'y'), nodeProp('n', 'other', 2), nodeProp('bare', 'title', 'z')]);
    await expect(foldSelection(store, [patch], root)).rejects.toMatchObject(PROVEN);
  });

  it('refuses a lost mark that another node of the patch proves', async () => {
    const { store, root } = await folded(pair);
    const unmarked = await store.writeRecords(root, oneBucketDirectory({ index: TITLE, set: 'node' }, [entryOfChunk(chunkOf('w1'), 0n)]));
    await expect(foldSelection(store, [selectionEntry('w1', [nodeProp('b', 'title', 'y'), nodeProp('bare', 'score', 1)])], unmarked))
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: UNMARKED });
  });

  it('refuses a chunk that the shared directory no longer lists and an element record proves', async () => {
    const { store, root } = await folded(pair);
    const unlisted = await store.writeRecords(root, oneBucketDirectory({ index: TITLE, set: 'node' }, [entryOfChunk(chunkOf('w2'), 1n)]));
    await expect(foldSelection(store, [selectionEntry('w1', [nodeProp('a', 'score', 1)])], unlisted)).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Presence directory does not list a chunk that an element record proves', context: { chunk: 'node/w1/0/0', block: 0 },
    });
  });

  it('takes a lost directory for a new one when no element of the patch held a register (stated limit)', async () => {
    const { store, root } = await damaged(directoryKeys, [...pair, selectionEntry('w2', [nodeAdd('far', 'w2', 1), nodeProp('far', 'title', 'x')])]);
    const next = await foldSelection(store, [selectionEntry('w1', [nodeProp('bare', 'score', 1)])], root);
    expect(await directoryOf(store, next, 'node')).toEqual(['node/w1/0/0:0']);
  });

  it('proves with the records that the patch names, and reads no record of another element', async () => {
    const { store, root } = await folded(pair);
    const reads = vi.spyOn(store, 'readRecords');
    await foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', 9_000)])], root);
    const read = new Set(reads.mock.calls.flatMap(([, keys]) => keys.map(String)));
    expect(['a', 'b', 'bare'].filter((id) => read.has(ConeRecordKey.forNode(id).toString()))).toEqual(['a']);
  });

  it.each(['A', 'z'])('refuses the first block of another key at an unmarked position, also when the new node %s marks it in the same patch', async (added) => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x')])]);
    const unmarked = await store.writeRecords(root, oneBucketDirectory({ index: TITLE, set: 'node' }, [entryOfChunk(chunkOf('w1'), 0n)]));
    const patches = [
      [nodeProp('a', 'score', 1)],
      [nodeAdd(added, 'w1', 2), nodeProp(added, 'other', 1), nodeProp('a', 'score', 1)],
      [nodeProp('a', 'score', 1), nodeAdd(added, 'w1', 2), nodeProp(added, 'other', 1)],
    ];
    for (const ops of patches) {
      await expect(foldSelection(store, [selectionEntry('w1', ops)], unmarked)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: UNMARKED });
    }
  });

  it('takes a position as new when the element held a register but had no add-dot there, or an add-dot but no register', async () => {
    const { store, root } = await folded([selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeProp('a', 'title', 'x'), nodeAdd('bare', 'w1', 2 * BLOCK + 1)])]);
    const next = await foldSelection(store, [selectionEntry('w1', [nodeAdd('a', 'w1', BLOCK + 1), nodeProp('a', 'score', 1), nodeProp('bare', 'score', 1)])], root);
    expect(await directoryOf(store, next, 'node')).toEqual(['node/w1/0/0:0,1,2']);
  });

  it('refuses to clear a member whose dot page is lost', async () => {
    const { store, root } = await damaged(async () => [ConeRecordKey.forDotPage('node', 'w1', 0)]);
    await expect(foldSelection(store, [selectionEntry('w1', [new PropertyClear('a', 'title')])], root)).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Presence fold clears a member that its dot page does not claim for the node', context: { nodeId: 'a', dot: 'w1:1' },
    });
  });

  it('refuses to clear a shared dot whose other owner has no record', async () => {
    const shared = new Dot('w1', 9);
    const { store, root } = await folded([selectionEntry('w1', [edgeAdd('a', 'b', 'l', shared), edgeAdd('a', 'c', 'l', shared), edgeProp('b', 'x', '_content')])]);
    const lost = ConeRecordKey.forEdge(encodeEdgeKey('a', 'c', 'l')).toString();
    const copy = new InMemoryConeRecordStore();
    const at = await copy.writeRecords(ConeRoot.empty(), store.allRecords(root).filter((record) => record.key().toString() !== lost));
    const session = new ConeFoldSession({ store: copy, root: at });
    await expect(ConeFold.fold(session, selectionEntry('w1', [edgeProp('b', null, '_content')]))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Presence fold clears a member whose other holder has no edge record',
      context: { edgeKey: encodeEdgeKey('a', 'b', 'l'), dot: 'w1:9', owner: encodeEdgeKey('a', 'c', 'l') },
    });
    expect(await ConeFold.fold(new ConeFoldSession({ store, root }), selectionEntry('w1', [edgeProp('b', null, '_content')]))).toBeInstanceOf(ConeFolded);
  });
});
