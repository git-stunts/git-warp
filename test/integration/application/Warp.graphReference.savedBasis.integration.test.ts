/**
 * #1310 (F-28 and F-29 of PR #1272, rulings issuecomment-7414903894 and
 * issuecomment-7420032234): reads over saved checkpoint and cone bases
 * refuse owned graph reference facts while owned admission is closed.
 *
 * - Checkpoint bases: checkpoint creation writes the `eg-owned-references`
 *   trailer in the checkpoint commit when the state holds an owned fact. The
 *   legacy checkpoint-tail read refuses a marked checkpoint from its bounded
 *   basis and never loads checkpoint state. A closed runtime cannot write an
 *   unmarked checkpoint over owned history. #814 removes the mark with the
 *   legacy checkpoint path.
 * - Cone bases: a basis that an open fold published carries an owned mark in
 *   its Git tree, and a closed cone advance refuses it.
 *
 * Each saved state is written by a runtime whose admission is opened by
 * injection, as #821 will do, and read by a runtime with the default
 * (closed) policy.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { GitStorage, Runtime } from '../../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveConeWrites, resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import { createObserver } from '../../../src/domain/api/ObserverRuntime.ts';
import type { ReadingValue } from '../../../src/domain/api/ObservedReading.ts';
import LegacyReading from '../../../src/domain/api/Reading.ts';
import DotMint from '../../../src/domain/crdt/DotMint.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import OwnedGraphReference from '../../../src/domain/graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { openWarpWorldline, type default as WarpWorldline } from '../../../src/domain/WarpWorldline.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeOwnedReferenceObstruction from '../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import CheckpointTailBasisVerifier from '../../../src/domain/services/optic/CheckpointTailBasisVerifier.ts';
import WorldlineOptic from '../../../src/domain/services/optic/WorldlineOptic.ts';
import { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const LANE = 'events';
const HUB = 'node:hub';
const STATUS = 'ready';
const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OPEN_GATE);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const CHECKPOINT_READS = 3;
type Repository = Awaited<ReturnType<typeof createTestRepo>>;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

/** A runtime on the default Git storage; `admission` is injected only when given. */
async function gitRuntime(repository: Repository, writerId: string, admission?: ReferenceAdmissionPolicy): Promise<RuntimeHost> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await RuntimeHost.open({
    persistence: repository.persistence, runtimeStorage: storage, graphName: LANE, writerId, codec: repository.codec, crypto: repository.crypto,
    checkpointPolicy: null, ...(admission === undefined ? {} : { referenceAdmission: admission }),
  });
}

/** A worldline on the default Git storage with the default (closed) admission. */
async function gitWorldline(repository: Repository, writerId: string): Promise<WarpWorldline> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await openWarpWorldline({
    persistence: repository.persistence, runtimeStorage: storage, worldlineName: LANE, writerId, codec: repository.codec, crypto: repository.crypto,
    checkpointPolicy: null,
  });
}

/** A repository with HUB and `status=ready`, written with the gate closed. */
async function seededRepository(label: string): Promise<Repository> {
  const repository = await createTestRepo(label);
  cleanups.push(async () => await repository.cleanup());
  const seed = await gitRuntime(repository, 'alice');
  await seed.patch((patch) => {
    patch.addNode(HUB).setProperty(HUB, 'status', STATUS);
  });
  await seed.materialize();
  return repository;
}

/** Commits, from an open-gate runtime, one owned attach on HUB, and checkpoints the state that holds it; the checkpoint SHA. */
async function checkpointOwnedFact(repository: Repository): Promise<string> {
  const producer = await commitOwnedAttach(repository);
  await producer.materialize();
  expect(producer._cachedState?.references.facts().facts()).toHaveLength(1);
  return await producer.createCheckpoint();
}

