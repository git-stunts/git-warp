/**
 * #819, Baker Street F-23 (ruling F-8 of PR #1272: one rule on every path, a
 * refused patch is never partly applied): the public Observer read refuses a
 * checkpoint-tail patch that holds an owned graph reference while the gate is
 * closed, with the error that canonical `materialize()` throws.
 *
 * The tail patch holds a property write and an owned attach on the same
 * node. It comes from a writer whose activation gate was opened, as a peer or
 * #821 could write it, and it reaches the repository as an ordinary writer
 * ref. Before this repair the Observer read returned the property value of
 * the refused patch with receipt `completed`. An injected open policy admits
 * the same patch on the same checkpoint-tail reader, and a live attach keeps
 * working on the public read.
 */

import { afterEach, expect, it } from 'vitest';
import { createEntityAdmissionInventoryObserver } from '../../../advanced.ts';
import { Runtime } from '../../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { createObserver } from '../../../src/domain/api/ObserverRuntime.ts';
import type { ReadingValue } from '../../../src/domain/api/ObservedReading.ts';
import LegacyReading from '../../../src/domain/api/Reading.ts';
import DotMint from '../../../src/domain/crdt/DotMint.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import LiveGraphReference from '../../../src/domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../../src/domain/graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import WorldlineOptic from '../../../src/domain/services/optic/WorldlineOptic.ts';
import { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const LANE = 'events';
const HUB = 'node:hub';
const OWNED_VALUE = 'from-owned-patch';
const LIVE_VALUE = 'from-live-patch';
const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OPEN_GATE);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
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

/** A repository whose checkpoint holds HUB with `status=ready` and an edge, all written with the gate closed. */
async function checkpointedRepository(label: string): Promise<Repository> {
  const repository = await createTestRepo(label);
  cleanups.push(async () => await repository.cleanup());
  const seed = await gitRuntime(repository, 'alice');
  await seed.patch((patch) => {
    patch.addNode(HUB).setProperty(HUB, 'status', 'ready').addNode('node:n').addEdge(HUB, 'node:n', 'contains');
  });
  await seed.materialize();
  await seed.createCheckpoint();
  return repository;
}

/** Commits, as writer `mallory` after the checkpoint, one patch with a property write on HUB and an attach on HUB. */
async function commitTailPatch(repository: Repository, kind: 'owned' | 'live', status: string): Promise<void> {
  const host = await gitRuntime(repository, 'mallory');
  await host.materialize();
  const state = host._cachedState ?? WarpState.empty();
  const builder = new PatchBuilder({
    persistence: host._persistence, graphName: LANE, writerId: 'mallory', lamport: 10,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after('mallory', 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.setProperty(HUB, 'status', status);
  const reference = kind === 'owned'
    ? OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) })
    : LiveGraphReference.of({ graph: 'team/live' });
  builder.attachReference(NodeRecord.fromLegacyNodeId(HUB), 'child', reference);
  await builder.commit();
}

function statusObserver() {
  return createObserver<ReadingValue>('events.status-of', LegacyReading.property({ subject: HUB, key: 'status' }), (value) => value);
}

function neighborhoodObserver() {
  return createObserver<ReadingValue>('events.neighborhood-of', LegacyReading.neighborhood({
    subject: HUB, direction: 'out', labels: ['contains'], limit: 10,
  }), (value) => value);
}

/** One public Observer read through `Runtime.open` → `lane.observe`; the reading value and receipt status. */
async function observe(at: string, observer: ReturnType<typeof statusObserver>): Promise<{ readonly value: ReadingValue; readonly status: string }> {
  const runtime = await Runtime.open({ at, writer: 'reader' });
  try {
    const observation = (await runtime.lane(LANE)).observe(observer);
    const reading = await observation.one();
    return { value: reading.value, status: (await observation.receipt).status };
  } finally {
    await runtime.close();
  }
}

it('refuses the public Observer read of a tail patch with an owned attach, as canonical materialize does (#819, F-23)', async () => {
  const repository = await checkpointedRepository('graph-reference-observer-owned');
  await commitTailPatch(repository, 'owned', OWNED_VALUE);

  // Control: canonical materialization refuses the same history.
  await expect((await gitRuntime(repository, 'canonical')).materialize()).rejects.toMatchObject(ADMISSION_CLOSED);

  await expect(observe(repository.tempDir, statusObserver())).rejects.toMatchObject(ADMISSION_CLOSED);
  await expect(observe(repository.tempDir, neighborhoodObserver())).rejects.toMatchObject(ADMISSION_CLOSED);
});

it('admits the same tail patch on the checkpoint-tail reader only when admission is open (#819, F-23)', async () => {
  const repository = await checkpointedRepository('graph-reference-observer-open');
  await commitTailPatch(repository, 'owned', OWNED_VALUE);

  const closed = new WorldlineOptic({ source: await gitRuntime(repository, 'reader-closed') });
  await expect(closed.node(HUB).prop('status').read()).rejects.toMatchObject(ADMISSION_CLOSED);

  const opened = new WorldlineOptic({ source: await gitRuntime(repository, 'reader-open', OPEN_ADMISSION) });
  expect((await opened.node(HUB).prop('status').read()).value).toBe(OWNED_VALUE);
});

it('refuses the public entity admission inventory over a patch that admits an entity and attaches an owned reference (#819, F-25)', async () => {
  const repository = await checkpointedRepository('graph-reference-observer-inventory');
  const host = await gitRuntime(repository, 'mallory');
  await host.materialize();
  const state = host._cachedState ?? WarpState.empty();
  const builder = new PatchBuilder({
    persistence: host._persistence, graphName: LANE, writerId: 'mallory', lamport: 10,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after('mallory', 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.addEntity('capture:owned', { body: 'from-owned-patch' });
  builder.attachReference(NodeRecord.fromLegacyNodeId(HUB), 'child', OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) }));
  await builder.commit();

  const runtime = await Runtime.open({ at: repository.tempDir, writer: 'reader' });
  try {
    const observation = (await runtime.lane(LANE)).observe(createEntityAdmissionInventoryObserver('events.inventory'));
    const listed: string[] = [];
    for await (const reading of observation) {
      listed.push(reading.value.representation.subject);
    }
    // The inventory reports every expected failure as an obstructed receipt whose reason is the error code.
    expect(listed).not.toContain('capture:owned');
    expect(await observation.receipt).toMatchObject({ status: 'obstructed', reason: ADMISSION_CLOSED.code });
  } finally {
    await runtime.close();
  }
});

it('keeps the public Observer read of a tail patch with a live attach (#819, F-23)', async () => {
  const repository = await checkpointedRepository('graph-reference-observer-live');
  await commitTailPatch(repository, 'live', LIVE_VALUE);

  await expect(observe(repository.tempDir, statusObserver())).resolves.toEqual({ value: LIVE_VALUE, status: 'completed' });
  await expect(observe(repository.tempDir, neighborhoodObserver())).resolves.toMatchObject({ status: 'completed' });
});
