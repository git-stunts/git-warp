/**
 * #819, Baker Street F-14 (ruling F-8 of PR #1272: "a capability is not
 * disabled if another ingress path can activate it"): a saved state that
 * holds an owned fact is refused wherever it becomes a starting state.
 *
 * The producer is a runtime whose owned-reference admission is opened by
 * injection, as #821 will do: it commits an owned attach, materializes and
 * checkpoints, so the repository and the state cache hold saved states with
 * the owned fact. A runtime reopened with the default (closed) policy then
 * refuses each saved-state route it can reach with the typed obstruction
 * `E_GRAPH_REFERENCE_ADMISSION_CLOSED`. An open runtime reads the same saved
 * states, so nothing was lost.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import DotMint from '../../../src/domain/crdt/DotMint.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import OwnedGraphReference from '../../../src/domain/graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { WarpOpenOptions } from '../../../src/domain/warp/RuntimeHostBoot.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import WarpStateCachePort, { type WarpStateCoordinate, type WarpStateSnapshotRecord } from '../../../src/ports/WarpStateCachePort.ts';
import InMemoryGraphAdapter from '../../helpers/InMemoryGraphAdapter.ts';
import { writeThroughWarp } from '../../helpers/WarpSeed.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const GRAPH = 'events';
const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OPEN_GATE);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const OWNED_LAMPORT = 10;
type Repository = Awaited<ReturnType<typeof createTestRepo>>;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

/** A consumer-supplied state cache that several runtimes share. */
class SharedStateCache extends WarpStateCachePort {
  readonly records: WarpStateSnapshotRecord[] = [];
  #head: string | null = null;

  getExact(coordinate: WarpStateCoordinate): Promise<WarpStateSnapshotRecord | null> {
    return Promise.resolve(this.records.find((record) => sameCoordinate(record.coordinate, coordinate)) ?? null);
  }

  getBestCompatiblePredecessor(): Promise<WarpStateSnapshotRecord | null> {
    return Promise.resolve(null);
  }

  put(snapshot: WarpStateSnapshotRecord): Promise<WarpStateSnapshotRecord> {
    this.records.push(snapshot);
    return Promise.resolve(snapshot);
  }

  pin(snapshotId: string): Promise<WarpStateSnapshotRecord> {
    const record = this.records.find((candidate) => candidate.snapshotId === snapshotId);
    return record === undefined ? Promise.reject(new Error(`no snapshot ${snapshotId}`)) : Promise.resolve(record);
  }

  publishCheckpointHead(_graphName: string, snapshotId: string): Promise<void> {
    this.#head = snapshotId;
    return Promise.resolve();
  }

  resolveCheckpointHead(): Promise<WarpStateSnapshotRecord | null> {
    return Promise.resolve(this.records.find((record) => record.snapshotId === this.#head) ?? null);
  }

  pruneEvictable(): Promise<void> {
    return Promise.resolve();
  }
}

function sameCoordinate(left: WarpStateCoordinate, right: WarpStateCoordinate): boolean {
  return left.ceiling === right.ceiling && left.frontier.size === right.frontier.size
    && [...right.frontier].every(([writer, tip]) => left.frontier.get(writer) === tip);
}

/** A runtime on the default Git storage; `admission` and `stateCache` are injected only when given. */
async function gitRuntime(
  repository: Repository,
  writerId: string,
  injected: { readonly admission?: ReferenceAdmissionPolicy; readonly stateCache?: WarpStateCachePort } = {},
): Promise<RuntimeHost> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await RuntimeHost.open({
    persistence: repository.persistence, runtimeStorage: storage, graphName: GRAPH, writerId, codec: repository.codec, crypto: repository.crypto,
    checkpointPolicy: null,
    ...(injected.admission === undefined ? {} : { referenceAdmission: injected.admission }),
    ...(injected.stateCache === undefined ? {} : { stateCache: injected.stateCache }),
  });
}

/** Commits one owned attach on `user:alice` from the open-gate runtime `host`. */
async function commitOwnedAttach(host: RuntimeHost): Promise<void> {
  const state = host._cachedState ?? WarpState.empty();
  const builder = new PatchBuilder({
    persistence: host._persistence, graphName: GRAPH, writerId: host._writerId, lamport: OWNED_LAMPORT,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after(host._writerId, 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.attachReference(NodeRecord.fromLegacyNodeId('user:alice'), 'child', OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) }));
  await builder.commit();
}

/** A repository with `user:alice` and an owned attach on it, materialized by an open-gate producer. */
async function producedRepository(label: string, stateCache?: WarpStateCachePort): Promise<{ readonly repository: Repository; readonly producer: RuntimeHost }> {
  const repository = await createTestRepo(label);
  cleanups.push(async () => await repository.cleanup());
  await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [Intent.addNode({ subject: 'user:alice' })]);
  const producer = await gitRuntime(repository, 'mallory', { admission: OPEN_ADMISSION, ...(stateCache === undefined ? {} : { stateCache }) });
  await producer.materialize();
  await commitOwnedAttach(producer);
  await producer.materialize();
  expect(producer._cachedState?.references.facts().facts()).toHaveLength(1);
  return { repository, producer };
}


