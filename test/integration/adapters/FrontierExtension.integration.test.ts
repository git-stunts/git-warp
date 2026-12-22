import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeStoreUnavailableError from '../../../src/domain/errors/ConeStoreUnavailableError.ts';
import PersistenceError from '../../../src/domain/errors/PersistenceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConePluralityReader from '../../../src/domain/services/cone/ConePluralityReader.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeRecoveryObstruction from '../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import type ConeWriterDivergedObstruction from '../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../src/domain/services/cone/ConeWriterPatches.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import { Support } from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import FrontierDerivationService from '../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import { joinFrontiers } from '../../../src/domain/services/cone/recovery/FrontierDominance.ts';
import HistoricalPatchUnavailableObstruction, {
  E_HISTORICAL_PATCH_UNAVAILABLE,
} from '../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import RecoveryBudgetTracker from '../../../src/domain/services/cone/recovery/RecoveryBudgetTracker.ts';
import VerifiedDerivationRecord from '../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import ObservedWriteFrontier from '../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import { buildConeDerivationRef, buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import type { EventId } from '../../../src/domain/utils/EventId.ts';
import { LOCAL_REF_PREFIX } from '../../../src/domain/utils/LocalRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasAssetStorageAdapter from '../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConeDerivationPromoter from '../../../src/infrastructure/adapters/GitConeDerivationPromoter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import SubstrateVersionGate from '../../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import type CheckpointStorePort from '../../../src/ports/CheckpointStorePort.ts';
import ConePatchFeedPort, { type ConeNewestFirstWalk, type ConePatchRange, type ConePatchVisitRange } from '../../../src/ports/ConePatchFeedPort.ts';
import SeededRandomPort from '../../helpers/SeededRandomPort.ts';

const LANE = 'events';
const CASE_TIMEOUT_MS = 120_000;

class CountingConePatchFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  patchesDecoded = 0;
  patchAtCalls = 0;
  readonly writersQueried: string[] = [];

  constructor(inner: ConePatchFeedPort) {
    super();
    this.#inner = inner;
  }

  reset(): void {
    this.patchesDecoded = 0;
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
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    this.writersQueried.push(writerId);
    const result = await this.#inner.patchesAfter(lane, writerId, range);
    if (result instanceof ConeWriterPatches) {
      this.patchesDecoded += result.entries.length;
    }
    return result;
  }

  override async visitPatchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchVisitRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.writersQueried.push(writerId);
    return await this.#inner.visitPatchesAfter(lane, writerId, {
      ...range,
      visit: async (entry) => {
        this.patchesDecoded += 1;
        return await range.visit(entry);
      },
    });
  }

  override async visitNewestFirst(
    lane: string,
    writerId: string,
    walk: ConeNewestFirstWalk,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.writersQueried.push(writerId);
    return await this.#inner.visitNewestFirst(lane, writerId, {
      ...walk,
      visit: async (entry) => {
        this.patchesDecoded += 1;
        return await walk.visit(entry);
      },
    });
  }

  override async verifyAncestry(
    lane: string,
    writerId: string,
    range: { readonly fromSha: string; readonly toSha: string },
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.verifyAncestry(lane, writerId, range);
  }
}

class TamperedPatchAtFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  readonly #tamperWriter: string;

  constructor(inner: ConePatchFeedPort, tamperWriter: string) {
    super();
    this.#inner = inner;
    this.#tamperWriter = tamperWriter;
  }

  override writerTips(lane: string) { return this.#inner.writerTips(lane); }
  override patchesAfter(lane: string, writerId: string, range: ConePatchRange) {
    return this.#inner.patchesAfter(lane, writerId, range);
  }
  override visitPatchesAfter(lane: string, writerId: string, range: ConePatchVisitRange) {
    return this.#inner.visitPatchesAfter(lane, writerId, range);
  }
  override visitNewestFirst(lane: string, writerId: string, walk: ConeNewestFirstWalk) {
    return this.#inner.visitNewestFirst(lane, writerId, walk);
  }
  override verifyAncestry(lane: string, writerId: string, range: { readonly fromSha: string; readonly toSha: string }) {
    return this.#inner.verifyAncestry(lane, writerId, range);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    if (event.writerId === this.#tamperWriter) {
      return new PatchEntry({
        sha: event.patchSha,
        patch: new Patch({
          writer: event.writerId,
          lamport: event.lamport,
          context: {},
          ops: [new NodePropSet('task:hot', 'other-key', 'tampered')],
        }),
      });
    }
    return await this.#inner.patchAt(lane, event);
  }
}

