import { describe, expect, it } from 'vitest';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import GrantLimitedContinuedCoverage from '../../../../../src/domain/api/GrantLimitedContinuedCoverage.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import OpticObservation from '../../../../../src/domain/api/OpticObservation.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import PageSizeContinuedCoverage from '../../../../../src/domain/api/PageSizeContinuedCoverage.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadAccounting from '../../../../../src/domain/api/ReadAccounting.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RefusedObservationReceipt from '../../../../../src/domain/api/RefusedObservationReceipt.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import type GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../../../../src/domain/retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../../../../src/domain/retained/OrdinalGeometry.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import type SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionDirectoryRoute from '../../../../../src/domain/retained/SelectionDirectoryRoute.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import { decodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import type CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import type ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import type ConeEdgeRecord from '../../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConePluralityReader from '../../../../../src/domain/services/cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeDirection } from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import { readNode, requireMatchingRootCounts, requireNode, type ConeSelectionDirectoryRecord } from '../../../../../src/domain/services/cone/ConeSelectionTree.ts';
import ConeSelectionMembership from '../../../../../src/domain/services/cone/ConeSelectionMembership.ts';
import { hydrateConeState } from '../../../../../src/domain/services/cone/ConeStateHydration.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import ConeTraversalPager from '../../../../../src/domain/services/read/ConeTraversalPager.ts';
import EffectiveAperture from '../../../../../src/domain/services/read/EffectiveAperture.ts';
import ObservationReceipts from '../../../../../src/domain/services/read/ObservationReceipts.ts';
import PagerSession from '../../../../../src/domain/services/read/PagerSession.ts';
import ReadBudgetExhausted from '../../../../../src/domain/services/read/ReadBudgetExhausted.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import type ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import ReadPageRefusal from '../../../../../src/domain/services/read/ReadPageRefusal.ts';
import ReadPageSessions from '../../../../../src/domain/services/read/ReadPageSessions.ts';
import ReadPager, { type PageEnd } from '../../../../../src/domain/services/read/ReadPager.ts';
import { valueByteLength } from '../../../../../src/domain/services/read/ReadingByteSize.ts';
import TraversalCursor from '../../../../../src/domain/services/read/TraversalCursor.ts';
import TraversalRule from '../../../../../src/domain/services/read/TraversalRule.ts';
import TraversalVisits from '../../../../../src/domain/services/read/TraversalVisits.ts';
import { edgeVisible } from '../../../../../src/domain/services/state/StateSerializer.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import { compareStrings } from '../../../../../src/domain/utils/StringComparison.ts';
import { canonicalStringify } from '../../../../../src/domain/utils/canonicalStringify.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';

type HiddenScope = 'label' | 'incoming' | 'outgoing' | 'depth';
type WriterSchedule = 'distinct' | 'interleaved';
type PhysicalKind = 'node' | 'directoryHead' | 'directoryLeaf' | 'bitmapBlock' | 'addressPage' | 'edge';
type PhysicalCharge = (kind: PhysicalKind, count: number) => boolean;
type EdgeSpec = { readonly from: string; readonly to: string; readonly label: string };
type ScopeConfig = { readonly scope: HiddenScope; readonly direction: TraversalDirection; readonly labels: readonly string[] | null; readonly visible: readonly [EdgeSpec, EdgeSpec]; readonly hiddenEnds: { readonly from: string; readonly to: string } };
type FoldedFixture = { readonly store: InMemoryConeRecordStore; readonly feed: MemoryConeFeed; readonly basis: ConeBasis; readonly capture: CapturedConeBasis; readonly hasOutADirectoryRoot: boolean };
type PageTrace = { readonly readings: readonly string[]; readonly status: string; readonly coverage: string | null; readonly records: number; readonly bytes: number; readonly aggregatePages: number; readonly aggregateRecords: number; readonly aggregateBytes: number };
type RunOutcome = { readonly pages: readonly PageTrace[]; readonly physicalReads: number };
type MeasurementRow = { readonly scope: HiddenScope; readonly schedule: WriterSchedule; readonly hidden: number; readonly pageSize: number; readonly budgetLabel: 'R*-1' | 'R*' | 'R*+1'; readonly budgetRecords: number; readonly terminalStatus: string; readonly pageCount: number; readonly aggregateRecords: number; readonly aggregateBytes: number; readonly physicalReads: number; readonly matchesBaseline: boolean };

const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const HIDDEN_COUNTS = [0, 1, 260, 1050, 3000] as const;
const PAGE_SIZES = [1, 2] as const;
const SCHEDULES: readonly WriterSchedule[] = ['distinct', 'interleaved'];
const DEFAULT_BYTE_BUDGET = 65_536;
const LEAF_SPLIT_WRITERS = 32;
const LEAF_SPLIT_BASE_EDGES = 2_008;
const LEAF_SPLIT_EXTRA_EDGES = 32;
const GEOMETRY = OrdinalGeometry.dotPages();

const SCOPE_CONFIGS: readonly ScopeConfig[] = [
  { scope: 'label', direction: TraversalDirection.OUT, labels: ['links'], visible: [{ from: 'a', to: 'b', label: 'links' }, { from: 'a', to: 'c', label: 'links' }], hiddenEnds: { from: 'a', to: 'd' } },
  { scope: 'incoming', direction: TraversalDirection.OUT, labels: null, visible: [{ from: 'a', to: 'b', label: 'links' }, { from: 'a', to: 'c', label: 'links' }], hiddenEnds: { from: 'd', to: 'a' } },
  { scope: 'outgoing', direction: TraversalDirection.IN, labels: null, visible: [{ from: 'b', to: 'a', label: 'links' }, { from: 'c', to: 'a', label: 'links' }], hiddenEnds: { from: 'a', to: 'd' } },
  { scope: 'depth', direction: TraversalDirection.OUT, labels: null, visible: [{ from: 'a', to: 'b', label: 'links' }, { from: 'a', to: 'c', label: 'links' }], hiddenEnds: { from: 'b', to: 'd' } },
];

function configOf(scope: HiddenScope): ScopeConfig {
  const found = SCOPE_CONFIGS.find((entry) => entry.scope === scope);
  if (found === undefined) { throw new TypeError(`Unknown hidden scope ${scope}`); }
  return found;
}

function questionAperture(config: ScopeConfig, maxDepth = 1): TraversalAperture {
  return TraversalAperture.of({ origin: 'a', maxDepth, direction: config.direction, ...(config.labels === null ? {} : { labels: config.labels }) });
}

