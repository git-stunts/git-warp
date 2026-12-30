// Fixed-memory witness for the selection plane (#816 S1 liveness, S2 edge indexes, S3 presence, S4 selection reads).
//
// Folds a generated multi-writer history whose dots cross several 65,536-ordinal
// chunks into a real Git record trie, and reports the largest batch of staged
// records the fold session flushed and the peak resident set size. Then it opens the
// store again and pages through four selections to their end, as `nodesWith` and
// `edgesWith` do: one that few elements match and one that most match, for each.
// Run it through scripts/RunSelectionMemoryWitness.sh, which caps the container's memory.
//   node --max-old-space-size=128 test/performance/selection-memory-witness.ts <dots per writer, a multiple of 250> <writers>
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import Plumbing from '@git-stunts/plumbing';
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import EdgeSelection from '../../src/domain/api/EdgeSelection.ts';
import NodeSelection from '../../src/domain/api/NodeSelection.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import ConeSelectionDirectory from '../../src/domain/services/cone/ConeSelectionDirectory.ts';
import SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession, { CONE_SESSION_FLUSH_RECORDS } from '../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import EdgeSelectionPlan from '../../src/domain/services/read/EdgeSelectionPlan.ts';
import NodeSelectionPlan from '../../src/domain/services/read/NodeSelectionPlan.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../src/domain/types/ops/EdgePropSet.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import Patch from '../../src/domain/types/Patch.ts';
import GitConeRecordStoreAdapter from '../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import HostRandomAdapter from '../../src/infrastructure/adapters/HostRandomAdapter.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import SelectionReadMeasure, { type SelectionReadResult } from './selection-memory/SelectionReadMeasure.ts';

const ADDS_PER_PATCH = 200;
/** Edges per patch, each from one added node to the next, under four labels. */
const EDGES_PER_PATCH = 50;
const DOTS_PER_PATCH = ADDS_PER_PATCH + EDGES_PER_PATCH;
const LABELS = 4;
const REMOVE_EVERY = 5;
const REMOVES = 50;
/** `common` is on every added node and edge of a patch, except each tenth. */
const WITHOUT_COMMON = 10;
/** `rare` is on the last node and the last edge of one patch in ten: the second, which removes no node. */
const RARE_EVERY = 10;
const RARE_AT = 1;

/** The Git record store, observed: the size of every batch the fold session flushes. */
class ObservedStore extends GitConeRecordStoreAdapter {
  peakBatch = 0;
  flushes = 0;

  override async writeRecords(root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    this.peakBatch = Math.max(this.peakBatch, records.length);
    this.flushes += 1;
    return await super.writeRecords(root, records);
  }
}

type Peaks = { rss: number; heapUsed: number; arrayBuffers: number };
type PlaneCount = { members: number; chunks: number; blocks: number };

function sample(peaks: Peaks): void {
  const usage = process.memoryUsage();
  peaks.rss = Math.max(peaks.rss, usage.rss);
  peaks.heapUsed = Math.max(peaks.heapUsed, usage.heapUsed);
  peaks.arrayBuffers = Math.max(peaks.arrayBuffers, usage.arrayBuffers);
}

const hasCommon = (offset: number): boolean => offset % WITHOUT_COMMON !== 0;
const hasRare = (index: number): boolean => index % RARE_EVERY === RARE_AT;

/** The property writes of one patch, on its nodes from `first` and on the edges between them. */
function propertiesOf(writer: string, index: number, first: number): PatchOp[] {
  const node = (offset: number, key: string): PatchOp => new NodePropSet(`${writer}-${first + offset}`, key, 'x');
  const edge = (offset: number, key: string): PatchOp => new EdgePropSet({
    from: `${writer}-${first + offset}`, to: `${writer}-${first + offset + 1}`, label: labelOf(offset), key, value: 'x',
  });
  return [
    ...Array.from({ length: ADDS_PER_PATCH }, (_unused, offset) => offset).filter(hasCommon).map((offset) => node(offset, 'common')),
    ...Array.from({ length: EDGES_PER_PATCH }, (_unused, offset) => offset).filter(hasCommon).map((offset) => edge(offset, 'common')),
    ...(hasRare(index) ? [node(ADDS_PER_PATCH - 1, 'rare'), edge(EDGES_PER_PATCH - 1, 'rare')] : []),
  ];
}

const labelOf = (offset: number): string => `l${String(offset % LABELS)}`;

/**
 * One patch of `writer`: the next node adds, an edge from each of the first
 * added nodes to the next one, their properties, and every fifth patch removes the first
 * adds it made, so none of its edges is present.
 */
function patchOf(writer: string, index: number): PatchEntry {
  const first = index * DOTS_PER_PATCH + 1;
  const ops: PatchOp[] = Array.from({ length: ADDS_PER_PATCH }, (_unused, offset) => new NodeAdd(`${writer}-${first + offset}`, new Dot(writer, first + offset)));
  ops.push(...Array.from({ length: EDGES_PER_PATCH }, (_unused, offset) => new EdgeAdd({
    from: `${writer}-${first + offset}`, to: `${writer}-${first + offset + 1}`,
    label: labelOf(offset), dot: new Dot(writer, first + ADDS_PER_PATCH + offset),
  })), ...propertiesOf(writer, index, first));
  if (index % REMOVE_EVERY === 0) {
    ops.push(...Array.from({ length: REMOVES }, (_unused, offset) => new NodeRemove(`${writer}-${first + offset}`, [`${writer}:${first + offset}`])));
  }
  const patch = new Patch({ writer, lamport: index + 1, context: {}, ops });
  return new PatchEntry({ patch, sha: `${writer.slice(1).padStart(8, '0')}${(index + 1).toString(16).padStart(32, '0')}` });
}