it('refuses the retained replay basis and checkpoint of an open-gate producer on reopen (#819, F-14)', async () => {
  const { repository, producer } = await producedRepository('graph-reference-saved-basis');
  await producer.createCheckpoint();

  const reader = await gitRuntime(repository, 'reader');
  const loadReplayBasis = vi.spyOn(reader._materializations, 'loadReplayBasis');
  await expect(reader.materialize()).rejects.toMatchObject(ADMISSION_CLOSED);
  // The retained materialization is tried before the checkpoint; its basis was the refused starting state.
  expect(loadReplayBasis).toHaveBeenCalled();
  expect(reader._cachedState).toBeNull();

  // The saved states are intact: an open runtime starts from them.
  const opened = await gitRuntime(repository, 'reader-open', { admission: OPEN_ADMISSION });
  await opened.materialize();
  expect(opened._cachedState?.references.facts().facts()).toHaveLength(1);
});

it('refuses a state-cache exact hit (seek) that holds an owned fact, and a temporal replay of its patch (#819, F-14; #1336)', async () => {
  const cache = new SharedStateCache();
  const { repository, producer } = await producedRepository('graph-reference-saved-cache', cache);
  await producer.materialize({ ceiling: OWNED_LAMPORT });
  await producer.createCheckpoint();
  expect(cache.records.some((record) => record.coordinate.ceiling === OWNED_LAMPORT)).toBe(true);
  expect(await cache.resolveCheckpointHead()).not.toBeNull();

  const reader = await gitRuntime(repository, 'reader', { stateCache: cache });
  await expect(reader.materialize({ ceiling: OWNED_LAMPORT })).rejects.toMatchObject(ADMISSION_CLOSED);
  await expect(reader.temporal.always('user:alice', () => true, { since: OWNED_LAMPORT }))
    .rejects.toMatchObject(ADMISSION_CLOSED);

  const opened = await gitRuntime(repository, 'reader-open', { admission: OPEN_ADMISSION, stateCache: cache });
  await opened.materialize({ ceiling: OWNED_LAMPORT });
  expect(opened._cachedState?.references.facts().facts()).toHaveLength(1);
  expect(await opened.temporal.always('user:alice', (snapshot) => snapshot.exists, { since: OWNED_LAMPORT })).toBe(true);
});

it('accepts only a real admission policy as an injected runtime option', () => {
  expect(() => new WarpOpenOptions({
    persistence: new InMemoryGraphAdapter(), graphName: GRAPH, writerId: 'writer',
    // @ts-expect-error a look-alike object is not a ReferenceAdmissionPolicy
    referenceAdmission: { requireState: () => undefined, requirePatch: () => undefined },
  })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARG' }));
});