function traversalRequest(asked: TraversalQuestion, revision: string): WarpReadRequest {
  return new WarpReadRequest({ graph: 'graph', observer: OBSERVER, purpose: PURPOSE, question: asked.name, subject: asked.aperture.origin, key: null, edge: null, aperture: asked.aperture, revision, budget: null });
}

function appendDistinctHidden(feed: MemoryConeFeed, config: ScopeConfig, hidden: number): void {
  if (hidden <= 0) { return; }
  if (hidden < 3000) {
    feed.append('bob', Array.from({ length: hidden }, (_u, i) => new EdgeAdd({ ...config.hiddenEnds, label: `hidden-${String(i)}`, dot: new Dot('bob', i + 1) })));
    return;
  }
  let idx = 0;
  for (let w = 0; w < LEAF_SPLIT_WRITERS; w += 1) {
    const writer = `bob-${String(w).padStart(2, '0')}`;
    const count = w === 0 ? LEAF_SPLIT_BASE_EDGES : LEAF_SPLIT_EXTRA_EDGES;
    const ops: PatchOp[] = [];
    for (let c = 1; c <= count; c += 1) {
      ops.push(new EdgeAdd({ ...config.hiddenEnds, label: `hidden-${String(idx)}`, dot: new Dot(writer, c) }));
      idx += 1;
    }
    feed.append(writer, ops);
  }
}

async function buildFoldedFixture(scope: HiddenScope, schedule: WriterSchedule, hidden: number): Promise<FoldedFixture> {
  const config = configOf(scope);
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed('graph');
  let counter = 0;
  const aliceOps: PatchOp[] = ['a', 'b', 'c', 'd'].map((node) => new NodeAdd(node, new Dot('alice', ++counter)));
  aliceOps.push(new EdgeAdd({ ...config.visible[0], dot: new Dot('alice', ++counter) }));
  if (schedule === 'interleaved') {
    for (let i = 0; i < hidden; i += 1) {
      aliceOps.push(new EdgeAdd({ ...config.hiddenEnds, label: `hidden-${String(i)}`, dot: new Dot('alice', ++counter) }));
    }
  }
  aliceOps.push(new EdgeAdd({ ...config.visible[1], dot: new Dot('alice', ++counter) }));
  feed.append('alice', aliceOps);
  if (schedule === 'distinct') { appendDistinctHidden(feed, config, hidden); }
  const lane = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
  // Advance and publish the basis first so captureMemoryConeBasis pins the folded seedRevision.
  const basis = await lane.advance();
  if (!('root' in basis)) { throw new TypeError('Expected a folded ConeBasis'); }
  const capture = await captureMemoryConeBasis('graph', store, feed);
  const outARootKey = SelectionDirectoryAddress.root({ index: SelectionIndex.adjacency('out', 'a'), set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'hash').key();
  const hasOutADirectoryRoot = store.allRecords(basis.root).some((record) => record instanceof SelectionDirectoryBranch && record.key().equals(outARootKey));
  return { store, feed, basis, capture, hasOutADirectoryRoot };
}

const FIXTURE_CACHE = new Map<string, Promise<FoldedFixture>>();
function fixtureOf(scope: HiddenScope, schedule: WriterSchedule, hidden: number): Promise<FoldedFixture> {
  const key = `${scope}:${schedule}:${String(hidden)}`;
  const cached = FIXTURE_CACHE.get(key);
  if (cached !== undefined) { return cached; }
  const created = buildFoldedFixture(scope, schedule, hidden);
  FIXTURE_CACHE.set(key, created);
  return created;
}

function forkLane(fixture: FoldedFixture): { readonly store: InMemoryConeRecordStore; readonly lane: ConeLaneBasis } {
  const store = fixture.store.fork();
  store.recordReads = 0;
  return { store, lane: ConeLaneBasis.ofLane({ lane: 'graph', store, feed: fixture.feed }) };
}

class FixedGrantAccess extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  readonly #grants: readonly (TraversalAperture | 'deny')[];
  readonly #records: number;
  constructor(grants: readonly (TraversalAperture | 'deny')[], records: number) { super(); this.#grants = grants; this.#records = records; }
  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied> {
    const picked = this.#grants[Math.min(this.asked.length, this.#grants.length - 1)] ?? 'deny';
    this.asked.push(request);
    if (picked === 'deny') { return Promise.resolve(new WarpAccessDenied('revoked')); }
    const budget = ReadBudget.of({ records: this.#records, bytes: DEFAULT_BYTE_BUDGET, work: 1 });
    return Promise.resolve(new WarpTraversalReadGrant({ authority: 'reader', budget, aperture: picked }));
  }
  override authorizeWrite(): Promise<WarpAccessDenied> { return Promise.resolve(new WarpAccessDenied('read only')); }
}

function coverageTag(receipt: OpticReceipt): string | null {
  if (!(receipt instanceof CompletedObservationReceipt)) { return null; }
  if (receipt.coverage instanceof CompleteCoverage) { return 'complete'; }
  if (receipt.coverage instanceof PageSizeContinuedCoverage) { return 'page-size-continued'; }
  if (receipt.coverage instanceof GrantLimitedContinuedCoverage) { return 'grant-limited-continued'; }
  return 'continued';
}

function toPageTrace(readings: readonly OpticEdgeReading[], receipt: OpticReceipt): PageTrace {
  return {
    readings: readings.map((r) => `${r.from}>${r.to}:${r.label}@${String(r.depth)}`),
    status: receipt.status,
    coverage: coverageTag(receipt),
    records: receipt.records,
    bytes: receipt.bytes,
    aggregatePages: receipt.aggregate.pages,
    aggregateRecords: receipt.aggregate.records,
    aggregateBytes: receipt.aggregate.bytes,
  };
}

function continuationOf(receipt: OpticReceipt): PageContinuation | null {
  return receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
}

async function drainObservation(observation: OpticObservation): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) { readings.push(edgeReadingOf(reading)); }
  return { readings, receipt: await observation.receipt };
}

function firstMember(edge: ConeEdgeRecord, ordinal: GraphOrdinal): boolean {
  const [first] = [...edge.representatives()].sort((left, right) => compareStrings(left.writerId, right.writerId));
  return first !== undefined && first.writerId === ordinal.writerId && first.counter === ordinal.counter;
}

function bitsOfMask(mask: bigint): number[] {
  const bits: number[] = [];
  for (let bit = 0; bit < 64; bit += 1) { if (((mask >> BigInt(bit)) & 1n) === 1n) { bits.push(bit); } }
  return bits;
}

function blockPrecedes(block: OrdinalBitmapBlock, ordinal: GraphOrdinal): boolean {
  const at = OrdinalBitmapBlock.emptyOfOrdinal(block.index, ordinal, block.chunk.geometry);
  return block.chunk.compare(at.chunk) < 0 || (block.chunk.equals(at.chunk) && block.block < at.block);
}

function ordinalPrecedes(member: GraphOrdinal, target: GraphOrdinal): boolean {
  return (compareStrings(member.writerId, target.writerId) || member.counter - target.counter) < 0;
}

function edgeReadingByteSize(reading: OpticEdgeReading): number {
  return valueByteLength({ from: reading.from, to: reading.to, label: reading.label, depth: reading.depth ?? 0, present: reading.present });
}

// ─── Shared metered Layout-8 directory/block/page reader for Models B and C ───

async function readDirectoryHead(cone: ConeLaneBasis, basis: ConeBasis, index: SelectionIndex): Promise<ConeSelectionDirectoryRecord | null> {
  const [hash, ordered] = [SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'hash'), SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'ordinal')];
  const snap = await cone.reader.records(basis.root, [hash.key(), ordered.key()]);
  const [hashRoot, orderedRoot] = [readNode(snap, hash), readNode(snap, ordered)];
  if (hashRoot === null || orderedRoot === null) { return null; }
  requireMatchingRootCounts(hashRoot, orderedRoot);
  return hashRoot;
}

