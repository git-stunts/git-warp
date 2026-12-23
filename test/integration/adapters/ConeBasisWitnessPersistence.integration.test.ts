import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import ContentAddressableStore from '@git-stunts/git-cas';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import CapturedConeBasis from '../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeObstruction from '../../../src/domain/services/cone/ConeObstruction.ts';
import ConeTipSource from '../../../src/domain/services/cone/ConeTipSource.ts';
import LaneConeScope from '../../../src/domain/services/cone/LaneConeScope.ts';
import StrandBaseConeScope from '../../../src/domain/services/cone/StrandBaseConeScope.ts';
import StrandConeScope from '../../../src/domain/services/cone/StrandConeScope.ts';
import CapturedWorldlineAcquirer from '../../../src/domain/services/cone/recovery/CapturedWorldlineAcquirer.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import {
  reconstructCausalClosure,
  reconstructExactDotMembership,
} from '../../../src/domain/services/cone/recovery/ConeBasisWitnessExtension.ts';
import CurrentObservationAcquirer from '../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import DotMembershipAssessment, { E_DERIVATION_DOT_REFUTED } from '../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import FrontierDerivationService from '../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import WitnessedFrontierDerivation from '../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import nodeCrypto from '../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import { buildStrandWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import SeededRandomPort from '../../helpers/SeededRandomPort.ts';

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);

type GitRepo = {
  readonly directory: string;
  readonly plumbing: Plumbing;
  readonly history: GitTimelineHistoryAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly feed: GitConePatchFeedAdapter;
};
const openRepos: GitRepo[] = [];

afterEach(async () => {
  for (const repo of openRepos.splice(0)) {
    try {
      await repo.history.close();
    } finally {
      await rm(repo.directory, { recursive: true, force: true });
    }
  }
});

