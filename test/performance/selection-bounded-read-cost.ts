// Measures edge reads, directory enumeration, and neighbourhood paging on a fixed cone basis.
// Run through scripts/run-in-docker.sh with directory cardinalities and optional --counter-distributions.
import process from 'node:process';
import CompleteCoverage from '../../src/domain/api/CompleteCoverage.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import type ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../src/domain/services/cone/ConeFoldSession.ts';
import ConeFrontier from '../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../src/domain/services/cone/ConeSelectionDirectory.ts';
import ConeWriterPosition from '../../src/domain/services/cone/ConeWriterPosition.ts';
import { encodeEdgeKey } from '../../src/domain/services/KeyCodec.ts';
import ConeNeighbourhoodCursor from '../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from '../../src/domain/services/read/ConeNeighbourhoodPager.ts';
import EdgesAroundRule from '../../src/domain/services/read/EdgesAroundRule.ts';
import ReadMeter from '../../src/domain/services/read/ReadMeter.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import type ConePatchFeedPort from '../../src/ports/ConePatchFeedPort.ts';
import InMemoryConeRecordStore from '../helpers/InMemoryConeRecordStore.ts';
import { hubWriter } from './selection-cost/HubHistory.ts';
import PatchMint from './selection-cost/PatchMint.ts';
import coneBasisFixture from '../helpers/coneBasisFixture.ts';

const PAGE_SIZE = 16;
const PAGE_RECORD_LIMIT = 100_000;
const HUB = 'hub';
const LABEL = 'cites';
const codec = new ConeRecordCborCodec(new CborCodec());
const DIRECTORY_RECORD = /^SelectionDirectory(?:Page|Leaf|Root|Bucket|Branch)$/u;
const { chunkSpan, ordinals } = SelectionGeometry.chunks();

type CounterDistribution = { name: string; counter: (writerIndex: number) => number };
const SEQUENTIAL: CounterDistribution = { name: 'sequential', counter: () => 2 };
const COUNTER_DISTRIBUTIONS: readonly CounterDistribution[] = [
  { name: 'dense', counter: (index) => 2 + index % 32 },
  { name: 'sparse', counter: (index) => (1 + index % 32) * chunkSpan * 16 + 2 },
  { name: 'boundary-crossing', counter: (index) => ordinals.segmentCapacity - 1 + 2 * (index % 2) },
  { name: 'clustered', counter: (index) => 64 * chunkSpan + 2 + index % 8 },
  { name: 'near-integer-limit', counter: (index) => Number.MAX_SAFE_INTEGER - index },
];

type Cost = { requestedKeys: number; records: number; bytes: number; directoryRecords: number; directoryBytes: number };
type PageCost = Cost & { edges: number };
type DirectoryPlanCost = { reads: Cost; plannedRecords: number; plannedBytes: number };
type ReadCost = {
  entries: number;
  distribution: string;
  pageSize: number;
  presentEdge: Cost;
  absentEdge: Cost;
  existingDirectoryEntryPlan: DirectoryPlanCost;
  absentDirectoryEntryPlan: DirectoryPlanCost;
  firstNeighbourhoodPage: Cost;
  inboundDirectoryEnumeration: Cost;
  storedDirectory: { records: number; bytes: number; largestRecordBytes: number };
  pages: readonly PageCost[];
};

const emptyCost = (): Cost => ({ requestedKeys: 0, records: 0, bytes: 0, directoryRecords: 0, directoryBytes: 0 });

class CountingStore extends InMemoryConeRecordStore {
  cost = emptyCost();

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const snapshot = await super.readRecords(root, keys);
    this.cost.requestedKeys += keys.length;
    for (const record of snapshot.records()) {
      const bytes = codec.encode(record).byteLength;
      this.cost.records += 1;
      this.cost.bytes += bytes;
      if (DIRECTORY_RECORD.test(record.constructor.name)) {
        this.cost.directoryRecords += 1;
        this.cost.directoryBytes += bytes;
      }
    }
    return snapshot;
  }

  takeCost(): Cost {
    const cost = this.cost;
    this.cost = emptyCost();
    return cost;
  }
}

