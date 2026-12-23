import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeDotPage from '../../../../../src/domain/services/cone/ConeDotPage.ts';
import ConeFootprint from '../../../../../src/domain/services/cone/ConeFootprint.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import EdgePostingBranch from '../../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingList from '../../../../../src/domain/retained/EdgePostingList.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryRoute from '../../../../../src/domain/retained/SelectionDirectoryRoute.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import type { ConeDotSet } from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import ConeTipSource from '../../../../../src/domain/services/cone/ConeTipSource.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import ConeHistoryGenerator, { type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import { assertConeEquivalent } from '../../../../helpers/coneEquivalence.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { chunkOf, directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';

/** Fixed fast-check seed: every run checks the same histories; a failure prints its history seed. */
const ORACLE_SEED = 1040;
const LANE = 'events';
const STRAND_ID = 'c'.repeat(64);
const SHAPE: ConeHistoryShape = { writers: 3, patches: 40, nodes: 5, maxOps: 3, syncChance: 0.4 };

/** The strand's tips: the base writers' tips plus the overlay chain's head. */
class FixedTips extends ConeTipSource {
  readonly #tips: ReadonlyMap<string, string>;

  constructor(tips: ReadonlyMap<string, string>) {
    super();
    this.#tips = tips;
  }

  override tips(): Promise<ReadonlyMap<string, string>> {
    return Promise.resolve(this.#tips);
  }
}

function requireBasis(value: ConeBasis | object): ConeBasis {
  if (!(value instanceof ConeBasis)) { throw new Error('expected a cone basis'); }
  return value;
}

function tipsOf(chains: ReadonlyMap<string, readonly PatchEntry[]>): Map<string, string> {
  return new Map([...chains].flatMap(([writer, chain]) => {
    const tip = chain[chain.length - 1];
    return tip === undefined ? [] : [[writer, tip.sha] as const];
  }));
}

/** The chunks a liveness directory lists, in order. */
async function listedChunks(store: InMemoryConeRecordStore, root: ConeRoot, set: ConeDotSet): Promise<string[]> {
  const read = await ConeSelectionDirectory.read(async (keys) => await store.readRecords(root, keys), { index: LIVENESS_INDEX, set });
  return read.entries.map((entry) => entry.chunk.toString());
}

type DirectoryRecord = SelectionDirectoryBranch | SelectionDirectoryBucket;

function isDirectoryRecord(record: ConeRecord): record is DirectoryRecord {
  return record instanceof SelectionDirectoryBranch || record instanceof SelectionDirectoryBucket;
}

function livenessRecords(store: InMemoryConeRecordStore, root: ConeRoot, set: ConeDotSet): DirectoryRecord[] {
  const [address] = directoryRoots({ index: LIVENESS_INDEX, set });
  return store.allRecords(root).filter(isDirectoryRecord).filter(({ address: node }) => node.directory === address.directory);
}

/** An overlay can only add its own chunks or touch paths to its own selection blocks. */
async function overlaySelectionKeys(store: InMemoryConeRecordStore, roots: Roots, footprints: readonly ConeFootprint[]): Promise<string[]> {
  const blocks = footprints.flatMap((footprint) => footprint.dotPages()
    .map((page) => OrdinalBitmapBlock.emptyOfDotPage(LIVENESS_INDEX, ConeDotPage.empty(page.set, page.writerId, page.pageIndex), SelectionGeometry.chunks())));
  const own = new Set(blocks.map((block) => block.chunk.toString()));
  const keys = blocks.map((block) => block.key().toString());
  for (const set of ['node', 'edge'] as const) {
    const before = new Set(await listedChunks(store, roots.base, set));
    const after = await listedChunks(store, roots.strand, set);
    expect(after.filter((chunk) => !before.has(chunk)).every((chunk) => own.has(chunk)), `added ${set} chunks are the overlay's`).toBe(true);
    const chunks = blocks.filter((block) => block.chunk.segment.kind === set).map((block) => block.chunk);
    const nodes = livenessRecords(store, roots.strand, set).filter(({ address }) =>
      chunks.some((chunk) => SelectionDirectoryRoute.of(chunk, address.order).startsWith(address.path)));
    keys.push(...nodes.map((node) => node.key().toString()));
  }
  return keys;
}

type Roots = { readonly base: ConeRoot; readonly strand: ConeRoot };

/** An adjacency or label block or directory page (#816 S2): an overlay edge add joins blocks of base nodes and labels. */
function isEdgeIndexRecord(record: ConeRecord): boolean {
  if (record instanceof OrdinalBitmapBlock) {
    return !record.index.equals(LIVENESS_INDEX);
  }
  return isDirectoryRecord(record) && record.address.directory
    !== directoryRoots({ index: LIVENESS_INDEX, set: record.address.set })[0].directory;
}

/** A record of a posting list (#1437) that holds an edge of the overlay: an overlay edge joins the lists of base nodes. */
function isOverlayPostingRecord(record: ConeRecord, footprints: readonly ConeFootprint[]): boolean {
  if (!(record instanceof EdgePostingBranch || record instanceof EdgePostingBucket)) {
    return false;
  }
  const lists = footprints.flatMap((footprint) => [...footprint.edges]).flatMap((edgeKey) => EdgePostingList.holding(edgeKey));
  return lists.some((list) => list.equals(record.address.list));
}

/** Every record of the overlay root that the overlay may not change is the base's own record. */
async function assertSharedWithBase(store: InMemoryConeRecordStore, roots: Roots, footprints: readonly ConeFootprint[], label: string): Promise<void> {
  const overlayKeys = new Set([
    ...footprints.flatMap((footprint) => footprint.recordKeys()).map((key) => key.toString()),
    ...await overlaySelectionKeys(store, roots, footprints),
  ]);
  const baseRecords = new Map(store.allRecords(roots.base).map((record) => [record.key().toString(), record]));
  for (const record of store.allRecords(roots.strand)) {
    const key = record.key().toString();
    // Splitting can introduce nodes at fresh prefixes. Existing nodes off the changed routes stay shared.
    const freshDirectoryPrefix = isDirectoryRecord(record) && !baseRecords.has(key);
    const overlayIndex = isEdgeIndexRecord(record) || isOverlayPostingRecord(record, footprints);
    if (!overlayKeys.has(key) && !freshDirectoryPrefix && !overlayIndex && record.key().family !== 'admission') {
      expect(record, `record ${key} shared with the base, ${label}`).toBe(baseRecords.get(key));
    }
  }
}

/**
 * Folds the base writers into a pinned base, then the last writer's chain as
 * the strand overlay on top, and compares the overlay with a full reduction
 * of base and overlay patches. Records the overlay never touched must stay
 * shared with the base root.
 */
async function checkOverlay(seed: number): Promise<number> {
  const history = new ConeHistoryGenerator(seed, SHAPE).generate();
  const writers = [...history.chains.keys()];
  const overlayWriter = writers[writers.length - 1] ?? 'w0';
  const baseChains = new Map([...history.chains].filter(([writer]) => writer !== overlayWriter));
  const feed = new MemoryConeFeed(LANE);
  for (const [writer, chain] of history.chains) { feed.chains.set(writer, [...chain]); }
  const store = new InMemoryConeRecordStore();
  const ports = { store, feed };
  const base = ConeLaneBasis.ofStrandBase({ ...ports, lane: LANE, strandId: STRAND_ID, baseFrontier: tipsOf(baseChains) });
  const strand = ConeLaneBasis.ofStrand({ ...ports, strandId: STRAND_ID, tips: new FixedTips(tipsOf(history.chains)), base });
  const strandBasis = requireBasis(await strand.advance());
  const baseBasis = requireBasis(await base.advance());
  const all = [...history.chains.values()].flat();
  const full = reducePatches(all.map((entry) => ({ patch: entry.patch, sha: entry.sha })));
  const entities = await assertConeEquivalent(history, full, { store, root: strandBasis.root });
  const footprints = (history.chains.get(overlayWriter) ?? []).map((entry) => ConeFootprint.of(entry.patch));
  await assertSharedWithBase(store, { base: baseBasis.root, strand: strandBasis.root }, footprints, `seed ${seed}`);
  expect((await store.readBasis(ConeBasisHead.forStrandBase(LANE, STRAND_ID)))?.basis.equals(baseBasis)).toBe(true);
  return entities;
}

describe('strand overlay equivalence oracle (#1039)', () => {
  it('folds a strand overlay over its pinned base exactly as a full reduction of base and strand patches', async () => {
    let histories = 0;
    let entities = 0;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 0x7fffffff }), async (seed) => {
        entities += await checkOverlay(seed);
        histories += 1;
      }),
      { seed: ORACLE_SEED, numRuns: 60 },
    );
    console.log('CONE_STRAND_ORACLE', JSON.stringify({ histories, entities, shape: SHAPE }));
    expect(histories).toBe(60);
  }, 300_000);

  it('shares existing directory nodes off the overlay routes with the base (#1347)', async () => {
    const feed = new MemoryConeFeed(LANE);
    const baseWriters = Array.from({ length: 300 }, (_unused, index) => `w${String(index).padStart(3, '0')}`);
    for (const writer of baseWriters) {
      feed.append(writer, [new NodeAdd(`n-${writer}`, new Dot(writer, 1))]);
    }
    const baseChains = new Map(feed.chains);
    const overlay = feed.append('w999', [new NodeAdd('n-overlay', new Dot('w999', 1))]);
    const store = new InMemoryConeRecordStore();
    const base = ConeLaneBasis.ofStrandBase({ store, feed, lane: LANE, strandId: STRAND_ID, baseFrontier: tipsOf(baseChains) });
    const strand = ConeLaneBasis.ofStrand({ store, feed, strandId: STRAND_ID, tips: new FixedTips(tipsOf(feed.chains)), base });
    const strandBasis = requireBasis(await strand.advance());
    const baseBasis = requireBasis(await base.advance());
    expect(await listedChunks(store, strandBasis.root, 'node')).toHaveLength(baseWriters.length + 1);
    await assertSharedWithBase(store, { base: baseBasis.root, strand: strandBasis.root }, [ConeFootprint.of(overlay.patch)], 'many writers');
    const baseNodes = new Map(livenessRecords(store, baseBasis.root, 'node').map((node) => [node.key().toString(), node]));
    const newcomer = chunkOf('w999');
    const shared = livenessRecords(store, strandBasis.root, 'node').filter(({ address }) =>
      !SelectionDirectoryRoute.of(newcomer, address.order).startsWith(address.path)
      && baseNodes.has(address.key().toString()));
    expect(shared.length).toBeGreaterThan(2);
    for (const node of shared) {
      expect(node).toBe(baseNodes.get(node.key().toString()));
    }
  });
});
