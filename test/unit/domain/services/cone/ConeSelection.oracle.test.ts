import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import type SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRecordKey, { type ConeDotSet } from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { decodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeHistoryGenerator, { interleave, type ConeHistory, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/** The fixed CI seed. A second pass runs when WARP_SELECTION_FUZZ_SEED names another seed; both are printed. */
const FIXED_SEED = 816;
const EXTRA_SEED = process.env['WARP_SELECTION_FUZZ_SEED'];
const INTERLEAVINGS = 3;
const codec = new ConeRecordCborCodec(new CborCodec());
const KINDS: readonly ConeDotSet[] = ['edge', 'node'];

const SHAPES: ReadonlyArray<{ readonly name: string; readonly runs: number; readonly shape: ConeHistoryShape }> = [
  { name: 'small dense', runs: 60, shape: { writers: 3, patches: 30, nodes: 4, maxOps: 3, syncChance: 0.5 } },
  { name: 'wide concurrent', runs: 30, shape: { writers: 5, patches: 60, nodes: 8, maxOps: 4, syncChance: 0.2 } },
  { name: 'across a block bound', runs: 20, shape: { writers: 3, patches: 40, nodes: 6, maxOps: 4, syncChance: 0.5, counterBase: 1_024 - 6 } },
  { name: 'across a chunk bound', runs: 20, shape: { writers: 3, patches: 40, nodes: 6, maxOps: 4, syncChance: 0.5, counterBase: 65_536 - 6 } },
  { name: 'across a segment bound', runs: 20, shape: { writers: 3, patches: 40, nodes: 6, maxOps: 4, syncChance: 0.5, counterBase: 2 ** 32 - 6 } },
];

type Plane = {
  readonly live: ReadonlySet<string>; readonly chunks: ReadonlySet<string>; readonly blocks: ReadonlySet<string>;
  readonly bytes: ReadonlyMap<string, string>; readonly indexes: ReadonlyMap<string, readonly string[]>;
};
type Totals = { histories: number; live: number; dead: number; chunks: number; blocks: number; emptyBlocks: number; indexes: number };

async function foldAll(store: InMemoryConeRecordStore, order: readonly PatchEntry[], chunk: number): Promise<ConeRoot> {
  let root = ConeRoot.empty();
  for (let start = 0; start < order.length; start += chunk) {
    const session = new ConeFoldSession({ store, root, flushRecords: 7 });
    for (const entry of order.slice(start, start + chunk)) {
      expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    }
    root = await session.commit();
  }
  return root;
}

type Reference = { live: Set<string>; owned: Set<string>; indexes: Map<string, string[]> };

/**
 * Reference: the live and owned dots of every element record, and the S2
 * edge index members (#1288: the first add-dot of each writer that added
 * the edge, under `out/<from>`, `in/<to>` and `label/<label>`), computed
 * here from the add-dots, independent of the selection plane.
 */
async function reference(history: ConeHistory, store: InMemoryConeRecordStore, root: ConeRoot): Promise<Reference> {
  const reader = new ConeReader(store);
  const nodes = await Promise.all(history.nodeIds.map(async (id) => ({ kind: 'node' as const, record: await reader.node(root, id) })));
  const edges = await Promise.all(history.edgeKeys.map(async (key) => ({ kind: 'edge' as const, key, record: await reader.edge(root, key) })));
  const records = [...nodes, ...edges];
  const tag = (kind: ConeDotSet, dots: ReadonlySet<string>): string[] => [...dots].map((dot) => `${kind}/${dot}`);
  const indexes = new Map<string, string[]>();
  for (const { key, record } of edges) {
    const { from, to, label } = decodeEdgeKey(key);
    for (const index of [`out/${from}`, `in/${to}`, `label/${label}`]) {
      indexes.set(index, [...(indexes.get(index) ?? []), ...tag('edge', firstPerWriter(record.addDots))]);
    }
  }
  return {
    live: new Set(records.flatMap(({ kind, record }) => tag(kind, record.liveDots()))),
    owned: new Set(records.flatMap(({ kind, record }) => tag(kind, record.addDots))),
    indexes: new Map([...indexes].filter(([, members]) => members.length > 0).map(([index, members]) => [index, members.sort()])),
  };
}

/** The add-dot with the lowest counter of each writer. */
function firstPerWriter(dots: ReadonlySet<string>): ReadonlySet<string> {
  const first = new Map<string, Dot>();
  for (const dot of [...dots].map((encoded) => Dot.decode(encoded))) {
    if ((first.get(dot.writerId)?.counter ?? Number.POSITIVE_INFINITY) > dot.counter) {
      first.set(dot.writerId, dot);
    }
  }
  return new Set([...first.values()].map((dot) => Dot.encode(dot)));
}

/** The members of every stored edge index block, by index. */
function edgeIndexMembers(selection: readonly ConeRecord[]): Map<string, string[]> {
  const indexes = new Map<string, string[]>();
  for (const record of selection) {
    if (record instanceof OrdinalBitmapBlock && !record.index.equals(LIVENESS_INDEX)) {
      const members = record.ordinals().map((ordinal) => `edge/${Dot.encode(ordinal.dot())}`);
      indexes.set(record.index.toString(), [...(indexes.get(record.index.toString()) ?? []), ...members]);
    }
  }
  return new Map([...indexes].map(([index, members]) => [index, members.sort()]));
}

/** The plane as a selection reads it: each directory page in order, then each block its mask marks live. */
async function readPlane(store: InMemoryConeRecordStore, root: ConeRoot, totals: Totals): Promise<Plane> {
  const live = new Set<string>();
  const chunks = new Set<string>();
  for (const kind of KINDS) {
    for (let pageIndex = 0; ; pageIndex += 1) {
      const key = ConeRecordKey.forSelectionDirectoryPage({ index: LIVENESS_INDEX, set: kind, pageIndex });
      const page = (await store.readRecords(root, [key])).get(key);
      if (!(page instanceof SelectionDirectoryPage)) {
        break;
      }
      for (const entry of page.entries) {
        chunks.add(entry.chunk.toString());
        for (const ordinal of await liveOrdinals(store, root, entry)) {
          live.add(`${kind}/${Dot.encode(ordinal.dot())}`);
        }
      }
    }
  }
  const selection = store.allRecords(root).filter((record) => record.key().family === 'selection');
  const liveness = selection.filter((record) => record instanceof OrdinalBitmapBlock && record.index.equals(LIVENESS_INDEX));
  const blocks = new Set(liveness.flatMap((record) => (record instanceof OrdinalBitmapBlock ? [`${record.chunk.toString()}/${String(record.block)}`] : [])));
  totals.emptyBlocks += liveness.filter((record) => record instanceof OrdinalBitmapBlock && record.cardinality === 0).length;
  const bytes = new Map(selection.map((record) => [record.key().toString(), Buffer.from(codec.encode(record)).toString('hex')]));
  return { live, chunks, blocks, bytes, indexes: edgeIndexMembers(selection) };
}

/** The members of every block of an entry's chunk, checking that the mask marks exactly the blocks with members. */
async function liveOrdinals(store: InMemoryConeRecordStore, root: ConeRoot, entry: SelectionDirectoryEntry): Promise<GraphOrdinal[]> {
  const ordinals: GraphOrdinal[] = [];
  for (let block = 0; block < entry.chunk.geometry.blocksPerChunk(); block += 1) {
    const stored = (await store.readRecords(root, [OrdinalBitmapBlock.empty(LIVENESS_INDEX, entry.chunk, block).key()]))
      .selectionBlock(LIVENESS_INDEX, entry.chunk, block);
    expect((stored?.cardinality ?? 0) > 0, `mask bit of block ${String(block)} of ${entry.chunk.toString()}`).toBe(entry.hasLiveBlock(block));
    const first = stored?.firstOffset() ?? 0;
    ordinals.push(...(stored?.offsets() ?? []).map((offset) => entry.chunk.ordinalAt(first + offset)));
  }
  return ordinals;
}

const ordinalOfDot = (tagged: string): GraphOrdinal => {
  const [kind = '', dot = ''] = tagged.split('/');
  const decoded = Dot.decode(dot);
  return new GraphOrdinal({ kind: kind === 'edge' ? 'edge' : 'node', writerId: decoded.writerId, counter: decoded.counter });
};
const chunkOfDot = (tagged: string): string => OrdinalChunk.of(ordinalOfDot(tagged), SelectionGeometry.chunks()).toString();
const blockOfDot = (tagged: string): string => {
  const chunk = OrdinalChunk.of(ordinalOfDot(tagged), SelectionGeometry.chunks());
  return `${chunk.toString()}/${String(Math.floor(chunk.offsetOf(ordinalOfDot(tagged)) / chunk.geometry.blockSpan))}`;
};

async function checkHistory(seed: number, shape: ConeHistoryShape, totals: Totals): Promise<void> {
  const history = new ConeHistoryGenerator(seed, shape).generate();
  const rng = createRng(seed ^ 0x816);
  const planes: Plane[] = [];
  for (let run = 0; run < INTERLEAVINGS; run += 1) {
    const store = new InMemoryConeRecordStore();
    const order = interleave(rng, history.chains);
    const root = await foldAll(store, order, rng.nextInt(1, order.length + 1));
    const expected = await reference(history, store, root);
    const plane = await readPlane(store, root, totals);
    expect([...plane.live].sort(), `live dots, seed ${seed}`).toEqual([...expected.live].sort());
    expect([...plane.chunks].sort(), `listed chunks, seed ${seed}`).toEqual([...new Set([...expected.owned].map(chunkOfDot))].sort());
    expect([...plane.blocks].sort(), `block records, seed ${seed}`).toEqual([...new Set([...expected.owned].map(blockOfDot))].sort());
    expect(new Map([...plane.indexes].sort()), `edge index members, seed ${seed}`).toEqual(new Map([...expected.indexes].sort()));
    totals.indexes += plane.indexes.size;
    totals.blocks += plane.blocks.size;
    totals.live += expected.live.size;
    totals.dead += expected.owned.size - expected.live.size;
    totals.chunks += plane.chunks.size;
    planes.push(plane);
  }
  for (const plane of planes.slice(1)) {
    expect(plane.bytes, `selection bytes across fold orders, seed ${seed}`).toEqual(planes[0]?.bytes);
  }
  totals.histories += 1;
}

const seeds = [FIXED_SEED, ...(EXTRA_SEED === undefined ? [] : [Number.parseInt(EXTRA_SEED, 10)])];

describe('selection oracle (#816 S1, S2): blocks equal liveDots(), edge indexes equal the edges, and every fold order writes the same bytes', () => {
  for (const seed of seeds) {
    for (const { name, runs, shape } of SHAPES) {
      it(`matches the element records and is fold-order independent: ${name}, seed ${String(seed)}`, async () => {
        const totals: Totals = { histories: 0, live: 0, dead: 0, chunks: 0, blocks: 0, emptyBlocks: 0, indexes: 0 };
        await fc.assert(
          fc.asyncProperty(fc.integer({ min: 1, max: 0x7fffffff }), async (historySeed) => { await checkHistory(historySeed, shape, totals); }),
          { seed, numRuns: runs },
        );
        console.log('SELECTION_ORACLE', JSON.stringify({ seed, name, shape, ...totals }));
        expect(totals.histories).toBe(runs);
        expect(totals.live).toBeGreaterThan(0);
        expect(totals.dead).toBeGreaterThan(0);
        expect(totals.indexes).toBeGreaterThan(0);
      }, 300_000);
    }
  }
});