function rejectFeedRead(): never {
  throw new Error('The fixed-basis read must not open writer history');
}

const pinnedFeed: ConePatchFeedPort = {
  patchAt: rejectFeedRead,
  writerTips: rejectFeedRead,
  patchesAfter: rejectFeedRead,
  visitPatchesAfter: rejectFeedRead,
  visitNewestFirst: rejectFeedRead,
  verifyAncestry: rejectFeedRead,
};

/** Each writer adds one live neighbor and an edge to the hub in its own chunk. */
async function foldHub(store: CountingStore, entries: number, distribution: CounterDistribution): Promise<ConeBasis> {
  const mint = new PatchMint();
  const hubOwner = hubWriter(entries);
  const patches = [mint.patch(hubOwner, [new NodeAdd(HUB, mint.dot(hubOwner))])];
  for (let index = 0; index < entries; index += 1) {
    const writer = hubWriter(index);
    const node = `node-${String(index)}`;
    patches.push(mint.patch(writer, [
      new NodeAdd(node, mint.dot(writer)),
      new EdgeAdd({ from: node, to: HUB, label: LABEL, dot: new Dot(writer, distribution.counter(index)) }),
    ]));
  }
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  const frontier = new Map<string, ConeWriterPosition>();
  for (const entry of patches) {
    if (!(await ConeFold.fold(session, entry) instanceof ConeFolded)) {
      throw new Error(`Could not fold the hub fixture at ${entry.sha}`);
    }
    frontier.set(entry.patch.writer, new ConeWriterPosition(entry.sha, entry.patch.lamport));
  }
  return coneBasisFixture(await session.commit(), new ConeFrontier(frontier));
}

async function pagesOf(pager: ConeNeighbourhoodPager, store: CountingStore, entries: number): Promise<readonly PageCost[]> {
  const pages: PageCost[] = [];
  let cursor = ConeNeighbourhoodCursor.START;
  let seen = 0;
  for (let index = 0; index <= Math.ceil(entries / PAGE_SIZE); index += 1) {
    const page = pager.page(cursor, PAGE_SIZE, new ReadMeter(PAGE_RECORD_LIMIT));
    let next = await page.next();
    let edges = 0;
    while (next.done !== true) {
      const reading = next.value;
      if (!reading.present || reading.from !== `node-${String(seen)}` || reading.to !== HUB || reading.label !== LABEL) {
        throw new Error(`Unexpected page reading at edge ${String(seen)}`);
      }
      seen += 1;
      edges += 1;
      next = await page.next();
    }
    pages.push({ ...store.takeCost(), edges });
    if (next.value instanceof CompleteCoverage && seen === entries) {
      return pages;
    }
    if (!(next.value instanceof ConeNeighbourhoodCursor) || edges === 0) {
      break;
    }
    cursor = next.value;
  }
  throw new Error(`Paging stopped after ${String(seen)} of ${String(entries)} edges`);
}

/** Plan one block change at the fixed root. Block discovery is outside the directory cost. */
async function planDirectoryChange(
  store: CountingStore, root: ConeRoot, ordinal: GraphOrdinal, change: 'empty-existing-block' | 'add-new-block',
): Promise<DirectoryPlanCost> {
  const index = SelectionIndex.adjacency('in', HUB);
  const empty = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, SelectionGeometry.chunks());
  const stored = (await store.readRecords(root, [empty.key()])).get(empty.key());
  if (change === 'empty-existing-block' ? !(stored instanceof OrdinalBitmapBlock && stored.has(ordinal)) : stored !== null) {
    throw new Error(`Unexpected starting block for ${change}`);
  }
  store.takeCost();
  const writes = store.recordWrites;
  const session = new ConeFoldSession({ store, root });
  const records = await ConeSelectionDirectory.records(session, [{
    empty,
    before: stored instanceof OrdinalBitmapBlock ? stored : null,
    mark: 'unproven',
    after: change === 'empty-existing-block' ? empty : empty.withOrdinal(ordinal),
  }]);
  if (!Array.isArray(records) || records.length === 0 || store.recordWrites !== writes) {
    throw new Error(`Expected an unpublished directory change for ${change}`);
  }
  return {
    reads: store.takeCost(),
    plannedRecords: records.length,
    plannedBytes: records.reduce((total, record) => total + codec.encode(record).byteLength, 0),
  };
}