type TestRepo = Readonly<{
  readonly directory: string;
  readonly history: GitTimelineHistoryAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly feed: CountingConePatchFeed;
  readonly reader: ConeReader;
  readonly derivation: FrontierDerivationService;
  readonly promoter: GitConeDerivationPromoter;
  readonly close: () => Promise<void>;
}>;

const openRepos: TestRepo[] = [];

async function disposeRepos(): Promise<void> {
  const results = await Promise.allSettled(openRepos.splice(0).map(async (repo) => await repo.close()));
  const rejections = results
    .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    .map((result) => result.reason);
  if (rejections.length === 1) {
    throw rejections[0];
  }
  if (rejections.length > 1) {
    throw new AggregateError(rejections, 'Failed to dispose one or more Slice 5 test repositories');
  }
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

function copyReachableObjects(sourceDir: string, targetDir: string, oids: readonly string[], omitOid?: string): void {
  const listed = execFileSync('git', ['rev-list', '--objects', ...oids], { cwd: sourceDir, encoding: 'utf8' });
  const filtered = omitOid === undefined
    ? listed
    : listed.split('\n').filter((line) => !line.startsWith(omitOid)).join('\n');
  const pack = execFileSync('git', ['pack-objects', '--stdout', '--quiet'], { cwd: sourceDir, input: filtered });
  execFileSync('git', ['unpack-objects', '-q'], { cwd: targetDir, input: pack });
}

async function createRepo(): Promise<TestRepo> {
  const directory = await mkdtemp(join(tmpdir(), 'warp-slice5-'));
  let history: GitTimelineHistoryAdapter | null = null;
  let cas: ReturnType<typeof ContentAddressableStore.createCbor> | null = null;
  try {
    const plumbing = await Plumbing.createDefault({ cwd: directory });
    await plumbing.execute({ args: ['init', '--quiet'] });
    await plumbing.execute({ args: ['config', 'user.email', 'slice5@example.invalid'] });
    await plumbing.execute({ args: ['config', 'user.name', 'Slice 5'] });
    history = new GitTimelineHistoryAdapter({ plumbing });
    await new SubstrateVersionGate(history, DEFAULT_COMMIT_MESSAGE_CODEC).ensure(LANE);
    cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
    const createdHistory = history;
    const createdCas = cas;
    const journal = new CborPatchJournalAdapter({
      assetStorage: new GitCasAssetStorageAdapter({ cas: createdCas }),
      cas: createdCas,
      codec,
      commitReader: createdHistory,
      graph: LANE,
    });
    const store = new GitConeRecordStoreAdapter({ history: createdHistory, codec, random: new SeededRandomPort() });
    const rawFeed = new GitConePatchFeedAdapter({ history: createdHistory, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
    const feed = new CountingConePatchFeed(rawFeed);
    const reader = new ConeReader(store);
    const derivation = new FrontierDerivationService({
      lane: LANE,
      store,
      feed,
      anchorDerivation: async (id, stored) => await store.anchorDerivation(LANE, id, stored),
    });
    const unusedCheckpoints: Pick<CheckpointStorePort, 'loadBasis'> = {
      loadBasis: () => Promise.reject(new Error('checkpoints unused in cone extension test')),
    };
    const promoter = new GitConeDerivationPromoter({
      history: createdHistory,
      store,
      checkpoints: unusedCheckpoints,
      publication: new GitBasisRefPublication(createdHistory),
    });
    let closed = false;
    const close = async (): Promise<void> => {
      if (closed) { return; }
      closed = true;
      try {
        await createdCas.close();
      } finally {
        try {
          await createdHistory.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    };
    const repo: TestRepo = Object.freeze({ directory, history: createdHistory, journal, store, feed, reader, derivation, promoter, close });
    openRepos.push(repo);
    return repo;
  } catch (setupError) {
    try { await cas?.close(); } catch { /* preserve original setup error */ }
    try { await history?.close(); } catch { /* preserve original setup error */ }
    try { await rm(directory, { recursive: true, force: true }); } catch { /* preserve original setup error */ }
    throw setupError;
  }
}

async function appendPatch(repo: TestRepo, patch: Patch): Promise<PatchEntry> {
  const targetRef = buildWriterRef(LANE, patch.writer);
  const head = await repo.history.readRef(targetRef);
  const published = await repo.journal.appendPatch({
    patch,
    graph: LANE,
    writer: patch.writer,
    targetRef,
    expectedHead: head,
    parent: head,
    attachments: [],
  });
  return new PatchEntry({ sha: published.sha, patch });
}

function observedFrom(entries: readonly PatchEntry[]): ObservedWriteFrontier {
  return new ObservedWriteFrontier(
    LANE,
    entries.map((entry) => new ObservedWriterHead(entry.patch.writer, entry.sha, entry.patch.lamport)),
  );
}

async function seedTwentyOneWriters(repo: TestRepo): Promise<Readonly<{
  readonly writes20: readonly PatchEntry[];
  readonly w20: PatchEntry;
  readonly f20: ReadonlyMap<string, string>;
  readonly f21: ReadonlyMap<string, string>;
}>> {
  const writes20: PatchEntry[] = [];
  for (let index = 0; index < 20; index += 1) {
    const writer = `w${String(index).padStart(2, '0')}`;
    const entry = await appendPatch(repo, new Patch({
      writer,
      lamport: 2,
      context: { [writer]: 1 },
      ops: [
        new NodeAdd('task:hot', new Dot(writer, 1)),
        new NodePropSet('task:hot', 'status', `val-${String(index).padStart(2, '0')}`),
      ],
    }));
    writes20.push(entry);
  }
  const f20 = new Map(writes20.map((entry) => [entry.patch.writer, entry.sha]));
  const top16 = writes20.slice(4);
  const w20 = await appendPatch(repo, new Patch({
    writer: 'w20',
    lamport: 10,
    context: {},
    ops: [new NodePropSet('task:hot', 'status', 'val-20-retires-top16')],
    observedFrontier: observedFrom(top16),
  }));
  const f21 = new Map([...f20, ['w20', w20.sha]]);
  return { writes20, w20, f20, f21 };
}

describe('Bounded incremental coverage extension and retention checks on real Git (#1483)', () => {
  afterEach(disposeRepos);

  it('extends H -> H_prime reading only uncovered writer deltas and matching fresh genesis root CID bit-for-bit', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:a', new Dot('alice', 1)), new NodePropSet('task:a', 'step', 1)],
    }));
    const a2 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodePropSet('task:a', 'step', 2)],
      observedFrontier: observedFrom([a1]),
    }));
    await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 },
      ops: [new NodeAdd('task:b', new Dot('bob', 1)), new NodePropSet('task:b', 'step', 1)],
    }));
    const f0 = await repo.feed.writerTips(LANE);

    repo.feed.reset();
    const h0 = await repo.derivation.verifyWitnessedFrontier({ frontier: f0, derivationId: 'h0' });
    expect(h0).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(h0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(repo.feed.patchesDecoded).toBe(3);

    const a3 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 1 },
      ops: [new NodePropSet('task:a', 'step', 3)],
      observedFrontier: observedFrom([a2]),
    }));
    await appendPatch(repo, new Patch({
      writer: 'dave', lamport: 4, context: { alice: 1, dave: 1 },
      ops: [new NodeAdd('task:d', new Dot('dave', 1)), new NodeRemove('task:a', ['alice:1'])],
      observedFrontier: observedFrom([a3]),
    }));
    const f1 = await repo.feed.writerTips(LANE);

    repo.feed.reset();
    const h1 = await repo.derivation.extendCoverage({ predecessor: h0, frontier: f1, derivationId: 'h1' });
    expect(h1).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(h1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    expect(repo.feed.patchesDecoded).toBe(2);
    expect(repo.feed.writersQueried).toEqual(['alice', 'dave']);
    expect(h1.derivation.predecessorRevision).toBe(h0.derivation.revision);
    expect(h1.derivation.patchesValidated).toBe(2);
    expect(h1.causalClosure.status).toBe('closed');
    expect(h1.dotMembership.status).toBe('verified');
    expect(Support.for(h1, f1).supportsCurrentRead).toBe(true);

    const fresh = await repo.derivation.verifyWitnessedFrontier({ frontier: f1 });
    expect(fresh).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(fresh instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(h1.derivation.root.revision()).toBe(fresh.derivation.root.revision());
    expect(h1.derivation.revision).toBe(fresh.derivation.revision);
  }, CASE_TIMEOUT_MS);

  it('enforces Exp 11 resurrection-read budget thresholds below/at/above completion and cumulative tracker bounds', async () => {
    const repo = await createRepo();
    const { f20, f21 } = await seedTwentyOneWriters(repo);
    const h20 = await repo.derivation.verifyWitnessedFrontier({ frontier: f20, derivationId: 'exp11-h20' });
    if (!(h20 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    const h20Ref = buildConeDerivationRef(LANE, 'exp11-h20');
    const h21FailRef = buildConeDerivationRef(LANE, 'exp11-h21-fail');

    // Immediately below threshold (3 < 4 resurrection reads): aborts before 4th patchAt and before anchoring, predecessor intact.
    repo.feed.reset();
    await expect(repo.derivation.extendCoverage({
      predecessor: h20,
      frontier: f21,
      derivationId: 'exp11-h21-fail',
      budget: { maxResurrectionReads: 3 },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 1, resurrectionReads: 4, totalPatchReads: 5 },
    });
    expect(repo.feed.patchAtCalls).toBe(3);
    expect(await repo.history.readRef(h21FailRef)).toBeNull();
    expect(await repo.history.readRef(h20Ref)).toBe(h20.derivation.revision);

    // At threshold (4) and above threshold (5): both complete with identical root CID to fresh derivation.
    const at4 = await repo.derivation.extendCoverage({
      predecessor: h20,
      frontier: f21,
      derivationId: 'exp11-h21-at4',
      budget: { maxResurrectionReads: 4 },
    });
    const at5 = await repo.derivation.extendCoverage({
      predecessor: h20,
      frontier: f21,
      budget: { maxResurrectionReads: 5 },
    });
    const fresh = await repo.derivation.verifyWitnessedFrontier({ frontier: f21 });
    if (!(at4 instanceof WitnessedFrontierDerivation) || !(at5 instanceof WitnessedFrontierDerivation) || !(fresh instanceof WitnessedFrontierDerivation)) {
      throw new Error('expected WitnessedFrontierDerivation');
    }
    expect(at4.derivation.root.revision()).toBe(fresh.derivation.root.revision());
    expect(at5.derivation.root.revision()).toBe(fresh.derivation.root.revision());
    expect(git(repo.directory, ['rev-parse', buildConeDerivationRef(LANE, 'exp11-h21-at4')])).toBe(at4.derivation.revision);

    // Cumulative multi-step tracker: 20 decodes + 1 decode + 4 resurrections = 25 total reads.
    const tight = new RecoveryBudgetTracker();
    const s1 = await repo.derivation.verifyWitnessedFrontier({ frontier: f20, budget: { maxTotalPatchReads: 24, tracker: tight } });
    if (!(s1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    await expect(repo.derivation.extendCoverage({
      predecessor: s1,
      frontier: f21,
      derivationId: 'exp11-h21-fail',
      budget: { maxTotalPatchReads: 24, tracker: tight },
    })).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(await repo.history.readRef(h21FailRef)).toBeNull();

    const sufficient = new RecoveryBudgetTracker();
    const ok1 = await repo.derivation.verifyWitnessedFrontier({ frontier: f20, budget: { maxTotalPatchReads: 25, tracker: sufficient } });
    if (!(ok1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const ok2 = await repo.derivation.extendCoverage({ predecessor: ok1, frontier: f21, budget: { maxTotalPatchReads: 25, tracker: sufficient } });
    expect(ok2).toBeInstanceOf(WitnessedFrontierDerivation);
    expect(sufficient.snapshot()).toEqual({ patchDecodes: 21, resurrectionReads: 4, totalPatchReads: 25 });
  }, CASE_TIMEOUT_MS);

  it('fails closed on Exp 12 missing/tampered historical resurrection patches and missing ConeDotPage blobs with predecessor intact', async () => {
    const src = await createRepo();
    const { writes20, w20, f20, f21 } = await seedTwentyOneWriters(src);
    const h20Src = await src.derivation.verifyWitnessedFrontier({ frontier: f20 });
    if (!(h20Src instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // 12a: Sparse Git repo with H_20 basis + w20 commit, omitting w00..w03 -> E_HISTORICAL_PATCH_UNAVAILABLE.
    const sparse = await createRepo();
    copyReachableObjects(src.directory, sparse.directory, [h20Src.derivation.revision, w20.sha]);
    await sparse.history.compareAndSwapRef(buildWriterRef(LANE, 'w20'), w20.sha, null);
    const h20Ref = buildConeDerivationRef(LANE, 'exp12-h20');
    const h21Ref = buildConeDerivationRef(LANE, 'exp12-h21');
    await sparse.history.compareAndSwapRef(h20Ref, h20Src.derivation.revision, null);
    const h20Sparse = new WitnessedFrontierDerivation({
      derivation: new VerifiedDerivationRecord({
        lane: LANE,
        derivationId: 'exp12-h20',
        derivationRef: h20Ref,
        stored: await sparse.store.readBasisAt(ConeBasisHead.forLane(LANE), h20Src.derivation.revision),
        admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
        derivationLaw: sparse.store.recordLayout().trim(),
        predecessorRevision: null,
        patchesValidated: 20,
      }),
      causalClosure: h20Src.causalClosure,
      dotMembership: h20Src.dotMembership,
    });

    const allMissing = await sparse.derivation.extendCoverage({ predecessor: h20Sparse, frontier: f21, derivationId: 'exp12-h21' });
    expect(allMissing).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    if (!(allMissing instanceof HistoricalPatchUnavailableObstruction)) { throw new Error('expected HistoricalPatchUnavailableObstruction'); }
    expect(allMissing.code).toBe(E_HISTORICAL_PATCH_UNAVAILABLE);
    expect(allMissing.reason).toBe('unavailable');
    expect(allMissing.event.writerId).toBe('w03');
    expect(await sparse.history.readRef(h21Ref)).toBeNull();
    expect(await sparse.history.readRef(h20Ref)).toBe(h20Sparse.derivation.revision);

    // Predecessor H_20 stays completely readable with intact winner, 15 siblings, overflow=4.
    const plurality = ConePluralityReader.register(await sparse.reader.node(h20Sparse.derivation.root, 'task:hot'), 'status');
    expect(plurality?.winner).toMatchObject({ writer: 'w19', value: 'val-19' });
    expect(plurality?.siblings).toHaveLength(15);
    expect(plurality?.overflow).toBe(4);

    // 12b: Partial availability (w02..w03 present, w00..w01 omitted) -> fails closed at w01 without truncation.
    const partial = await createRepo();
    const w02Sha = writes20[2]?.sha;
    const w03Sha = writes20[3]?.sha;
    if (w02Sha === undefined || w03Sha === undefined) { throw new Error('expected w02 and w03'); }
    copyReachableObjects(src.directory, partial.directory, [h20Src.derivation.revision, w20.sha, w02Sha, w03Sha]);
    await partial.history.compareAndSwapRef(buildWriterRef(LANE, 'w20'), w20.sha, null);
    const h20Partial = new WitnessedFrontierDerivation({
      derivation: new VerifiedDerivationRecord({
        lane: LANE,
        derivationId: null,
        derivationRef: null,
        stored: await partial.store.readBasisAt(ConeBasisHead.forLane(LANE), h20Src.derivation.revision),
        admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
        derivationLaw: partial.store.recordLayout().trim(),
        predecessorRevision: null,
        patchesValidated: 20,
      }),
      causalClosure: h20Src.causalClosure,
      dotMembership: h20Src.dotMembership,
    });
    const partialMissing = await partial.derivation.extendCoverage({ predecessor: h20Partial, frontier: f21, derivationId: 'exp12-h21' });
    expect(partialMissing).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    if (partialMissing instanceof HistoricalPatchUnavailableObstruction) {
      expect(partialMissing.event.writerId).toBe('w01');
    }
    expect(await partial.history.readRef(h21Ref)).toBeNull();

    // 12c: Tampered resurrection payload -> ConeRecoveryObstruction('inconsistent').
    const tamperedService = new FrontierDerivationService({
      lane: LANE,
      store: src.store,
      feed: new TamperedPatchAtFeed(src.feed, 'w03'),
    });
    const tampered = await tamperedService.extendCoverage({ predecessor: h20Src, frontier: f21 });
    expect(tampered).toBeInstanceOf(ConeRecoveryObstruction);
    if (tampered instanceof ConeRecoveryObstruction) {
      expect(tampered.reason).toBe('inconsistent');
      expect(tampered.event.writerId).toBe('w03');
    }

    // 12d: Real sparse Git repo omitting a persisted ConeDotPage blob -> E_CONE_DOT_PAGE_UNAVAILABLE, predecessor intact.
    const dotSrc = await createRepo();
    const a1 = await appendPatch(dotSrc, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:dot', new Dot('alice', 1))],
    }));
    const b1 = await appendPatch(dotSrc, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1 },
      ops: [new NodeRemove('task:dot', ['alice:1'])],
      observedFrontier: observedFrom([a1]),
    }));
    const hDot0 = await dotSrc.derivation.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(hDot0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const dotBlobLine = git(dotSrc.directory, ['ls-tree', '-r', hDot0.derivation.root.revision(), 'd']).split('\n')[0];
    const dotBlobOid = dotBlobLine?.split(/\s+/u)[2];
    if (dotBlobOid === undefined || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(dotBlobOid)) {
      throw new Error('expected real ConeDotPage blob OID');
    }
    const dotBroken = await createRepo();
    copyReachableObjects(dotSrc.directory, dotBroken.directory, [hDot0.derivation.revision, b1.sha], dotBlobOid);
    await dotBroken.history.compareAndSwapRef(buildWriterRef(LANE, 'bob'), b1.sha, null);
    const dotH0Ref = buildConeDerivationRef(LANE, 'dot-h0');
    const dotH1Ref = buildConeDerivationRef(LANE, 'dot-h1');
    await dotBroken.history.compareAndSwapRef(dotH0Ref, hDot0.derivation.revision, null);
    const hDot0Broken = new WitnessedFrontierDerivation({
      derivation: new VerifiedDerivationRecord({
        lane: LANE,
        derivationId: 'dot-h0',
        derivationRef: dotH0Ref,
        stored: await dotBroken.store.readBasisAt(ConeBasisHead.forLane(LANE), hDot0.derivation.revision),
        admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
        derivationLaw: dotBroken.store.recordLayout().trim(),
        predecessorRevision: null,
        patchesValidated: 1,
      }),
      causalClosure: hDot0.causalClosure,
      dotMembership: hDot0.dotMembership,
    });
    const dotObstructed = await dotBroken.derivation.extendCoverage({
      predecessor: hDot0Broken,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
      derivationId: 'dot-h1',
    });
    expect(dotObstructed).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    if (dotObstructed instanceof ConeDotPageUnavailableObstruction) {
      expect(dotObstructed.code).toBe(E_CONE_DOT_PAGE_UNAVAILABLE);
    }
    expect(await dotBroken.history.readRef(dotH1Ref)).toBeNull();
    expect(await dotBroken.history.readRef(dotH0Ref)).toBe(hDot0.derivation.revision);

    // 12e: Transient ConeStoreUnavailableError propagates fail-closed without anchoring.
    const transient = new ConeStoreUnavailableError('read a blob', new PersistenceError('transient', PersistenceError.E_REF_IO));
    const spy = vi.spyOn(dotSrc.store, 'readRecords').mockRejectedValueOnce(transient);
    try {
      await expect(dotSrc.derivation.extendCoverage({
        predecessor: hDot0,
        frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
        derivationId: 'dot-transient',
      })).rejects.toBe(transient);
      expect(await dotSrc.history.readRef(buildConeDerivationRef(LANE, 'dot-transient'))).toBeNull();
    } finally {
      spy.mockRestore();
    }
  }, CASE_TIMEOUT_MS);

  it('computes join-frontier H_current ⊔ H for incomparable candidates and survives real grace-window git gc --cruft', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:1', new Dot('alice', 1)), new NodePropSet('task:1', 'v', 'a1')],
    }));
    const b1 = await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 },
      ops: [new NodeAdd('task:2', new Dot('bob', 1)), new NodePropSet('task:2', 'v', 'b1')],
    }));
    const a2 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodePropSet('task:1', 'v', 'a2')],
      observedFrontier: observedFrom([a1]),
    }));
    const b2 = await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 2, context: { bob: 1 },
      ops: [new NodePropSet('task:2', 'v', 'b2')],
      observedFrontier: observedFrom([b1]),
    }));

    const fCurrent = new Map([['alice', a2.sha], ['bob', b1.sha]]);
    const fIncomp = new Map([['alice', a1.sha], ['bob', b2.sha]]);
    const dCurrent = await repo.derivation.verifyWitnessedFrontier({ frontier: fCurrent, derivationId: 'current' });
    const dIncomp = await repo.derivation.verifyWitnessedFrontier({ frontier: fIncomp, derivationId: 'incomp' });
    if (!(dCurrent instanceof WitnessedFrontierDerivation) || !(dIncomp instanceof WitnessedFrontierDerivation)) {
      throw new Error('expected WitnessedFrontierDerivation');
    }

    // Promote H_current onto cone/head; incomparable candidate is refused.
    const head = ConeBasisHead.forLane(LANE);
    expect(await repo.promoter.promoteConeHead(head, dCurrent.derivation)).toEqual({
      status: 'promoted',
      revision: dCurrent.derivation.revision,
      archived: null,
    });
    expect(await repo.promoter.promoteConeHead(head, dIncomp.derivation)).toEqual({
      status: 'refused-incomparable',
      currentRevision: dCurrent.derivation.revision,
      relation: 'incomparable',
    });

    // Supported concurrent maintenance envelope: grace-window GC preserves all anchored refs and objects.
    git(repo.directory, ['gc', '--cruft', '--prune=2.weeks.ago', '--quiet']);

    // Compute H_join = H_current ⊔ H_incomp and extend incrementally reading only bob's 1-patch delta.
    const joined = await joinFrontiers(
      fCurrent,
      fIncomp,
      async (anc, desc) => await repo.history.isAncestor(anc, desc),
    );
    expect(joined).toEqual(new Map([['alice', a2.sha], ['bob', b2.sha]]));
    if (!(joined instanceof Map)) { throw new Error('expected joined Map'); }

    repo.feed.reset();
    const dJoin = await repo.derivation.extendCoverage({
      predecessor: dCurrent,
      frontier: joined,
      derivationId: 'joined',
    });
    expect(dJoin).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(dJoin instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(repo.feed.patchesDecoded).toBe(1);
    expect(repo.feed.writersQueried).toEqual(['bob']);

    const freshJoin = await repo.derivation.verifyWitnessedFrontier({ frontier: joined });
    if (!(freshJoin instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(dJoin.derivation.root.revision()).toBe(freshJoin.derivation.root.revision());

    // Promote joined derivation onto cone/head (archives previous cone/head) and verify survival across grace-window GC.
    expect(await repo.promoter.promoteConeHead(head, dJoin.derivation)).toEqual({
      status: 'promoted',
      revision: dJoin.derivation.revision,
      archived: dCurrent.derivation.revision,
    });
    git(repo.directory, ['gc', '--cruft', '--prune=2.weeks.ago', '--quiet']);

    const archiveRef = `${LOCAL_REF_PREFIX}/${LANE}/basis-archive/cone/head/${dCurrent.derivation.revision}`;
    expect(git(repo.directory, ['rev-parse', buildConeHeadRef(LANE)])).toBe(dJoin.derivation.revision);
    expect(git(repo.directory, ['rev-parse', buildConeDerivationRef(LANE, 'joined')])).toBe(dJoin.derivation.revision);
    expect(git(repo.directory, ['rev-parse', archiveRef])).toBe(dCurrent.derivation.revision);
    expect((await repo.reader.neighbourhood(dJoin.derivation.root, 'task:1')).getNodeProps('task:1')).toEqual({ v: 'a2' });
    expect((await repo.reader.neighbourhood(dJoin.derivation.root, 'task:2')).getNodeProps('task:2')).toEqual({ v: 'b2' });
  }, CASE_TIMEOUT_MS);
});