/** Commits, from an open-gate runtime, one owned attach on HUB; the producer. */
async function commitOwnedAttach(repository: Repository): Promise<RuntimeHost> {
  const producer = await gitRuntime(repository, 'mallory', OPEN_ADMISSION);
  await producer.materialize();
  const state = producer._cachedState ?? WarpState.empty();
  const builder = new PatchBuilder({
    persistence: producer._persistence, graphName: LANE, writerId: 'mallory', lamport: 10,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after('mallory', 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: producer._patchJournal, commitMessageCodec: producer._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.attachReference(NodeRecord.fromLegacyNodeId(HUB), 'child', OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) }));
  await builder.commit();
  return producer;
}

/** Opens the lane's cone basis on the Git store, as the write path composes it, and runs `use` on it. */
async function withLaneBasis<T>(repository: Repository, admission: ReferenceAdmissionPolicy | null, use: (basis: ConeLaneBasis) => Promise<T>): Promise<T> {
  const storage = await GitStorage.open({ cwd: repository.tempDir });
  try {
    const ports = getDefaultRuntimeHostNodePorts();
    const git = resolveConeWrites(storage);
    const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
      timelineName: LANE, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
    });
    try {
      const store = new GitConeRecordStoreAdapter({ history: git.history, codec: ports.codec, random: ports.random });
      const feed = new GitConePatchFeedAdapter({ history: git.history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec });
      return await use(ConeLaneBasis.ofLane({ lane: LANE, store, feed, ...(admission === null ? {} : { admission }) }));
    } finally {
      await services.materializations.close();
    }
  } finally {
    await storage.close();
  }
}

/** One public Observer read of HUB's status through `Runtime.open` → `lane.observe`. */
async function observeStatus(repository: Repository): Promise<ReadingValue> {
  const runtime = await Runtime.open({ at: repository.tempDir, writer: 'reader' });
  try {
    const observer = createObserver<ReadingValue>('events.status-of', LegacyReading.property({ subject: HUB, key: 'status' }), (value) => value);
    return (await (await runtime.lane(LANE)).observe(observer).one()).value;
  } finally {
    await runtime.close();
  }
}

it('refuses the legacy checkpoint-tail Observer read over a checkpoint that an open runtime wrote with an owned fact (F-28)', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint');
  await checkpointOwnedFact(repository);

  const closed = new WorldlineOptic({ source: await gitRuntime(repository, 'reader-closed') });
  await expect(closed.node(HUB).prop('status').read()).rejects.toMatchObject(ADMISSION_CLOSED);
  await expect(observeStatus(repository)).rejects.toMatchObject(ADMISSION_CLOSED);

  // The checkpoint is intact: an open runtime reads it.
  const opened = new WorldlineOptic({ source: await gitRuntime(repository, 'reader-open', OPEN_ADMISSION) });
  expect((await opened.node(HUB).prop('status').read()).value).toBe(STATUS);
});

it('marks the checkpoint at creation, and refuses it on the bounded read without loading checkpoint state', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint-mark');
  const checkpointSha = await checkpointOwnedFact(repository);
  expect(await repository.persistence.showNode(checkpointSha)).toContain('eg-owned-references: held');

  const reader = await gitRuntime(repository, 'reader');
  const fullLoads = vi.spyOn(reader._checkpointStore, 'loadCheckpoint');
  const basisLoads = vi.spyOn(reader._checkpointStore, 'loadBasis');
  const optic = new WorldlineOptic({ source: reader });
  for (let read = 0; read < CHECKPOINT_READS; read += 1) {
    await expect(optic.node(HUB).prop('status').read()).rejects.toMatchObject(ADMISSION_CLOSED);
  }

  expect(fullLoads).not.toHaveBeenCalled();
  expect(basisLoads).toHaveBeenCalledTimes(CHECKPOINT_READS);
});

