import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { intent } from '../../../advanced.ts';
import GitStorage from '../../../src/application/GitStorage.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveConeWrites, resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import NodePropertyQuestion from '../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../src/domain/api/WarpReadGrant.ts';
import type { SyncResponse } from '../../../src/domain/capabilities/SyncCapability.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import DerivedBasisRebuildRequiredError from '../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import { E_INVALID_WRITER_REF_NAMESPACE } from '../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import { E_WRITER_REF_DELETED } from '../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import { Support } from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import FrontierDerivationService from '../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import WitnessedFrontierDerivation from '../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import { createFrontier } from '../../../src/domain/services/Frontier.ts';
import { createEmptyState, reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import ConeReadExecutor from '../../../src/domain/services/read/ConeReadExecutor.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../src/domain/services/state/checkpointHelpers.ts';
import { requireCurrentSnapshotAdmission } from '../../../src/domain/services/state/SnapshotAdmission.ts';
import { applySyncResponse } from '../../../src/domain/services/sync/SyncProtocol.ts';
import type { DecodedPatch } from '../../../src/domain/services/sync/syncPatchLoader.ts';
import BundleHandle from '../../../src/domain/storage/BundleHandle.ts';
import ObservedWriteFrontier from '../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import { buildConeDerivationRef, buildConeHeadRef, buildConeRetainedRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import { LOCAL_REF_PREFIX } from '../../../src/domain/utils/LocalRefLayout.ts';
import { buildCheckpointRef, buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import WarpCore from '../../../scripts/v18-to-v19/engine/WarpCore.ts';
import { CborCheckpointStoreAdapter } from '../../../src/infrastructure/adapters/CborCheckpointStoreAdapter.ts';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { CONE_TRIE_GEOMETRY, CONE_TRIE_LAYOUT } from '../../../src/infrastructure/adapters/GitConeBasisTreeEntries.ts';
import GitConeDerivationPromoter from '../../../src/infrastructure/adapters/GitConeDerivationPromoter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import { CHECKPOINT_STORAGE_FORMAT } from '../../../src/ports/CommitMessageCodecPort.ts';
import V21MigrationSession from '../../../scripts/v20-to-v21/V21MigrationSession.ts';
import { accessOfGrant, appendCurrentReadPatch, createCurrentReadRepo, type CurrentReadTestRepo, disposeCurrentReadRepos, drainObservation } from '../../helpers/CurrentReadGitFixture.ts';
import { readV19PreWorldlineManifest, restoreV19PreWorldlineFixture, withFixtureHost } from '../../helpers/V19PreWorldlineFixture.ts';
import * as writeFixture from '../../helpers/WarpWriteFixture.ts';

const LANE = 'events';
const TIMEOUT_MS = 180_000;
const OBSERVER = ObserverIdentity.of('person', 'gate-1132');
const PURPOSE = Purpose.of('acceptance', 'verify', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });
const V20_DIR = resolve('fixtures/v20/late-writes');
const openRepos: CurrentReadTestRepo[] = [];
const scratchDirs: string[] = [];

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const observedOf = (writer: string, sha: string, lamport: number): ObservedWriteFrontier =>
  new ObservedWriteFrontier(LANE, [new ObservedWriterHead(writer, sha, lamport)]);
function wirePatch(writer: string, ops: readonly object[]): DecodedPatch {
  // @ts-expect-error raw wire fixture for sync ingress verification
  return { schema: 2, writer, lamport: 2, context: {}, ops };
}
function requireGitCas(storage: GitStorage): GitCasRepositoryAdapter {
  const rt = resolveWarpStorage(storage).runtimeStorage;
  if (!(rt instanceof GitCasRepositoryAdapter)) { throw new Error('expected GitCasRepositoryAdapter'); }
  return rt;
}
const V20_MANIFEST_SCHEMA = z.object({
  graph: z.string(), bundlePath: z.string(), bundleSha256: z.string(), outcome: z.object({ lateLaneCommit: z.string() }),
});
function requireWitnessed(value: object): WitnessedFrontierDerivation {
  if (!(value instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
  return value;
}

describe('Integration acceptance gate for add-dot ownership and frontier recovery (#1132)', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await disposeCurrentReadRepos(openRepos);
    await writeFixture.disposeWarpFixtures();
    for (const dir of scratchDirs.splice(0)) { await rm(dir, { recursive: true, force: true }); }
  });

  it('AC1: enforces add-dot ownership across persisted decode and sync modes while preserving valid gapped adds and cross-writer removes', async () => {
    const path = await writeFixture.repository();
    const warp = await writeFixture.open(path);
    writeFixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'kept' })));
    await warp.close();
    await writeFixture.unseen(path, 'bob', (patch) => { patch.addNode('tail'); });
    const protectedRefs = () => git(path, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/warp/', 'refs/warp-local/', 'refs/cas/']);
    const refsBefore = protectedRefs();
    const storage = await GitStorage.open({ cwd: path });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const { history } = resolveConeWrites(storage);
      const codec = new CborCodec();
      const services = await requireGitCas(storage).createRuntimeStorageServices({
        timelineName: writeFixture.GRAPH, codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
      });
      try {
        const lane = ConeLaneBasis.ofLane({
          lane: writeFixture.GRAPH,
          store: new GitConeRecordStoreAdapter({ history, codec: ports.codec, random: ports.random }),
          feed: new GitConePatchFeedAdapter({ history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec }),
        });
        vi.spyOn(codec, 'decode').mockReturnValueOnce({
          schema: 2, writer: 'bob', lamport: 2, context: {},
          ops: [{ type: 'NodeAdd', node: 'tail', dot: { writerId: 'alice', counter: 7 } }],
        });
        await expect(lane.advance()).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
      } finally { await services.materializations.close(); }
      const core = await WarpCore.open({
        persistence: history, runtimeStorage: requireGitCas(storage),
        graphName: writeFixture.GRAPH, writerId: 'alice', codec: ports.codec, crypto: ports.crypto,
      });
      const foreignResp: SyncResponse = {
        type: 'sync-response', frontier: { bob: 'a'.repeat(40) },
        patches: [{ writerId: 'bob', sha: 'a'.repeat(40), patch: wirePatch('bob', [{ type: 'NodeAdd', node: 'forged', dot: { writerId: 'alice', counter: 9 } }]) }],
      };
      const mismatchResp: SyncResponse = {
        type: 'sync-response', frontier: { bob: 'b'.repeat(40) },
        patches: [{ writerId: 'bob', sha: 'b'.repeat(40), patch: wirePatch('carol', [{ type: 'NodeAdd', node: 'x', dot: { writerId: 'carol', counter: 1 } }]) }],
      };
      expect(() => applySyncResponse(foreignResp, createEmptyState(), createFrontier())).toThrow(expect.objectContaining({ code: 'E_PATCH_FOREIGN_ADD_DOT' }));
      expect(() => applySyncResponse(mismatchResp, createEmptyState(), createFrontier())).toThrow(expect.objectContaining({ code: 'E_PATCH_WRITER_MISMATCH' }));
      await expect(core.syncWith({ processSyncRequest: () => Promise.resolve(foreignResp) }, { materialize: false })).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
      expect(protectedRefs()).toBe(refsBefore);
      await core.materialize();
      const refsAfterMaterialize = protectedRefs();
      await expect(core.syncWith({ processSyncRequest: () => Promise.resolve(foreignResp) }, { materialize: true })).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
      expect(protectedRefs()).toBe(refsAfterMaterialize);
      await expect(core.syncWith({ processSyncRequest: () => Promise.resolve(mismatchResp) }, { materialize: true })).rejects.toMatchObject({ code: 'E_PATCH_WRITER_MISMATCH' });
      expect(protectedRefs()).toBe(refsAfterMaterialize);
    } finally { await storage.close(); }

    const repo = await createCurrentReadRepo(openRepos, LANE, 'warp-1132-ac1-');
    const a1 = await appendCurrentReadPatch(repo, LANE, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 19 },
      ops: [new NodeAdd('n:gap', new Dot('alice', 3)), new NodeAdd('n:keep', new Dot('alice', 11)), new EdgeAdd({ from: 'n:keep', to: 'n:gap', label: 'links', dot: new Dot('alice', 19) })],
    }));
    const b1 = await appendCurrentReadPatch(repo, LANE, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 19, bob: 5 },
      ops: [new NodeRemove('n:gap', ['alice:3']), new NodeAdd('n:bob', new Dot('bob', 5))],
      observedFrontier: observedOf('alice', a1.sha, 1),
    }));
    expect([...reducePatches([{ patch: a1.patch, sha: a1.sha }, { patch: b1.patch, sha: b1.sha }]).nodeAlive.elements()].sort()).toEqual(['n:bob', 'n:keep']);
    const witnessed = requireWitnessed(await new FrontierDerivationService({ lane: LANE, store: repo.store, feed: repo.feed })
      .verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) }));
    expect(witnessed.causalClosure.status).toBe('closed');
    expect(witnessed.dotMembership.status).toBe('verified');
  }, TIMEOUT_MS);

  it('AC2: refuses pre-epoch derived bases before reading records and isolates acquisition retries from OpticReceipt charges', async () => {
    const repo = await createCurrentReadRepo(openRepos, LANE, 'warp-1132-ac2-');
    const head = ConeBasisHead.forLane(LANE);
    const current = await repo.store.publishBasis(head, ConeBasis.empty(), null);
    if (current === null) { throw new Error('expected published basis'); }
    const frontierOid = (await repo.history.readTreeObjectEntries(current.revision)).find((e) => e.name === 'frontier')?.oid ?? '';
    const preEpochTree = await repo.history.writeTree([
      `100644 blob ${frontierOid}\tfrontier`, `100644 blob ${await repo.history.writeBlob(CONE_TRIE_GEOMETRY)}\tlayout`,
    ]);
    const strandHead = ConeBasisHead.forStrand(LANE, 'a'.repeat(64));
    await repo.history.updateRef(buildConeHeadRef(LANE), preEpochTree);
    await repo.history.updateRef(strandHead.ref(), preEpochTree);
    const retainedDir = await repo.history.writeTree([`040000 tree ${preEpochTree}\t000000000001-${preEpochTree}`]);
    await repo.history.updateRef(buildConeRetainedRef(LANE), await repo.history.writeTree([`040000 tree ${retainedDir}\tr`]));

    const refusal = { code: DerivedBasisRebuildRequiredError.CODE };
    await expect(repo.store.readBasis(head)).rejects.toMatchObject(refusal);
    await expect(repo.store.readBasis(strandHead)).rejects.toMatchObject(refusal);
    await expect(repo.store.readRetainedBases(LANE)).rejects.toMatchObject(refusal);

    const ports = getDefaultRuntimeHostNodePorts();
    const cas = ContentAddressableStore.createCbor({ plumbing: repo.history.plumbing, applicationRefPrefixes: ['refs/warp/'] });
    try {
      const cpSha = await repo.history.commitNode({
        parents: [], message: DEFAULT_COMMIT_MESSAGE_CODEC.encodeCheckpoint({
          kind: 'checkpoint', graph: LANE, stateHash: 'c'.repeat(64), schema: CURRENT_CHECKPOINT_SCHEMA,
          checkpointVersion: CHECKPOINT_STORAGE_FORMAT, bundleHandle: new BundleHandle('d'.repeat(40)),
        }),
      });
      await repo.history.updateRef(buildCheckpointRef(LANE), cpSha);
      const getPageSpy = vi.fn(cas.pages.get.bind(cas.pages));
      const openAssetSpy = vi.fn(cas.assets.open.bind(cas.assets));
      const cpStore = new CborCheckpointStoreAdapter({
        codec: ports.codec, crypto: ports.crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, history: repo.history,
        cas: { assets: { open: openAssetSpy }, pages: { get: getPageSpy }, bundles: cas.bundles, publications: cas.publications },
      });
      await expect(cpStore.loadBasis(cpSha, LANE)).rejects.toMatchObject(refusal);
      expect(getPageSpy).not.toHaveBeenCalled();
      expect(openAssetSpy).not.toHaveBeenCalled();
    } finally { await cas.close(); }

    expect(() => requireCurrentSnapshotAdmission({
      snapshotId: 'snap:legacy', coordinate: { frontier: new Map(), ceiling: null }, retention: 'evictable',
      provenancePosture: 'full', stateHash: 'e'.repeat(64), payloadRef: 'snap:legacy', createdAt: 'fixed', state: createEmptyState(),
    })).toThrow(expect.objectContaining(refusal));

    await repo.store.dropBasis(head);
    await appendCurrentReadPatch(repo, LANE, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('doc:1', new Dot('alice', 1)), new NodePropSet('doc:1', 'k', 'v1')] }));
    const r2 = await createCurrentReadRepo(openRepos, LANE, 'warp-1132-ac2-r-');
    const a2 = await appendCurrentReadPatch(r2, LANE, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('doc:1', new Dot('alice', 1)), new NodePropSet('doc:1', 'k', 'v1')] }));
    r2.feed.onAfterTipScan = async (scan) => {
      if (scan !== 1) { return; }
      await appendCurrentReadPatch(r2, LANE, new Patch({
        writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
        ops: [new NodeAdd('doc:2', new Dot('bob', 1)), new NodePropSet('doc:2', 'blob', 'x'.repeat(2048))],
        observedFrontier: observedOf('alice', a2.sha, 1),
      }));
    };
    const baseExec = new ConeReadExecutor({ graph: LANE, access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed })) });
    const retryExec = new ConeReadExecutor({ graph: LANE, access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: LANE, store: r2.store, feed: r2.feed })), acquisitionGuard: { maxAttempts: 4, maxPatchDecodes: 4 } });
    const baseline = await drainObservation(await baseExec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('doc:1', 'k') }));
    const retried = await drainObservation(await retryExec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('doc:1', 'k') }));
    expect(r2.feed.tipScans).toBeGreaterThan(2);
    expect(retried.receipt).toMatchObject({ status: 'completed', records: baseline.receipt.records, bytes: baseline.receipt.bytes });
  }, TIMEOUT_MS);

  it('AC3 & AC4: derives from genesis ignoring unverified checkpoints, enforces archive-first dominance CAS, bounded extension, bracketing, and support separation', async () => {
    const repo = await createCurrentReadRepo(openRepos, LANE, 'warp-1132-ac34-');
    const a1 = await appendCurrentReadPatch(repo, LANE, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('t:1', new Dot('alice', 1)), new NodePropSet('t:1', 's', 'v1')] }));
    const b1 = await appendCurrentReadPatch(repo, LANE, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('t:2', new Dot('bob', 1)), new NodePropSet('t:2', 's', 'b1')] }));
    await repo.history.updateRef(buildCheckpointRef(LANE), await repo.history.commitNode({ message: 'unverified', parents: [] }));

    const derivation = new FrontierDerivationService({ lane: LANE, store: repo.store, feed: repo.feed, anchorDerivation: async (id, stored) => await repo.store.anchorDerivation(LANE, id, stored) });
    const promoter = new GitConeDerivationPromoter({
      history: repo.history, store: repo.store, checkpoints: { loadBasis: () => Promise.reject(new Error('checkpoints unused')) }, publication: new GitBasisRefPublication(repo.history),
    });
    const f1 = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const d1 = requireWitnessed(await derivation.verifyWitnessedFrontier({ frontier: f1, derivationId: 'd1' }));
    expect(git(repo.directory, ['rev-parse', buildConeDerivationRef(LANE, 'd1')])).toBe(d1.derivation.revision);
    const head = ConeBasisHead.forLane(LANE);
    expect(await promoter.promoteConeHead(head, d1.derivation)).toEqual({ status: 'promoted', revision: d1.derivation.revision, archived: null });

    const a2 = await appendCurrentReadPatch(repo, LANE, new Patch({ writer: 'alice', lamport: 2, context: { alice: 1 }, ops: [new NodePropSet('t:1', 's', 'v2')], observedFrontier: observedOf('alice', a1.sha, 1) }));
    const b2 = await appendCurrentReadPatch(repo, LANE, new Patch({ writer: 'bob', lamport: 2, context: { bob: 1 }, ops: [new NodePropSet('t:2', 's', 'b2')], observedFrontier: observedOf('bob', b1.sha, 1) }));
    const d2 = requireWitnessed(await derivation.verifyWitnessedFrontier({ frontier: new Map([['alice', a2.sha], ['bob', b1.sha]]), derivationId: 'd2' }));
    const dIncomp = requireWitnessed(await derivation.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha], ['bob', b2.sha]]), derivationId: 'd-incomp' }));
    expect(await promoter.promoteConeHead(head, d2.derivation)).toEqual({ status: 'promoted', revision: d2.derivation.revision, archived: d1.derivation.revision });
    expect(git(repo.directory, ['rev-parse', `${LOCAL_REF_PREFIX}/${LANE}/basis-archive/cone/head/${d1.derivation.revision}`])).toBe(d1.derivation.revision);
    expect(await promoter.promoteConeHead(head, d1.derivation)).toMatchObject({ status: 'refused-dominated' });
    expect(await promoter.promoteConeHead(head, dIncomp.derivation)).toMatchObject({ status: 'refused-incomparable' });

    const f3 = new Map([['alice', a2.sha], ['bob', b2.sha]]);
    const d3 = requireWitnessed(await derivation.extendCoverage({ predecessor: d2, frontier: f3, derivationId: 'd3', budget: { maxPatchDecodes: 1 } }));
    const d3Fresh = requireWitnessed(await derivation.verifyWitnessedFrontier({ frontier: f3 }));
    expect(d3.derivation.root.equals(d3Fresh.derivation.root)).toBe(true);
    expect(Support.for(d1, f3).supportsHistoricalReadAt(f1)).toBe(true);
    expect(Support.for(d1, f3).supportsCurrentRead).toBe(false);
    expect(Support.for(d3, f3).supportsCurrentRead).toBe(true);

    const exec = new ConeReadExecutor({ graph: LANE, access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed })) });
    await repo.history.updateRef(`refs/warp/${LANE}/writers/nested/illegal`, a1.sha);
    expect((await drainObservation(await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('t:1') }))).receipt).toMatchObject({ status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0 });
    await repo.history.deleteRef(`refs/warp/${LANE}/writers/nested/illegal`);
    await repo.history.deleteRef(buildWriterRef(LANE, 'bob'));
    expect((await drainObservation(await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('t:1') }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });
  }, TIMEOUT_MS);

  it('AC5 & AC6: preserves #1015 v19/v20 lane SHAs, underdetermined causality, and single-pass Layout-8 cutover determinism', async () => {
    const v19Repo = await restoreV19PreWorldlineFixture(await readV19PreWorldlineManifest());
    scratchDirs.push(v19Repo);
    await expect(withFixtureHost(v19Repo, 'golden', 'reader', async (host) => await host.materialize())).rejects.toMatchObject({ code: 'E_SUBSTRATE_MIGRATION_REQUIRED' });
    const targets: readonly string[] = ['golden', 'counter-reset', 'collision-remove', 'dot-reuse'];
    const laneShas = new Map<string, string>();
    for (const g of targets) {
      for (const line of git(v19Repo, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${g}/writers/`]).split('\n')) {
        const [ref, sha] = line.split(' ');
        if (ref !== undefined && sha !== undefined) { laneShas.set(ref, sha); }
      }
    }
    expect(laneShas.size).toBeGreaterThan(0);
    const session = await V21MigrationSession.open(v19Repo);
    try { for (const g of targets) { expect((await session.migrate(g, new Map())).status).toBe('migrated'); } } finally { await session.close(); }
    for (const [ref, sha] of laneShas) { expect(git(v19Repo, ['rev-parse', ref]), ref).toBe(sha); }

    const storage = await GitStorage.open({ cwd: v19Repo });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const rt = requireGitCas(storage);
      const svcs = await rt.createConeDerivationServices({ timelineName: 'golden', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
      const exec = new ConeReadExecutor({ graph: 'golden', access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: 'golden', store: svcs.store, feed: svcs.feed })) });
      expect((await drainObservation(await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('doc:readme', 'title') }))).answers).toMatchObject([{ value: 'Read me' }]);
      expect(git(v19Repo, ['cat-file', 'blob', `${buildConeHeadRef('golden')}:layout`])).toBe(CONE_TRIE_LAYOUT.trim());
      const rtSvcs = await rt.createRuntimeStorageServices({ timelineName: 'golden', codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec });
      try {
        await rtSvcs.patchJournal.appendPatch({
          patch: new Patch({
            writer: 'carol', lamport: 99, context: {},
            ops: [new NodePropSet('doc:readme', 'title', 'carol-edit')],
            observedFrontier: new ObservedWriteFrontier('golden', []),
          }),
          graph: 'golden', writer: 'carol', targetRef: buildWriterRef('golden', 'carol'), expectedHead: null, parent: null, attachments: [],
        });
      } finally { await rtSvcs.materializations.close(); }
      expect((await drainObservation(await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('doc:readme', 'title') }))).answers[0])
        .toMatchObject({ value: 'carol-edit', plurality: [expect.objectContaining({ causality: 'underdetermined' })] });
    } finally { await storage.close(); }

    const v20Manifest = V20_MANIFEST_SCHEMA.parse(JSON.parse(await readFile(join(V20_DIR, 'manifest.json'), 'utf8')));
    const v20Bundle = join(V20_DIR, v20Manifest.bundlePath);
    expect(createHash('sha256').update(await readFile(v20Bundle)).digest('hex')).toBe(v20Manifest.bundleSha256);
    const v20Repo = await mkdtemp(join(tmpdir(), 'warp-1132-v20-'));
    scratchDirs.push(v20Repo);
    git(v20Repo, ['init', '-q', '--initial-branch=fixture']);
    git(v20Repo, ['fetch', '-q', v20Bundle, 'refs/warp/*:refs/warp/*']);
    const v20Session = await V21MigrationSession.open(v20Repo);
    try { expect((await v20Session.migrate(v20Manifest.graph, new Map())).status).toBe('already-migrated'); } finally { await v20Session.close(); }
    expect(git(v20Repo, ['rev-parse', buildWriterRef(v20Manifest.graph, 'alice')])).toBe(v20Manifest.outcome.lateLaneCommit);
    const v20Storage = await GitStorage.open({ cwd: v20Repo });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const svcs = await requireGitCas(v20Storage).createConeDerivationServices({ timelineName: v20Manifest.graph, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
      const v20Exec = new ConeReadExecutor({ graph: v20Manifest.graph, access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane: v20Manifest.graph, store: svcs.store, feed: svcs.feed })) });
      expect((await drainObservation(await v20Exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('late:lane') }))).answers).toMatchObject([{ subject: 'late:lane', present: true }]);
    } finally { await v20Storage.close(); }

    const layoutRepo = await createCurrentReadRepo(openRepos, LANE, 'warp-1132-ac6-');
    const la1 = await appendCurrentReadPatch(layoutRepo, LANE, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('layout:node', new Dot('alice', 1)), new NodePropSet('layout:node', 'v', 1)] }));
    const writerBefore = git(layoutRepo.directory, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${LANE}/writers/`]);
    const layout6Blob = await layoutRepo.history.writeBlob('git-warp cone record trie\nlayout 6: legacy\n');
    await layoutRepo.history.updateRef(buildConeHeadRef(LANE), await layoutRepo.history.writeTree([`100644 blob ${layout6Blob}\tlayout`]));
    await expect(layoutRepo.store.readBasis(ConeBasisHead.forLane(LANE))).rejects.toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED' });
    const deriv = new FrontierDerivationService({ lane: LANE, store: layoutRepo.store, feed: layoutRepo.feed });
    const p1 = requireWitnessed(await deriv.verifyWitnessedFrontier({ frontier: new Map([['alice', la1.sha]]) }));
    const p2 = requireWitnessed(await deriv.verifyWitnessedFrontier({ frontier: new Map([['alice', la1.sha]]) }));
    expect(p1.derivation.root.equals(p2.derivation.root)).toBe(true);
    expect(p1.derivation.revision).toBe(p2.derivation.revision);
    expect(git(layoutRepo.directory, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${LANE}/writers/`])).toBe(writerBefore);
  }, TIMEOUT_MS);
});