async function measure(entries: number, distribution: CounterDistribution): Promise<ReadCost> {
  const store = new CountingStore();
  const basis = await foldHub(store, entries, distribution);
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: pinnedFeed });
  store.takeCost();
  const present = await cone.reader.edge(basis.root, encodeEdgeKey('node-0', HUB, LABEL));
  const presentEdge = store.takeCost();
  const absent = await cone.reader.edge(basis.root, encodeEdgeKey('absent', HUB, LABEL));
  const absentEdge = store.takeCost();
  if (!present.isAlive() || absent.isAlive()) {
    throw new Error('Point reads returned unexpected fixture records');
  }
  const existingOrdinal = new GraphOrdinal({ kind: 'edge', writerId: hubWriter(0), counter: distribution.counter(0) });
  const absentOrdinal = new GraphOrdinal({ kind: 'edge', writerId: hubWriter(entries), counter: distribution.counter(entries) });
  const existingDirectoryEntryPlan = await planDirectoryChange(store, basis.root, existingOrdinal, 'empty-existing-block');
  const absentDirectoryEntryPlan = await planDirectoryChange(store, basis.root, absentOrdinal, 'add-new-block');
  const directory = await ConeSelectionDirectory.read((keys) => store.readRecords(basis.root, keys), {
    index: SelectionIndex.adjacency('in', HUB),
    set: 'edge',
  });
  if (directory.entries.length !== entries || directory.entries.some((entry) => entry.liveBlocks === 0n)) {
    throw new Error(`Expected ${String(entries)} live inbound chunks, got ${String(directory.entries.length)} entries`);
  }
  const inboundDirectoryEnumeration = store.takeCost();
  const storedBytes = store.allRecords(basis.root)
    .filter((record) => DIRECTORY_RECORD.test(record.constructor.name))
    .map((record) => codec.encode(record).byteLength);
  const storedDirectory = {
    records: storedBytes.length,
    bytes: storedBytes.reduce((total, bytes) => total + bytes, 0),
    largestRecordBytes: storedBytes.reduce((largest, bytes) => Math.max(largest, bytes), 0),
  };
  const pager = new ConeNeighbourhoodPager({ cone, basis, subject: HUB, rule: EdgesAroundRule.INSTANCE });
  const one = pager.page(ConeNeighbourhoodCursor.START, 1, new ReadMeter(PAGE_RECORD_LIMIT));
  const first = await one.next();
  if (first.done || !first.value.present || first.value.from !== 'node-0' || !(await one.next()).done) {
    throw new Error('Expected one live edge in the first single-edge page');
  }
  const firstNeighbourhoodPage = store.takeCost();
  return {
    entries, distribution: distribution.name, pageSize: PAGE_SIZE, presentEdge, absentEdge,
    existingDirectoryEntryPlan, absentDirectoryEntryPlan, firstNeighbourhoodPage,
    inboundDirectoryEnumeration, storedDirectory,
    pages: await pagesOf(pager, store, entries),
  };
}

const [option, ...rest] = process.argv.slice(2);
const distributions = option === '--counter-distributions' ? COUNTER_DISTRIBUTIONS : [SEQUENTIAL];
const sizes = (option === '--counter-distributions' ? rest : [option, ...rest]).map(Number);
if (sizes.length === 0 || sizes.some((size) => !Number.isSafeInteger(size) || size < 1)) {
  throw new RangeError('Supply one or more positive directory cardinalities');
}
const results: ReadCost[] = [];
for (const size of sizes) {
  for (const distribution of distributions) {
    results.push(await measure(size, distribution));
  }
}
process.stdout.write(`${JSON.stringify(results)}\n`);
