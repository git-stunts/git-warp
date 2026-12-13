import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import ObserverIdentity from '../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../src/domain/api/Purpose.ts';
import ReadBudget from '../../src/domain/api/ReadBudget.ts';
import StructuralObserver from '../../src/domain/api/StructuralObserver.ts';
import WarpReadRequest from '../../src/domain/api/WarpReadRequest.ts';
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import MeteredAdmissionInventory from '../../src/domain/entity/MeteredAdmissionInventory.ts';
import ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReader from '../../src/domain/services/cone/ConeReader.ts';
import ConeRecoveryObstruction from '../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterDivergedObstruction from '../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../src/domain/services/cone/ConeWriterPatches.ts';
import FrontierRelativeRecoverySpike from '../../src/domain/services/cone/recovery/FrontierRelativeRecoverySpike.ts';
import ObservationReceipts from '../../src/domain/services/read/ObservationReceipts.ts';
import ReadBudgetStop from '../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../src/domain/services/read/ReadMeter.ts';
import StructuralFoldExecution from '../../src/domain/services/read/StructuralFoldExecution.ts';
import EntityAdmissionBoundary from '../../src/domain/types/EntityAdmissionBoundary.ts';
import EntityAdmissionOrigin from '../../src/domain/types/EntityAdmissionOrigin.ts';
import ObservedWriteFrontier from '../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../src/domain/types/Patch.ts';
import type { PropValue } from '../../src/domain/types/PropValue.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import type { EventId } from '../../src/domain/utils/EventId.ts';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import { compareStrings } from '../../src/domain/utils/StringComparison.ts';
import { CborPatchJournalAdapter } from '../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConePatchFeedAdapter from '../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import SubstrateVersionGate from '../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';
import ConePatchFeedPort from '../../src/ports/ConePatchFeedPort.ts';
import SeededRandomPort from './SeededRandomPort.ts';

export const SPIKE_LANE = 'spike';

/** Counting ConePatchFeedPort wrapper that records exact decode and recovery telemetry. */
export class CountingConePatchFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  patchesDecoded = 0;
  rangesListed = 0;
  patchAtCalls = 0;
  readonly writersQueried: string[] = [];

  constructor(inner: ConePatchFeedPort) {
    super();
    this.#inner = inner;
  }

  resetCounts(): void {
    this.patchesDecoded = 0;
    this.rangesListed = 0;
    this.patchAtCalls = 0;
    this.writersQueried.length = 0;
  }

  override async writerTips(lane: string): Promise<ReadonlyMap<string, string>> {
    return await this.#inner.writerTips(lane);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    this.patchAtCalls += 1;
    return await this.#inner.patchAt(lane, event);
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: { readonly fromSha: string | null; readonly toSha: string },
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    this.rangesListed += 1;
    this.writersQueried.push(writerId);
    const result = await this.#inner.patchesAfter(lane, writerId, range);
    if (result instanceof ConeWriterPatches) {
      this.patchesDecoded += result.entries.length;
    }
    return result;
  }
}

export type SpikeRepository = Readonly<{
  readonly directory: string;
  readonly lane: string;
  readonly plumbing: Plumbing;
  readonly history: GitTimelineHistoryAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly rawFeed: GitConePatchFeedAdapter;
  readonly feed: CountingConePatchFeed;
  readonly reader: ConeReader;
  readonly recovery: FrontierRelativeRecoverySpike;
  readonly close: () => Promise<void>;
}>;

const openRepos: SpikeRepository[] = [];

/** Closes and removes all disposable spike repositories created in the current test. */
export async function disposeSpikeRepos(): Promise<void> {
  const repos = openRepos.splice(0);
  for (const repo of repos) {
    await repo.close();
  }
}