/** The members the plane lists for `index` over `set`: the members of every block its directory marks. */
async function membersInPlane(store: GitConeRecordStoreAdapter, root: ConeRoot, index: SelectionIndex, set: 'node' | 'edge'): Promise<PlaneCount> {
  const counts = { members: 0, chunks: 0, blocks: 0 };
  const directory = await ConeSelectionDirectory.read(async (keys) => await store.readRecords(root, keys), { index, set });
  for (const entry of directory.entries) {
    counts.chunks += 1;
    for (const block of entry.blocks()) {
      // A marked block that is absent adds no member, so the member check below fails.
      const blocks = (await store.readRecords(root, [OrdinalBitmapBlock.empty(index, entry.chunk, block).key()])).records()
        .filter((record): record is OrdinalBitmapBlock => record instanceof OrdinalBitmapBlock);
      counts.members += blocks.reduce((sum, stored) => sum + stored.cardinality, 0);
      counts.blocks += 1;
    }
  }
  return counts;
}

/** Pages through the four selections, and says how many elements each one must give. */
async function readSelections(store: GitConeRecordStoreAdapter, root: ConeRoot, history: { readonly patches: number; readonly writers: number }): Promise<SelectionReadResult[]> {
  const indexes = Array.from({ length: history.patches }, (_unused, index) => index);
  const kept = indexes.filter((index) => index % REMOVE_EVERY !== 0).length;
  const rare = indexes.filter(hasRare).length * history.writers;
  const common = (elements: number): number => elements - elements / WITHOUT_COMMON;
  const measure = new SelectionReadMeasure(store, root);
  const rareEdge = EdgeSelection.of({ label: labelOf(EDGES_PER_PATCH - 1), properties: ['common', 'rare'] });
  return [
    await measure.run('nodes few', new NodeSelectionPlan(NodeSelection.of({ properties: ['common', 'rare'] })), rare),
    await measure.run('nodes most', new NodeSelectionPlan(NodeSelection.of({ properties: ['common'] })),
      (history.patches * common(ADDS_PER_PATCH) - (history.patches - kept) * common(REMOVES)) * history.writers),
    await measure.run('edges few', new EdgeSelectionPlan(rareEdge), rare),
    await measure.run('edges most', new EdgeSelectionPlan(EdgeSelection.of({ properties: ['common'] })), kept * common(EDGES_PER_PATCH) * history.writers),
  ];
}

async function main(): Promise<void> {
  const dotsPerWriter = Number.parseInt(process.argv[2] ?? '', 10);
  const writers = Number.parseInt(process.argv[3] ?? '', 10);
  if (!Number.isSafeInteger(dotsPerWriter) || dotsPerWriter % DOTS_PER_PATCH !== 0 || !Number.isSafeInteger(writers) || writers < 1) {
    throw new RangeError(`dots per writer must be a multiple of ${String(DOTS_PER_PATCH)}, and writers at least 1`);
  }
  const directory = await mkdtemp(join(tmpdir(), 'selection-witness-'));
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  const store = new ObservedStore({ history, codec: new CborCodec(), random: new HostRandomAdapter() });
  const peaks: Peaks = { rss: 0, heapUsed: 0, arrayBuffers: 0 };
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  const patches = dotsPerWriter / DOTS_PER_PATCH;
  let maxPatchRecords = 0;
  for (let index = 0; index < patches; index += 1) {
    for (let writer = 0; writer < writers; writer += 1) {
      const outcome = await ConeFold.fold(session, patchOf(`w${String(writer)}`, index));
      if (!(outcome instanceof ConeFolded)) {
        throw new TypeError('a witness fold was obstructed');
      }
      maxPatchRecords = Math.max(maxPatchRecords, outcome.changedRecords);
      sample(peaks);
    }
  }
  const root = await session.commit();
  sample(peaks);
  const plane = await membersInPlane(store, root, LIVENESS_INDEX, 'node');
  const labelled: PlaneCount[] = [];
  for (let label = 0; label < LABELS; label += 1) {
    labelled.push(await membersInPlane(store, root, SelectionIndex.label(`l${String(label)}`), 'edge'));
  }
  const labelMembers = labelled.reduce((sum, count) => sum + count.members, 0);
  const removed = Math.ceil(patches / REMOVE_EVERY) * REMOVES * writers;
  const expectedLive = patches * ADDS_PER_PATCH * writers - removed;
  const expectedLabelMembers = patches * EDGES_PER_PATCH * writers;
  await history.close();
  const reopened = new GitTimelineHistoryAdapter({ plumbing });
  const reads = await readSelections(new GitConeRecordStoreAdapter({ history: reopened, codec: new CborCodec(), random: new HostRandomAdapter() }), root, { patches, writers });
  await reopened.close();
  await rm(directory, { recursive: true, force: true });
  const result = {
    dotsPerWriter, writers, patches: patches * writers, expectedLive, live: plane.members, chunks: plane.chunks, blocks: plane.blocks,
    expectedLabelMembers, labelMembers, labelBlocks: labelled.reduce((sum, count) => sum + count.blocks, 0),
    flushBudget: CONE_SESSION_FLUSH_RECORDS, peakStagedRecords: store.peakBatch, maxPatchRecords, flushes: store.flushes,
    peakRssBytes: peaks.rss, peakHeapUsedBytes: peaks.heapUsed, peakArrayBuffersBytes: peaks.arrayBuffers, reads,
  };
  console.log(`SELECTION_WITNESS ${JSON.stringify(result)}`);
  const wrongRead = reads.some(({ expected, selected }) => selected !== expected);
  if (plane.members !== expectedLive || labelMembers !== expectedLabelMembers || wrongRead || store.peakBatch > CONE_SESSION_FLUSH_RECORDS) {
    process.exitCode = 1;
  }
}

await main();