async function readDirectoryEntries(cone: ConeLaneBasis, basis: ConeBasis, root: ConeSelectionDirectoryRecord, charge: PhysicalCharge): Promise<readonly SelectionDirectoryEntry[] | ReadBudgetExhausted> {
  if (root instanceof SelectionDirectoryBucket) { return root.entries; }
  const entries: SelectionDirectoryEntry[] = [];
  for (const stack: SelectionDirectoryBranch[] = [root]; stack.length > 0;) {
    const branch = stack.pop();
    if (branch === undefined) { break; }
    const children = branch.children();
    if (!charge('directoryLeaf', children.length)) { return ReadBudgetExhausted.INSTANCE; }
    const snap = await cone.reader.records(basis.root, children.map((child) => child.key()));
    for (const child of children) {
      const node = requireNode(snap, child, branch.countFor(child));
      if (node instanceof SelectionDirectoryBucket) { entries.push(...node.entries); } else { stack.push(node); }
    }
  }
  return entries.sort((left, right) => left.chunk.compare(right.chunk));
}

async function lookupDirectoryEntry(cone: ConeLaneBasis, basis: ConeBasis, root: ConeSelectionDirectoryRecord, cache: Map<string, ConeSelectionDirectoryRecord>, target: SelectionDirectoryEntry, charge: PhysicalCharge): Promise<SelectionDirectoryEntry | ReadBudgetExhausted | null> {
  const route = SelectionDirectoryRoute.of(target.chunk, 'hash');
  let node: ConeSelectionDirectoryRecord = root;
  while (node instanceof SelectionDirectoryBranch) {
    const digit = route.startsWith(node.fork.path) ? Number(route[node.fork.path.length]) : -1;
    if (digit < 0 || !node.has(digit)) { return null; }
    const childAddr = node.fork.child(digit);
    let child = cache.get(childAddr.key().toString());
    if (child === undefined) {
      if (!charge('directoryLeaf', 1)) { return ReadBudgetExhausted.INSTANCE; }
      child = requireNode(await cone.reader.records(basis.root, [childAddr.key()]), childAddr, node.countAt(digit));
      cache.set(childAddr.key().toString(), child);
    }
    node = child;
  }
  return node.entries.find((e) => e.chunk.equals(target.chunk)) ?? null;
}

async function readAddressPage(cone: ConeLaneBasis, basis: ConeBasis, ordinal: GraphOrdinal, addresses: Map<string, OrdinalAddressPage>, charge: PhysicalCharge): Promise<OrdinalAddressPage | ReadBudgetExhausted> {
  const key = OrdinalAddressPage.keyOf(ordinal, GEOMETRY);
  const known = addresses.get(key.toString());
  if (known !== undefined) { return known; }
  if (!charge('addressPage', 1)) { return ReadBudgetExhausted.INSTANCE; }
  const snap = await cone.reader.records(basis.root, [key]);
  const page = new OrdinalAddressPage(GEOMETRY, snap.dotPage('edge', ordinal.writerId, GEOMETRY.pageIndexOf(ordinal.counter)));
  addresses.set(key.toString(), page);
  return page;
}

// ─── Model A: Real ConeReadExecutor (S2 adjacency walk + physical-record meter) ───

async function runModelA(fixture: FoldedFixture, scope: HiddenScope, pageSize: number, budgetRecords: number): Promise<RunOutcome> {
  const config = configOf(scope);
  const { store, lane } = forkLane(fixture);
  const grantAperture = TraversalAperture.of({ origin: 'a', maxDepth: 1, direction: config.direction });
  const executor = new ConeReadExecutor({ graph: 'graph', access: new FixedGrantAccess([grantAperture], budgetRecords), captureTraversal: () => Promise.resolve(fixture.capture), cone: () => Promise.resolve(lane) });
  const asked = new TraversalQuestion(questionAperture(config), PageSize.of(pageSize));
  const pages: PageTrace[] = [];
  let continuation: PageContinuation | null = null;
  for (let step = 0; step < 4; step += 1) {
    const { readings, receipt } = await drainObservation(await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: asked, continuation }));
    pages.push(toPageTrace(readings, receipt));
    continuation = continuationOf(receipt);
    if (continuation === null) { break; }
  }
  return { pages, physicalReads: store.recordReads };
}

// ─── Model B: Authorization-aligned (direction, subject) ∩ label intersection + physical meter ───

type IntersectionCursor = { readonly expanding: number; readonly direction: ConeDirection | null; readonly labelPos: number; readonly ordinal: GraphOrdinal | null; readonly owner: number };
const START_INTERSECTION: IntersectionCursor = Object.freeze({ expanding: 0, direction: null, labelPos: 0, ordinal: null, owner: 0 });