/** Runs ordinary cross-platform git plumbing in `cwd`. */
export function gitCmd(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

/** Creates a disposable real Git repository wired to real cone adapters and the spike runner. */
export async function createSpikeRepo(lane = SPIKE_LANE): Promise<SpikeRepository> {
  const directory = await mkdtemp(join(tmpdir(), 'warp-spike-1435-'));
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  await plumbing.execute({ args: ['config', 'user.email', 'spike@example.invalid'] });
  await plumbing.execute({ args: ['config', 'user.name', 'Spike 1435'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  await new SubstrateVersionGate(history, DEFAULT_COMMIT_MESSAGE_CODEC).ensure(lane);
  const cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
  const journal = new CborPatchJournalAdapter({
    assetStorage: new GitCasAssetStorageAdapter({ cas }),
    cas,
    codec,
    commitReader: history,
    graph: lane,
  });
  const store = new GitConeRecordStoreAdapter({ history, codec, random: new SeededRandomPort() });
  const rawFeed = new GitConePatchFeedAdapter({
    history,
    journal,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
  });
  const feed = new CountingConePatchFeed(rawFeed);
  const reader = new ConeReader(store);
  const pinDerivation = async (ref: string, revision: string): Promise<void> => {
    const existing = await history.readRef(ref);
    await history.compareAndSwapRef(ref, revision, existing);
  };
  const recovery = new FrontierRelativeRecoverySpike({ lane, store, feed, pinDerivation });
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) { return; }
    closed = true;
    try {
      await history.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  const repo: SpikeRepository = Object.freeze({
    directory,
    lane,
    plumbing,
    history,
    journal,
    store,
    rawFeed,
    feed,
    reader,
    recovery,
    close,
  });
  openRepos.push(repo);
  return repo;
}

/** Appends a real Git patch commit onto `refs/warp/<lane>/writers/<writer>` and returns its PatchEntry. */
export async function appendPatch(repo: SpikeRepository, patch: Patch): Promise<PatchEntry> {
  const targetRef = buildWriterRef(repo.lane, patch.writer);
  const head = await repo.history.readRef(targetRef);
  const published = await repo.journal.appendPatch({
    patch,
    graph: repo.lane,
    writer: patch.writer,
    targetRef,
    expectedHead: head,
    parent: head,
    attachments: [],
  });
  return new PatchEntry({ sha: published.sha, patch });
}

/** Builds an observed write frontier from previously appended PatchEntry items. */
export function observedFrom(lane: string, entries: readonly PatchEntry[]): ObservedWriteFrontier {
  return new ObservedWriteFrontier(
    lane,
    entries.map((entry) => new ObservedWriterHead(entry.patch.writer, entry.sha, entry.patch.lamport)),
  );
}

/** Builds a valid entity-admission patch (NodeAdd + NodePropSet entries + EntityAdmissionBoundary). */
export function entityAdmissionPatch(options: {
  readonly writer: string;
  readonly lamport: number;
  readonly dotCounter: number;
  readonly subject: string;
  readonly properties?: Readonly<Record<string, PropValue>>;
  readonly observedFrontier?: ObservedWriteFrontier;
}): Patch {
  const properties = options.properties ?? { title: options.subject };
  const entries = Object.entries(properties);
  const ops: PatchOp[] = [
    new NodeAdd(options.subject, new Dot(options.writer, options.dotCounter)),
    ...entries.map(([key, value]) => new NodePropSet(options.subject, key, value)),
  ];
  return new Patch({
    writer: options.writer,
    lamport: options.lamport,
    context: {},
    ops,
    entityAdmissions: [
      new EntityAdmissionBoundary({
        operationIndex: 0,
        operationCount: ops.length,
        origin: EntityAdmissionOrigin.suppliedSubject(),
      }),
    ],
    ...(options.observedFrontier === undefined ? {} : { observedFrontier: options.observedFrontier }),
  });
}

/** Reads every admitted entity subject from `basis` through MeteredAdmissionInventory (`entities()`). */
export async function listAdmittedEntities(repo: SpikeRepository, basis: ConeBasis): Promise<readonly string[]> {
  const inventory = new MeteredAdmissionInventory(repo.reader, basis);
  const meter = new ReadMeter(10_000, 1024 * 1024);
  const subjects: string[] = [];
  for (;;) {
    const next = await inventory.next(meter);
    if (next === null) { break; }
    if (next instanceof ReadBudgetStop) {
      throw new Error('Unexpected budget stop while listing spike entities');
    }
    subjects.push(next.subject);
  }
  return subjects.sort(compareStrings);
}

/** Runs `StructuralObserver.fold({ match: '*' })` over `basis` and returns sorted live subjects and edge keys. */
export async function foldWildcardSubjects(
  repo: SpikeRepository,
  basis: ConeBasis,
): Promise<{ readonly subjects: readonly string[]; readonly edges: readonly string[] }> {
  const purpose = Purpose.of('spike', 'verify', 1);
  const observer = StructuralObserver.fold<{ readonly subjects: string[]; readonly edges: string[] }>({
    id: 'spike-wildcard',
    purpose,
    version: 1,
    match: '*',
    distinctions: [],
    initial: () => ({ subjects: [], edges: [] }),
    update: (memory, trace) => {
      if (trace.kind === 'node') {
        memory.subjects.push(trace.subject);
      } else {
        memory.edges.push(`${trace.from}>${trace.to}:${trace.label}`);
      }
      return memory;
    },
    emit: (memory) => ({
      subjects: [...memory.subjects].sort(compareStrings),
      edges: [...memory.edges].sort(compareStrings),
    }),
  });
  const budget = ReadBudget.of({ records: 10_000, bytes: 1024 * 1024, work: 10_000 });
  const request = new WarpReadRequest({
    graph: repo.lane,
    strandId: null,
    retention: null,
    observer: ObserverIdentity.of('person', 'spike-verifier'),
    purpose,
    question: observer.name,
    subject: null,
    key: null,
    projection: observer.plan,
    witnessScope: 'fold',
    budget,
  });
  const cone = ConeLaneBasis.ofLane({ lane: repo.lane, store: repo.store, feed: repo.feed });
  const execution = new StructuralFoldExecution({
    reportDefect: (error) => { throw error; },
    question: observer,
    cone,
    basis,
    receipt: new ObservationReceipts(request),
    budget,
  });
  let last: { readonly subjects: readonly string[]; readonly edges: readonly string[] } = { subjects: [], edges: [] };
  const stream = execution.readings(() => false);
  for (;;) {
    const step = await stream.next();
    if (step.done === true) {
      if (step.value.status !== 'completed') {
        throw new Error(`Wildcard structural fold ended with status ${step.value.status}`);
      }
      break;
    }
    const emitted = step.value.value;
    if (typeof emitted === 'object' && emitted !== null && 'subjects' in emitted && 'edges' in emitted) {
      const { subjects, edges } = emitted;
      if (Array.isArray(subjects) && Array.isArray(edges)) {
        last = {
          subjects: subjects.filter((item): item is string => typeof item === 'string'),
          edges: edges.filter((item): item is string => typeof item === 'string'),
        };
      }
    }
  }
  return last;
}