async function createRepo() {
  const directory = await mkdtemp(join(tmpdir(), 'cone-witness-1501-'));
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  await plumbing.execute({ args: ['config', 'user.email', 'test@example.invalid'] });
  await plumbing.execute({ args: ['config', 'user.name', 'Cone witness test'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  const cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
  const journal = new CborPatchJournalAdapter({
    assetStorage: new GitCasAssetStorageAdapter({ cas }), cas, codec, commitReader: history, graph: LANE,
  });
  const store = new GitConeRecordStoreAdapter({ history, codec, random: new SeededRandomPort() });
  const feed = new GitConePatchFeedAdapter({ history, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
  const repo = { directory, plumbing, history, journal, store, feed };
  openRepos.push(repo);
  return repo;
}

async function appendPatch(repo: GitRepo, patch: Patch, targetRef = `refs/warp/${LANE}/writers/${patch.writer}`): Promise<string> {
  const head = await repo.history.readRef(targetRef);
  return (await repo.journal.appendPatch({
    patch, graph: LANE, writer: patch.writer, targetRef, expectedHead: head, parent: head, attachments: [],
  })).sha;
}

async function revParse(repo: GitRepo, rev: string): Promise<string> {
  return (await repo.plumbing.execute({ args: ['rev-parse', rev] })).trim();
}

describe('Persisted whole-basis witness metadata in Layout-8 Git bases (#1501)', () => {
  it('AC-1: detects interior buried refuted dots and interior torn causal gaps across cold-start, captured, and incremental reads on real Git', async () => {
    // 1. Interior buried refuted dot: alice:2, Bob B1 removes nonexistent alice:1, Bob B2 appends benign bob:2.
    const refRepo = await createRepo();
    const a1 = await appendPatch(refRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))],
    }));
    await appendPatch(refRepo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])],
    }));
    const b2 = await appendPatch(refRepo, new Patch({
      writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('n2', new Dot('bob', 2))],
    }));

    const refIngest = new ConeIngest({ store: refRepo.store, feed: refRepo.feed, scope: new LaneConeScope(LANE) });
    expect(await refIngest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const refStored = await refRepo.store.readBasis(HEAD);
    if (refStored === null) { throw new Error('expected persisted head'); }

    const tipsH = new Map([['alice', a1], ['bob', b2]]);
    // Oracle [0..H] FrontierDerivationService.verifyWitnessedFrontier agrees.
    const oracle = await new FrontierDerivationService({ lane: LANE, store: refRepo.store, feed: refRepo.feed })
      .verifyWitnessedFrontier({ frontier: tipsH });
    expect(oracle).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(oracle instanceof WitnessedFrontierDerivation)) { throw new Error('expected witnessed derivation'); }
    expect(DotMembershipAssessment.evaluate({
      frontier: oracle.derivation.frontier, causalClosure: oracle.causalClosure, dotMembership: oracle.dotMembership, liveTips: tipsH,
    }).status).toBe('positively-refuted');

    // Cold-start CurrentObservationAcquirer and CapturedWorldlineAcquirer both refuse E_DERIVATION_DOT_REFUTED.
    await expect(new CurrentObservationAcquirer({ store: refRepo.store, feed: refRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    const refCap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: refStored.revision, tips: tipsH });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: refRepo.store, feed: refRepo.feed }).acquire(refCap))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // Incremental delta: Carol appends C1 -> still refuses E_DERIVATION_DOT_REFUTED!
    await appendPatch(refRepo, new Patch({
      writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))],
    }));
    await expect(new CurrentObservationAcquirer({ store: refRepo.store, feed: refRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // 2. Interior buried torn causal gap: Bob B1 requires alice:5, Bob B2 appends benign bob:2.
    const gapRepo = await createRepo();
    const ga1 = await appendPatch(gapRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await appendPatch(gapRepo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 5, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))],
    }));
    const gb2 = await appendPatch(gapRepo, new Patch({
      writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))],
    }));
    expect(await new ConeIngest({ store: gapRepo.store, feed: gapRepo.feed, scope: new LaneConeScope(LANE) }).advance())
      .toBeInstanceOf(ConeIngestAdvanced);
    const gapStored = await gapRepo.store.readBasis(HEAD);
    if (gapStored === null) { throw new Error('expected gap head'); }

    await expect(new CurrentObservationAcquirer({ store: gapRepo.store, feed: gapRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    const gapCap = await CapturedConeBasis.of(nodeCrypto, LANE, {
      seedRevision: gapStored.revision, tips: new Map([['alice', ga1], ['bob', gb2]]),
    });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: gapRepo.store, feed: gapRepo.feed }).acquire(gapCap))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    await appendPatch(gapRepo, new Patch({
      writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))],
    }));
    await expect(new CurrentObservationAcquirer({ store: gapRepo.store, feed: gapRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
  });

  it('AC-2: evaluates healthy cold-start and incremental reads in O(1)/O(delta) with zero patchAt/patchesAfter/dot-page reads on current basis', async () => {
    const repo = await createRepo();
    await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));
    expect(await new ConeIngest({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) }).advance())
      .toBeInstanceOf(ConeIngestAdvanced);

    // Cold-start CurrentObservationAcquirer on current persisted basis: 0 patchAt, 0 patchesAfter, 0 readRecords!
    const patchAtSpy = vi.spyOn(repo.feed, 'patchAt');
    const patchesAfterSpy = vi.spyOn(repo.feed, 'patchesAfter');
    const visitSpy = vi.spyOn(repo.feed, 'visitPatchesAfter');
    const readRecordsSpy = vi.spyOn(repo.store, 'readRecords');
    const coldAcquirer = new CurrentObservationAcquirer({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) });
    const coldRead = await coldAcquirer.acquire();
    expect(coldRead).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();
    expect(patchesAfterSpy).not.toHaveBeenCalled();
    expect(visitSpy).not.toHaveBeenCalled();
    expect(readRecordsSpy).not.toHaveBeenCalled();

    // Incremental read: Carol appends 1 delta patch -> O(delta) (only Carol's 1 patch via patchesAfter, 0 patchAt, 0 base replay).
    await appendPatch(repo, new Patch({
      writer: 'carol', lamport: 3, context: { alice: 1, bob: 1, carol: 1 }, ops: [new NodeAdd('n3', new Dot('carol', 1))],
    }));
    const freshAcquirer = new CurrentObservationAcquirer({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) });
    const deltaRead = await freshAcquirer.acquire();
    expect(deltaRead).not.toBeInstanceOf(ConeObstruction);
    if (deltaRead instanceof ConeObstruction) { throw new Error('expected deltaRead'); }
    expect(deltaRead.basis.frontier.writerCount).toBe(3);
    expect(patchAtSpy).not.toHaveBeenCalled();
    expect(patchesAfterSpy).toHaveBeenCalledTimes(1);
    expect(patchesAfterSpy.mock.calls[0]?.[1]).toBe('carol');
  });

  it('AC-3: preserves F1 floating-tombstone admission in ConeIngest, classifies missing-evidence until arrival, and heals to []', async () => {
    const repo = await createRepo();
    await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])],
    }));
    const ingest = new ConeIngest({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) });
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);

    const partial = await repo.store.readBasis(HEAD);
    if (partial === null || partial.basis.witness === null) { throw new Error('expected partial persisted basis'); }
    expect(partial.basis.witness.unresolvedDotClaims).toHaveLength(1);
    const partialAssessment = DotMembershipAssessment.evaluate({
      frontier: partial.basis.frontier,
      causalClosure: reconstructCausalClosure(partial.basis.witness, partial.basis.frontier),
      dotMembership: reconstructExactDotMembership(partial.basis.witness),
      liveTips: await repo.feed.writerTips(LANE),
    });
    expect(partialAssessment.status).toBe('missing-evidence');

    // Alice's missing dot arrives -> ConeIngest resolves unresolvedDotClaims to [] and cold-start read succeeds!
    await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const healed = await repo.store.readBasis(HEAD);
    expect(healed?.basis.witness?.unresolvedDotClaims).toEqual([]);
    const okRead = await new CurrentObservationAcquirer({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) }).acquire();
    expect(okRead).not.toBeInstanceOf(ConeObstruction);
  });

  it('AC-4: produces byte-identical Git basis tree, witness blob, and records tree OIDs across opposite fold orders and batch splits', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1)), new NodePropSet('n1', 'k', 'a')],
    }));
    const b1 = await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
      ops: [
        new NodeAdd('n2', new Dot('bob', 1)),
        new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('bob', 2) }),
        new NodeRemove('n1', ['alice:1']),
      ],
    }));
    const c1 = await appendPatch(repo, new Patch({
      writer: 'carol', lamport: 3, context: { bob: 2, carol: 1 },
      ops: [new NodeAdd('n3', new Dot('carol', 1)), new NodePropSet('n2', 'owner', 'carol')],
    }));
    const fullFrontier = new Map([['alice', a1], ['bob', b1], ['carol', c1]]);

    const derivation = new FrontierDerivationService({ lane: LANE, store: repo.store, feed: repo.feed });
    // Order 1: alice -> bob -> carol in one shot.
    const fwd = await derivation.verifyWitnessedFrontier({ frontier: fullFrontier, writerOrder: ['alice', 'bob', 'carol'] });
    // Order 2: carol -> bob -> alice (reversed, so bob's remove of alice:1 sees floating tombstone before alice folds!).
    const rev = await derivation.verifyWitnessedFrontier({ frontier: fullFrontier, writerOrder: ['carol', 'bob', 'alice'] });
    // Order 3: split across two incremental batches: first {bob}, then extend to {alice, bob, carol}.
    const step1 = await derivation.verifyWitnessedFrontier({ frontier: new Map([['bob', b1]]) });
    if (!(fwd instanceof WitnessedFrontierDerivation)
      || !(rev instanceof WitnessedFrontierDerivation)
      || !(step1 instanceof WitnessedFrontierDerivation)) {
      throw new Error('expected witnessed derivations');
    }
    expect(step1.derivation.basis.witness?.unresolvedDotClaims).toHaveLength(1);
    const split = await derivation.extendCoverage({ predecessor: step1, frontier: fullFrontier });
    if (!(split instanceof WitnessedFrontierDerivation)) { throw new Error('expected split extension'); }

    // Order 4: ConeIngest full advance.
    expect(await new ConeIngest({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(LANE) }).advance())
      .toBeInstanceOf(ConeIngestAdvanced);
    const ingested = await repo.store.readBasis(HEAD);
    if (ingested === null) { throw new Error('expected ingested head'); }

    // All four basis tree OIDs, witness blob OIDs, and records tree OIDs are byte-identical!
    const revisions = [fwd.derivation.revision, rev.derivation.revision, split.derivation.revision, ingested.revision];
    expect(new Set(revisions).size).toBe(1);
    const witnessOids = await Promise.all(revisions.map(async (revOid) => await revParse(repo, `${revOid}:witness`)));
    const recordsOids = await Promise.all(revisions.map(async (revOid) => await revParse(repo, `${revOid}:records`)));
    expect(new Set(witnessOids).size).toBe(1);
    expect(new Set(recordsOids).size).toBe(1);
  });

  it('F-4 & F-1: catches buried cross-OR-Set remover on real Git and persists valid witness blobs across consecutive strand reads', async () => {
    // 1. F-4: buried cross-OR-Set remover (Alice NodeAdd alice:1, Bob B1 EdgeRemove alice:1, Bob B2 benign bob:2) -> E_DERIVATION_DOT_REFUTED.
    const crossRepo = await createRepo();
    await appendPatch(crossRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await appendPatch(crossRepo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
      ops: [new EdgeRemove({ from: 'n1', to: 'n2', label: 'rel', observedDots: ['alice:1'] })],
    }));
    await appendPatch(crossRepo, new Patch({
      writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('n2', new Dot('bob', 2))],
    }));
    expect(await new ConeIngest({ store: crossRepo.store, feed: crossRepo.feed, scope: new LaneConeScope(LANE) }).advance())
      .toBeInstanceOf(ConeIngestAdvanced);
    await expect(new CurrentObservationAcquirer({ store: crossRepo.store, feed: crossRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    await appendPatch(crossRepo, new Patch({
      writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))],
    }));
    await expect(new CurrentObservationAcquirer({ store: crossRepo.store, feed: crossRepo.feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // 2. F-1: consecutive reads of a strand with overlay patches persist valid Layout-8 witness blobs and never fail with DerivedBasisRebuildRequiredError.
    const strandRepo = await createRepo();
    const baseSha = await appendPatch(strandRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('base-node', new Dot('alice', 1))],
    }));
    const strandId = 'a'.repeat(64);
    const strandWriter = `@w.alice@s.${strandId}`;
    const overlaySha = await appendPatch(strandRepo, new Patch({
      writer: strandWriter, lamport: 2, context: { [strandWriter]: 1 }, ops: [new NodeAdd('overlay-node', new Dot(strandWriter, 1))],
    }), buildStrandWriterRef(LANE, strandId, 'alice'));
    const baseFrontier = new Map([['alice', baseSha]]);
    const baseScope = new StrandBaseConeScope({ lane: LANE, strandId, frontier: baseFrontier });
    const baseLane = new ConeLaneBasis({ store: strandRepo.store, feed: strandRepo.feed, scope: baseScope });
    const strandTips = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        return new Map([['alice', baseSha], [strandWriter, overlaySha]]);
      }
    })();
    const strandScope = new StrandConeScope({ lane: LANE, strandId, base: baseLane, tips: strandTips });

    const acq1 = await new CurrentObservationAcquirer({ store: strandRepo.store, feed: strandRepo.feed, scope: strandScope }).acquire();
    expect(acq1).not.toBeInstanceOf(ConeObstruction);
    const strandHead = await strandRepo.store.readBasis(ConeBasisHead.forStrand(LANE, strandId));
    expect(strandHead?.basis.witness).not.toBeNull();
    expect(await revParse(strandRepo, `${strandHead?.revision ?? ''}:witness`)).toMatch(/^[0-9a-f]{40,64}$/u);

    // Second cold-start read reopens the persisted Layout-8 strand head cleanly without DerivedBasisRebuildRequiredError!
    const acq2 = await new CurrentObservationAcquirer({ store: strandRepo.store, feed: strandRepo.feed, scope: strandScope }).acquire();
    expect(acq2).not.toBeInstanceOf(ConeObstruction);
  });
});