it('reads an unmarked checkpoint on the bounded read without loading checkpoint state', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint-unmarked');
  const writer = await gitRuntime(repository, 'alice');
  await writer.materialize();
  const checkpointSha = await writer.createCheckpoint();
  expect(await repository.persistence.showNode(checkpointSha)).not.toContain('eg-owned-references');

  const reader = await gitRuntime(repository, 'reader');
  const fullLoads = vi.spyOn(reader._checkpointStore, 'loadCheckpoint');
  const optic = new WorldlineOptic({ source: reader });
  for (let read = 0; read < CHECKPOINT_READS; read += 1) {
    expect((await optic.node(HUB).prop('status').read()).value).toBe(STATUS);
  }

  expect(fullLoads).not.toHaveBeenCalled();
});

it('refuses a marked checkpoint in the basis verifier before it admits the basis (Baker Street F-3)', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint-verifier');
  const checkpointSha = await checkpointOwnedFact(repository);

  const closed = new CheckpointTailBasisVerifier({ source: await gitRuntime(repository, 'reader-closed') });
  await expect(closed.verify()).rejects.toMatchObject(ADMISSION_CLOSED);
  const opened = new CheckpointTailBasisVerifier({ source: await gitRuntime(repository, 'reader-open', OPEN_ADMISSION) });
  expect((await opened.verify()).checkpointSha).toBe(checkpointSha);
});

it('refuses a marked checkpoint on the fork basis, and neither materializes nor writes a checkpoint (Baker Street F-3)', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint-fork');
  const checkpointSha = await checkpointOwnedFact(repository);

  const worldline = await gitWorldline(repository, 'fork-reader');
  await expect(worldline.prepareForkOpticBasis()).rejects.toMatchObject(ADMISSION_CLOSED);
  // The mark refusal itself, not a refused fallback materialize.
  await expect(worldline.prepareForkOpticBasis()).rejects.toThrow(`Saved checkpoint ${checkpointSha} holds owned graph reference facts`);
  expect(await (await gitRuntime(repository, 'head-reader'))._checkpointStore.resolveHead(LANE)).toBe(checkpointSha);
});

/**
 * Why an unmarked checkpoint holds no owned fact. Before #1272 no patch
 * could carry an owned attach. From #1272 on, a runtime with the default
 * (closed) admission refuses owned history when it materializes, and it
 * checkpoints only its materialized state, so it cannot write a checkpoint
 * that holds an owned fact. Only a runtime whose admission is opened by
 * internal injection can, and from this repair on it marks the checkpoint.
 */
it('cannot write a checkpoint over owned history while admission is closed, so it writes no unmarked owned checkpoint', async () => {
  const repository = await seededRepository('graph-reference-saved-checkpoint-closed-writer');
  await commitOwnedAttach(repository);

  const closed = await gitRuntime(repository, 'closed-writer');
  await expect(closed.materialize()).rejects.toMatchObject(ADMISSION_CLOSED);
  await expect(closed.createCheckpoint()).rejects.toMatchObject({ code: 'E_NO_STATE' });
  expect(await closed._checkpointStore.resolveHead(LANE)).toBeNull();
});

it('refuses both saved bases of a store that holds an open checkpoint and an open cone basis (F-28, F-29)', async () => {
  const repository = await seededRepository('graph-reference-saved-mixed');
  await checkpointOwnedFact(repository);
  const folded = await withLaneBasis(repository, OPEN_ADMISSION, async (basis) => await basis.advance());
  expect(folded).toBeInstanceOf(ConeBasis);

  // F-29: no writer is behind, so before #1310 the closed cone answered from the open-folded basis.
  const refused = await withLaneBasis(repository, null, async (basis) => await basis.advance());
  expect(refused).toBeInstanceOf(ConeOwnedReferenceObstruction);
  expect(refused instanceof ConeOwnedReferenceObstruction ? refused.code : null).toBe(ADMISSION_CLOSED.code);

  const closed = new WorldlineOptic({ source: await gitRuntime(repository, 'reader-closed') });
  await expect(closed.node(HUB).prop('status').read()).rejects.toMatchObject(ADMISSION_CLOSED);

  // An open cone still reads the marked basis.
  expect(await withLaneBasis(repository, OPEN_ADMISSION, async (basis) => await basis.advance())).toBeInstanceOf(ConeBasis);
});