class BitmapIntersectionTraversalPager extends ReadPager<IntersectionCursor> {
  readonly #cone: ConeLaneBasis;
  readonly #basis: ConeBasis;
  readonly #aperture: TraversalAperture;
  readonly #visits = new TraversalVisits();
  constructor(scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly aperture: TraversalAperture }) { super(); this.#cone = scope.cone; this.#basis = scope.basis; this.#aperture = scope.aperture; Object.freeze(this); }

  async *page(from: IntersectionCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, PageEnd<IntersectionCursor>, undefined> {
    if (this.#visits.size === 0 && this.#aperture.maxDepth > 0) {
      if (!meter.charge(1)) { return new ReadBudgetStop(from); }
      this.#visits.add(this.#aperture.origin, 0);
    }
    let emitted = 0;
    for (let index = from.expanding, visit = this.#visits.at(index); visit !== null; index += 1, visit = this.#visits.at(index)) {
      if (emitted === size) { return { expanding: index, direction: null, labelPos: 0, ordinal: null, owner: 0 }; }
      const rule = new TraversalRule({ aperture: this.#aperture, visits: this.#visits, node: visit.node, depth: visit.depth, index });
      const localFrom = index === from.expanding ? from : { expanding: index, direction: null, labelPos: 0, ordinal: null, owner: 0 };
      const step = yield* this.#expand(visit.node, rule, localFrom, size - emitted, meter);
      emitted += step.emitted;
      if (step.end !== null) { return step.end; }
    }
    return CompleteCoverage.INSTANCE;
  }

  async *#expand(subject: string, rule: TraversalRule, from: IntersectionCursor, room: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, { readonly emitted: number; readonly end: PageEnd<IntersectionCursor> | null }, undefined> {
    const charge: PhysicalCharge = (_kind, count) => meter.charge(count);
    if (!charge('node', 1)) { return { emitted: 0, end: new ReadBudgetStop(from) }; }
    const node = await this.#cone.reader.node(this.#basis.root, subject);
    if (!node.isAlive()) { return { emitted: 0, end: null }; }
    const labels = this.#aperture.labels.labels ?? [];
    const addresses = new Map<string, OrdinalAddressPage>();
    const startDir = from.direction ?? rule.walks[0];
    let emitted = 0;
    let resume = from;
    for (const direction of rule.walks.slice(rule.walks.indexOf(startDir))) {
      const adjIndex = SelectionIndex.adjacency(direction, subject);
      if (!charge('directoryHead', 2)) { return { emitted, end: new ReadBudgetStop(resume) }; }
      const adjHead = await readDirectoryHead(this.#cone, this.#basis, adjIndex);
      if (adjHead === null) { continue; }
      const adjNodes = new Map<string, ConeSelectionDirectoryRecord>();
      const startLabel = direction === from.direction ? from.labelPos : 0;
      for (let labelPos = startLabel; labelPos < labels.length; labelPos += 1) {
        const label = labels[labelPos];
        if (label === undefined) { continue; }
        const labelIndex = SelectionIndex.label(label);
        if (!charge('directoryHead', 2)) { return { emitted, end: new ReadBudgetStop(resume) }; }
        const labelHead = await readDirectoryHead(this.#cone, this.#basis, labelIndex);
        if (labelHead === null) { continue; }
        const labelEntries = await readDirectoryEntries(this.#cone, this.#basis, labelHead, charge);
        if (labelEntries instanceof ReadBudgetExhausted) { return { emitted, end: new ReadBudgetStop(resume) }; }
        const curOrd = direction === from.direction && labelPos === from.labelPos ? from.ordinal : null;
        const curOwner = direction === from.direction && labelPos === from.labelPos ? from.owner : 0;
        for (const labelEntry of labelEntries) {
          const adjEntry = await lookupDirectoryEntry(this.#cone, this.#basis, adjHead, adjNodes, labelEntry, charge);
          if (adjEntry instanceof ReadBudgetExhausted) { return { emitted, end: new ReadBudgetStop(resume) }; }
          if (adjEntry === null) { continue; }
          for (const blockNum of bitsOfMask(adjEntry.liveBlocks & labelEntry.liveBlocks)) {
            const adjEmpty = OrdinalBitmapBlock.empty(adjIndex, labelEntry.chunk, blockNum);
            const labelEmpty = OrdinalBitmapBlock.empty(labelIndex, labelEntry.chunk, blockNum);
            if (curOrd !== null && blockPrecedes(adjEmpty, curOrd)) { continue; }
            if (!charge('bitmapBlock', 2)) { return { emitted, end: new ReadBudgetStop(resume) }; }
            const pair = await this.#cone.reader.records(this.#basis.root, [adjEmpty.key(), labelEmpty.key()]);
            const adjBlock = pair.selectionBlock(adjIndex, labelEntry.chunk, blockNum);
            const labelBlock = pair.selectionBlock(labelIndex, labelEntry.chunk, blockNum);
            if (adjBlock === null || labelBlock === null) { continue; }
            for (const ordinal of adjBlock.sharedOrdinals(labelBlock)) {
              if (curOrd !== null && ordinalPrecedes(ordinal, curOrd)) { continue; }
              const page = await readAddressPage(this.#cone, this.#basis, ordinal, addresses, charge);
              if (page instanceof ReadBudgetExhausted) { return { emitted, end: new ReadBudgetStop(resume) }; }
              const owners = ConeSelectionMembership.incidentOwners(page, ordinal, adjIndex).filter((k) => decodeEdgeKey(k).label === label);
              const firstOwner = curOrd !== null && ordinal.equals(curOrd) ? curOwner : 0;
              for (let owner = firstOwner; owner < owners.length; owner += 1) {
                const edgeKey = owners[owner];
                if (edgeKey === undefined) { continue; }
                if (emitted === room) { return { emitted, end: { expanding: from.expanding, direction, labelPos, ordinal, owner } }; }
                const ends = decodeEdgeKey(edgeKey);
                if (!rule.reads(direction, ends)) { resume = { expanding: from.expanding, direction, labelPos, ordinal, owner: owner + 1 }; continue; }
                if (!charge('edge', 1)) { return { emitted, end: new ReadBudgetStop(resume) }; }
                const edge = ConeSelectionMembership.requireEdge(await this.#cone.reader.records(this.#basis.root, [ConeRecordKey.forEdge(edgeKey)]), edgeKey, adjIndex);
                if (!firstMember(edge, ordinal) || !edge.isAlive()) { resume = { expanding: from.expanding, direction, labelPos, ordinal, owner: owner + 1 }; continue; }
                const other = direction === 'out' ? ends.to : ends.from;
                const others = other === subject ? [] : [other];
                if (!charge('node', others.length)) { return { emitted, end: new ReadBudgetStop(resume) }; }
                const nodes = await this.#cone.reader.records(this.#basis.root, others.map((id) => ConeRecordKey.forNode(id)));
                if (!edgeVisible(hydrateConeState([node, ...others.map((id) => nodes.node(id))], [edge]), edge.edgeKey)) {
                  resume = { expanding: from.expanding, direction, labelPos, ordinal, owner: owner + 1 };
                  continue;
                }
                const lifecycle = ConePluralityReader.edge(edge);
                const reading = rule.reading(ends, lifecycle === null ? [] : [lifecycle]);
                if (!meter.charge(rule.retains(reading))) { return { emitted, end: new ReadBudgetStop(resume) }; }
                rule.reached(reading);
                emitted += 1;
                resume = { expanding: from.expanding, direction, labelPos, ordinal, owner: owner + 1 };
                yield reading;
              }
            }
          }
        }
      }
    }
    return { emitted, end: null };
  }
}

async function runModelB(fixture: FoldedFixture, scope: HiddenScope, pageSize: number, budgetRecords: number): Promise<RunOutcome> {
  const config = configOf(scope);
  const { store, lane } = forkLane(fixture);
  const aperture = questionAperture(config);
  const asked = new TraversalQuestion(aperture, PageSize.of(pageSize));
  const sessions = new ReadPageSessions();
  const budget = ReadBudget.of({ records: budgetRecords, bytes: DEFAULT_BYTE_BUDGET, work: 1 });
  const request = traversalRequest(asked, fixture.capture.identity);
  const receipts = new ObservationReceipts(request);
  const firstSession = config.labels !== null
    ? new PagerSession({ request, budget, spent: ReadAccounting.NONE, cursor: START_INTERSECTION, pager: new BitmapIntersectionTraversalPager({ cone: lane, basis: fixture.basis, aperture }) })
    : new PagerSession({ request, budget, spent: ReadAccounting.NONE, cursor: TraversalCursor.START, pager: new ConeTraversalPager({ cone: lane, basis: fixture.basis, aperture }) });
  const pages: PageTrace[] = [];
  let continuation: PageContinuation | null = null;
  for (let step = 0; step < 4; step += 1) {
    const session = continuation === null ? firstSession : sessions.take(continuation);
    if (session instanceof ReadPageRefusal) { throw new TypeError(`Unexpected Model B refusal: ${session.cause}`); }
    const { readings, receipt } = await drainObservation(new OpticObservation(session.execution({ pageSize: asked.pageSize, grant: budget, sessions, receipt: receipts, reportDefect: () => undefined })));
    pages.push(toPageTrace(readings, receipt));
    continuation = continuationOf(receipt);
    if (continuation === null) { break; }
  }
  return { pages, physicalReads: store.recordReads };
}

// ─── Model C: Selected Design — Authorization-aligned selection + Dual-Meter Accounting ───

class PhysicalGuardExceededError extends Error {
  constructor() { super('traversal-physical-guard-exceeded'); }
}

class PhysicalReadGuard {
  readonly maxRecords: number;
  readonly counts: Record<PhysicalKind, number> = { node: 0, directoryHead: 0, directoryLeaf: 0, bitmapBlock: 0, addressPage: 0, edge: 0 };
  constructor(maxRecords: number) { this.maxRecords = maxRecords; }
  get total(): number {
    return this.counts.node + this.counts.directoryHead + this.counts.directoryLeaf + this.counts.bitmapBlock + this.counts.addressPage + this.counts.edge;
  }
  charge(kind: PhysicalKind, amount: number): boolean {
    if (this.total + amount > this.maxRecords) { throw new PhysicalGuardExceededError(); }
    this.counts[kind] += amount;
    return true;
  }
}

type CanonicalCursor = { readonly expanding: number; readonly direction: ConeDirection | null; readonly afterEdgeKey: string | null };
const START_CANONICAL: CanonicalCursor = Object.freeze({ expanding: 0, direction: null, afterEdgeKey: null });

class DualMeterTraversalPager extends ReadPager<CanonicalCursor> {
  readonly #cone: ConeLaneBasis;
  readonly #basis: ConeBasis;
  readonly #aperture: TraversalAperture;
  readonly #guard: PhysicalReadGuard;
  readonly #visits = new TraversalVisits();
  constructor(scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly aperture: TraversalAperture; readonly guard: PhysicalReadGuard }) { super(); this.#cone = scope.cone; this.#basis = scope.basis; this.#aperture = scope.aperture; this.#guard = scope.guard; Object.freeze(this); }

  async *page(from: CanonicalCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, PageEnd<CanonicalCursor>, undefined> {
    if (this.#visits.size === 0 && this.#aperture.maxDepth > 0) {
      if (!meter.charge(1)) { return new ReadBudgetStop(from); }
      this.#visits.add(this.#aperture.origin, 0);
    }
    let emitted = 0;
    for (let index = from.expanding, visit = this.#visits.at(index); visit !== null; index += 1, visit = this.#visits.at(index)) {
      const rule = new TraversalRule({ aperture: this.#aperture, visits: this.#visits, node: visit.node, depth: visit.depth, index });
      const startDir = index === from.expanding && from.direction !== null ? from.direction : rule.walks[0];
      for (const direction of rule.walks.slice(rule.walks.indexOf(startDir))) {
        let afterEdgeKey = index === from.expanding && direction === from.direction ? from.afterEdgeKey : null;
        const visible = await this.#canonicalVisibleEdges(visit.node, direction, rule);
        for (const item of visible) {
          if (afterEdgeKey !== null && compareStrings(item.edgeKey, afterEdgeKey) <= 0) { continue; }
          if (emitted === size) { return { expanding: index, direction, afterEdgeKey }; }
          if (!meter.charge(1 + rule.retains(item.reading)) || !meter.chargeBytes(edgeReadingByteSize(item.reading))) {
            return new ReadBudgetStop({ expanding: index, direction, afterEdgeKey });
          }
          rule.reached(item.reading);
          emitted += 1;
          afterEdgeKey = item.edgeKey;
          yield item.reading;
        }
      }
    }
    return CompleteCoverage.INSTANCE;
  }

  async #canonicalVisibleEdges(subject: string, direction: ConeDirection, rule: TraversalRule): Promise<readonly { readonly edgeKey: string; readonly reading: OpticEdgeReading }[]> {
    const charge: PhysicalCharge = (kind, count) => this.#guard.charge(kind, count);
    charge('node', 1);
    const node = await this.#cone.reader.node(this.#basis.root, subject);
    if (!node.isAlive()) { return []; }
    const adjIndex = SelectionIndex.adjacency(direction, subject);
    charge('directoryHead', 2);
    const adjHead = await readDirectoryHead(this.#cone, this.#basis, adjIndex);
    if (adjHead === null) { return []; }
    const candidates = await this.#collectCandidates(adjHead, adjIndex, new Map(), charge);
    const seen = new Set<string>();
    const results: { readonly edgeKey: string; readonly reading: OpticEdgeReading }[] = [];
    for (const { ordinal, edgeKey } of candidates) {
      const ends = decodeEdgeKey(edgeKey);
      if (seen.has(edgeKey) || !rule.reads(direction, ends)) { continue; }
      charge('edge', 1);
      const edge = ConeSelectionMembership.requireEdge(await this.#cone.reader.records(this.#basis.root, [ConeRecordKey.forEdge(edgeKey)]), edgeKey, adjIndex);
      if (!firstMember(edge, ordinal) || !edge.isAlive()) { continue; }
      const other = direction === 'out' ? ends.to : ends.from;
      const others = other === subject ? [] : [other];
      charge('node', others.length);
      const nodes = await this.#cone.reader.records(this.#basis.root, others.map((id) => ConeRecordKey.forNode(id)));
      if (!edgeVisible(hydrateConeState([node, ...others.map((id) => nodes.node(id))], [edge]), edge.edgeKey)) { continue; }
      seen.add(edgeKey);
      const lifecycle = ConePluralityReader.edge(edge);
      results.push({ edgeKey, reading: rule.reading(ends, lifecycle === null ? [] : [lifecycle]) });
    }
    return results.sort((left, right) => compareStrings(left.edgeKey, right.edgeKey));
  }

  async #collectCandidates(adjHead: ConeSelectionDirectoryRecord, adjIndex: SelectionIndex, addresses: Map<string, OrdinalAddressPage>, charge: PhysicalCharge): Promise<readonly { readonly ordinal: GraphOrdinal; readonly edgeKey: string }[]> {
    const out: { readonly ordinal: GraphOrdinal; readonly edgeKey: string }[] = [];
    const labels = this.#aperture.labels.labels;
    if (labels === null) {
      const entries = await readDirectoryEntries(this.#cone, this.#basis, adjHead, charge);
      if (entries instanceof ReadBudgetExhausted) { return out; }
      for (const entry of entries) {
        for (const blockNum of entry.blocks()) {
          const empty = OrdinalBitmapBlock.empty(adjIndex, entry.chunk, blockNum);
          charge('bitmapBlock', 1);
          const snap = await this.#cone.reader.records(this.#basis.root, [empty.key()]);
          for (const ordinal of ConeSelectionMembership.members(snap, empty)) {
            const page = await readAddressPage(this.#cone, this.#basis, ordinal, addresses, charge);
            if (page instanceof ReadBudgetExhausted) { return out; }
            for (const edgeKey of ConeSelectionMembership.incidentOwners(page, ordinal, adjIndex)) { out.push({ ordinal, edgeKey }); }
          }
        }
      }
      return out;
    }
    const adjNodes = new Map<string, ConeSelectionDirectoryRecord>();
    for (const label of labels) {
      const labelIndex = SelectionIndex.label(label);
      charge('directoryHead', 2);
      const labelHead = await readDirectoryHead(this.#cone, this.#basis, labelIndex);
      if (labelHead === null) { continue; }
      const labelEntries = await readDirectoryEntries(this.#cone, this.#basis, labelHead, charge);
      if (labelEntries instanceof ReadBudgetExhausted) { return out; }
      for (const labelEntry of labelEntries) {
        const adjEntry = await lookupDirectoryEntry(this.#cone, this.#basis, adjHead, adjNodes, labelEntry, charge);
        if (adjEntry === null || adjEntry instanceof ReadBudgetExhausted) { continue; }
        for (const blockNum of bitsOfMask(adjEntry.liveBlocks & labelEntry.liveBlocks)) {
        const adjEmpty = OrdinalBitmapBlock.empty(adjIndex, labelEntry.chunk, blockNum);
        const labelEmpty = OrdinalBitmapBlock.empty(labelIndex, labelEntry.chunk, blockNum);
        charge('bitmapBlock', 2);
        const pair = await this.#cone.reader.records(this.#basis.root, [adjEmpty.key(), labelEmpty.key()]);
        const [adjBlock, labelBlock] = [pair.selectionBlock(adjIndex, labelEntry.chunk, blockNum), pair.selectionBlock(labelIndex, labelEntry.chunk, blockNum)];
        if (adjBlock === null || labelBlock === null) { continue; }
        for (const ordinal of adjBlock.sharedOrdinals(labelBlock)) {
          const page = await readAddressPage(this.#cone, this.#basis, ordinal, addresses, charge);
          if (page instanceof ReadBudgetExhausted) { return out; }
          for (const edgeKey of ConeSelectionMembership.incidentOwners(page, ordinal, adjIndex)) {
            if (decodeEdgeKey(edgeKey).label === label) { out.push({ ordinal, edgeKey }); }
          }
        }
        }
      }
    }
    return out;
  }
}

class ModelCExecutor {
  readonly #lane: ConeLaneBasis;
  readonly #basis: ConeBasis;
  readonly #capture: CapturedConeBasis;
  readonly #access: WarpAccessPort;
  readonly #sessions = new ReadPageSessions();
  readonly guard: PhysicalReadGuard;

  constructor(fields: { readonly lane: ConeLaneBasis; readonly basis: ConeBasis; readonly capture: CapturedConeBasis; readonly access: WarpAccessPort; readonly maxPhysicalRecords?: number }) {
    this.#lane = fields.lane; this.#basis = fields.basis; this.#capture = fields.capture; this.#access = fields.access;
    this.guard = new PhysicalReadGuard(fields.maxPhysicalRecords ?? 100_000);
  }

  async read(asked: TraversalQuestion, continuation: PageContinuation | null = null): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
    const request = traversalRequest(asked, this.#capture.identity);
    const receipts = new ObservationReceipts(request);
    const resumed = continuation === null ? null : this.#sessions.take(continuation);
    if (resumed instanceof ReadPageRefusal) { return { readings: [], receipt: receipts.refused(resumed.cause, resumed.spent) }; }
    if (resumed !== null && !resumed.binds(request)) { return { readings: [], receipt: receipts.refused('continuation-binding-mismatch', resumed.spent) }; }
    const decision = await this.#access.authorizeRead(request);
    if (decision instanceof WarpAccessDenied) { return { readings: [], receipt: receipts.refused(`access-denied: ${decision.cause}`, resumed?.spent ?? null) }; }
    if (!(decision instanceof WarpTraversalReadGrant) || new EffectiveAperture(asked.aperture, decision.aperture).evaluable() === null) {
      return { readings: [], receipt: receipts.refused('access-denied: the grant authorizes less than the requested traversal aperture', resumed?.spent ?? null) };
    }
    const session = resumed ?? new PagerSession({
      request, budget: decision.budget, spent: ReadAccounting.NONE, cursor: START_CANONICAL,
      pager: new DualMeterTraversalPager({ cone: this.#lane, basis: this.#basis, aperture: asked.aperture, guard: this.guard }),
    });
    const execution = session.execution({ pageSize: asked.pageSize, grant: decision.budget, sessions: this.#sessions, receipt: receipts, reportDefect: () => undefined });
    const readings: OpticEdgeReading[] = [];
    const observation = new OpticObservation(execution);
    try {
      for await (const reading of observation) {
        if (reading instanceof OpticEdgeReading) { readings.push(reading); }
      }
      return { readings, receipt: await observation.receipt };
    } catch (error) {
      if (error instanceof PhysicalGuardExceededError) {
        return { readings, receipt: execution.failed(error.message) };
      }
      throw error;
    }
  }
}

async function runModelC(fixture: FoldedFixture, scope: HiddenScope, pageSize: number, budgetRecords: number): Promise<RunOutcome> {
  const config = configOf(scope);
  const { store, lane } = forkLane(fixture);
  const aperture = questionAperture(config);
  const executor = new ModelCExecutor({ lane, basis: fixture.basis, capture: fixture.capture, access: new FixedGrantAccess([aperture], budgetRecords) });
  const asked = new TraversalQuestion(aperture, PageSize.of(pageSize));
  const pages: PageTrace[] = [];
  let continuation: PageContinuation | null = null;
  for (let step = 0; step < 4; step += 1) {
    const { readings, receipt } = await executor.read(asked, continuation);
    pages.push(toPageTrace(readings, receipt));
    continuation = continuationOf(receipt);
    if (continuation === null) { break; }
  }
  expect(executor.guard.total).toBe(store.recordReads);
  return { pages, physicalReads: store.recordReads };
}

// ─── Differential experiment harness ───

type ModelRunner = (fixture: FoldedFixture, scope: HiddenScope, pageSize: number, budgetRecords: number) => Promise<RunOutcome>;

async function runMatrix(modelTag: string, runner: ModelRunner, scopes: readonly HiddenScope[] = SCOPE_CONFIGS.map(({ scope }) => scope)): Promise<readonly MeasurementRow[]> {
  const rows: MeasurementRow[] = [];
  for (const scope of scopes) {
    for (const schedule of SCHEDULES) {
      const zeroFixture = await fixtureOf(scope, schedule, 0);
      for (const pageSize of PAGE_SIZES) {
        const rStar = (await runner(zeroFixture, scope, pageSize, 10_000)).pages.at(-1)?.aggregateRecords ?? 0;
        const budgets: readonly { readonly label: 'R*-1' | 'R*' | 'R*+1'; readonly records: number }[] = [
          { label: 'R*-1', records: rStar - 1 },
          { label: 'R*', records: rStar },
          { label: 'R*+1', records: rStar + 1 },
        ];
        for (const { label, records } of budgets) {
          const baselineRun = await runner(zeroFixture, scope, pageSize, records);
          const baselineSignature = canonicalStringify(baselineRun.pages);
          for (const hidden of HIDDEN_COUNTS) {
            const fixture = await fixtureOf(scope, schedule, hidden);
            const run = hidden === 0 ? baselineRun : await runner(fixture, scope, pageSize, records);
            const last = run.pages.at(-1);
            rows.push({
              scope, schedule, hidden, pageSize, budgetLabel: label, budgetRecords: records,
              terminalStatus: last?.status ?? 'none', pageCount: run.pages.length,
              aggregateRecords: last?.aggregateRecords ?? 0, aggregateBytes: last?.aggregateBytes ?? 0,
              physicalReads: run.physicalReads, matchesBaseline: canonicalStringify(run.pages) === baselineSignature,
            });
          }
        }
      }
    }
  }
  const unbounded: Array<{ readonly scope: HiddenScope; readonly schedule: WriterSchedule; readonly hidden: number; readonly records: number; readonly bytes: number; readonly physicalReads: number }> = [];
  for (const scope of scopes) {
    for (const schedule of SCHEDULES) {
      for (const hidden of HIDDEN_COUNTS) {
        const run = await runner(await fixtureOf(scope, schedule, hidden), scope, 2, 10_000);
        const last = run.pages.at(-1);
        unbounded.push({ scope, schedule, hidden, records: last?.aggregateRecords ?? 0, bytes: last?.aggregateBytes ?? 0, physicalReads: run.physicalReads });
      }
    }
  }
  console.info(`${modelTag} ${JSON.stringify({ totalRows: rows.length, mismatches: rows.filter((r) => !r.matchesBaseline).length, unbounded, rows })}`);
  return rows;
}

describe('#1436 traversal noninterference design spike', () => {
  it('verifies the 3000-edge distinct-writer fixture crosses a real SelectionDirectory leaf split on out/a', async () => {
    const labelSplit = await fixtureOf('label', 'distinct', 3000);
    const baseline = await fixtureOf('label', 'distinct', 0);

    expect(baseline.hasOutADirectoryRoot).toBe(false);
    expect(labelSplit.hasOutADirectoryRoot).toBe(true);
  });

  // One test for each scope: the whole matrix took 51 of its 60 seconds on a slow CI runner (#1662).
  it.each(SCOPE_CONFIGS)('Model A, the shipped executor, leaked before #1437 and now matches its baseline in every row: $scope', async ({ scope }) => {
    // The spike measured the shipped pager as Model A, and it leaked. #1437 replaced that pager, so this matrix now witnesses the fix.
    const rows = await runMatrix('SPIKE_1436_MODEL_A', runModelA, [scope]);

    expect(rows).toHaveLength(2 * 2 * 3 * 5);
    expect(rows.filter((r) => !r.matchesBaseline)).toEqual([]);
  });

  it('Model B eliminates distinct-writer hidden-label scans up to N=1050 but leaks on leaf splits and same-writer interleaving', async () => {
    const rows = await runMatrix('SPIKE_1436_MODEL_B', runModelB);

    const distinctLabelNoSplit = rows.filter((r) => r.scope === 'label' && r.schedule === 'distinct' && (r.hidden === 1 || r.hidden === 260 || r.hidden === 1050));
    const distinctLabelLeafSplit = rows.filter((r) => r.scope === 'label' && r.schedule === 'distinct' && r.hidden === 3000 && r.budgetLabel === 'R*');
    // Model B's own label pager still leaks. Its other scopes use the shipped pager, which #1437 replaced: they match now.
    const interleaved = rows.filter((r) => r.schedule === 'interleaved' && (r.hidden === 260 || r.hidden === 1050 || r.hidden === 3000) && r.budgetLabel === 'R*');
    const interleavedCrossings = interleaved.filter((r) => r.scope === 'label');
    const interleavedShipped = interleaved.filter((r) => r.scope !== 'label');

    expect(distinctLabelNoSplit.every((r) => r.matchesBaseline)).toBe(true);
    expect(distinctLabelLeafSplit.every((r) => !r.matchesBaseline)).toBe(true);
    expect(interleavedCrossings.every((r) => !r.matchesBaseline)).toBe(true);
    expect(interleavedShipped.filter((r) => !r.matchesBaseline)).toEqual([]);
  });

  it('Model C achieves 100% public-trace invariance across all 4 scopes, writer schedules, page sizes, and threshold budgets', async () => {
    const rows = await runMatrix('SPIKE_1436_MODEL_C', runModelC);

    expect(rows).toHaveLength(4 * 2 * 2 * 3 * 5);
    expect(rows.every((r) => r.matchesBaseline)).toBe(true);
    expect(rows.filter((r) => r.budgetLabel === 'R*-1').every((r) => r.terminalStatus === 'budget-exhausted')).toBe(true);
    expect(rows.filter((r) => r.budgetLabel === 'R*').every((r) => r.terminalStatus === 'completed' && r.aggregateRecords === 3)).toBe(true);
    expect(rows.filter((r) => r.budgetLabel === 'R*+1').every((r) => r.terminalStatus === 'completed' && r.aggregateRecords === 3)).toBe(true);
  });

  it('Model C preserves captured-basis resume, grant narrowing, multi-hop queuing, and internal physical DoS guard', async () => {
    const baseFixture = await fixtureOf('label', 'interleaved', 1050);
    const { store, lane } = forkLane(baseFixture);
    const fullAperture = questionAperture(configOf('label'), 1);
    const access = new FixedGrantAccess([fullAperture, TraversalAperture.of({ origin: 'a', maxDepth: 0, direction: TraversalDirection.OUT, labels: ['links'] })], 10);
    const executor = new ModelCExecutor({ lane, basis: baseFixture.basis, capture: baseFixture.capture, access });
    const asked = new TraversalQuestion(fullAperture, PageSize.of(1));

    const first = await executor.read(asked);
    const nextToken = continuationOf(first.receipt);
    expect(nextToken).not.toBeNull();
    const refused = await executor.read(asked, nextToken);

    expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(refused.receipt.aggregate).toEqual(first.receipt.aggregate);
    expect(access.asked[1]?.revision).toBe(access.asked[0]?.revision);
    expect(executor.guard.total).toBe(store.recordReads);

    const depth2Aperture = TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.OUT });
    const depth2Fixture = await fixtureOf('depth', 'interleaved', 1);
    const depth2Lane = forkLane(depth2Fixture);
    const depth2Exec = new ModelCExecutor({ lane: depth2Lane.lane, basis: depth2Fixture.basis, capture: depth2Fixture.capture, access: new FixedGrantAccess([depth2Aperture], 10) });
    const depth2Result = await depth2Exec.read(new TraversalQuestion(depth2Aperture, PageSize.of(10)));
    // 1 origin + (1 edge + 1 queued node b) + (1 edge + 1 queued node c) + 1 depth-2 edge (b->d) = 6 logical records.
    expect(depth2Result.readings.map((r) => `${r.from}>${r.to}@${String(r.depth)}`)).toEqual(['a>b@1', 'a>c@1', 'b>d@2']);
    expect(depth2Result.receipt.records).toBe(6);
    expect(depth2Exec.guard.total).toBe(depth2Lane.store.recordReads);

    const guardedLane = forkLane(baseFixture);
    const tightGuard = new ModelCExecutor({ lane: guardedLane.lane, basis: baseFixture.basis, capture: baseFixture.capture, access: new FixedGrantAccess([fullAperture], 100), maxPhysicalRecords: 3 });
    const operationalFailure = await tightGuard.read(asked);
    expect(operationalFailure.readings).toEqual([]);
    expect(operationalFailure.receipt.status).toBe('failed');
    expect(operationalFailure.receipt.records).toBe(1);
    expect(operationalFailure.receipt.bytes).toBe(0);
    expect(operationalFailure.receipt.aggregate).toEqual(ReadAccounting.NONE.withPage({ records: 1, bytes: 0 }));

    const midPageLane = forkLane(depth2Fixture);
    const midPageGuard = new ModelCExecutor({ lane: midPageLane.lane, basis: depth2Fixture.basis, capture: depth2Fixture.capture, access: new FixedGrantAccess([depth2Aperture], 10), maxPhysicalRecords: 9 });
    const midPageFailure = await midPageGuard.read(new TraversalQuestion(depth2Aperture, PageSize.of(10)));
    expect(midPageFailure.readings.map((r) => `${r.from}>${r.to}@${String(r.depth)}`)).toEqual(['a>b@1', 'a>c@1']);
    expect(midPageFailure.receipt.status).toBe('failed');
    expect(midPageFailure.receipt.records).toBe(5);
    expect(midPageFailure.receipt.bytes).toBe(124);
    expect(midPageFailure.receipt.aggregate).toEqual(ReadAccounting.NONE.withPage({ records: 5, bytes: 124 }));
    expect(midPageGuard.guard.total).toBe(midPageLane.store.recordReads);
  });
});
