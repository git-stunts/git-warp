/**
 * #819 / #1283 (Baker Street F-1, F-2): a graph that holds a public live
 * reference materializes on the default Git runtime. That runtime has trie
 * storage, so materialization runs the session replay. The reference must
 * survive materialize, checkpoint, reopen and replay of later patches, and
 * the documented `git warp repair --action materialization` must complete.
 *
 * Oracle: the in-memory reducer over the same persisted patches.
 */

import { afterEach, expect, it } from 'vitest';
import { LiveGraphReference } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import prepareMaterialization from '../../../bin/cli/commands/MaterializationRepair.ts';
import { closeCliStorages } from '../../../bin/cli/shared.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import AttachmentKey from '../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import LiveSlotOccupant from '../../../src/domain/graph/reference/LiveSlotOccupant.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { writeThroughWarp } from '../../helpers/WarpSeed.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const GRAPH = 'events';
const ALICE = NodeRecord.fromLegacyNodeId('user:alice');
const SLOT = new AttachmentKey('child');
type Repository = Awaited<ReturnType<typeof createTestRepo>>;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function repositoryWithLiveReference(label: string): Promise<Repository> {
  const repository = await createTestRepo(label);
  cleanups.push(async () => await repository.cleanup());
  await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [Intent.addNode({ subject: 'user:alice' })]);
  const attach = await writeThroughWarp(repository.tempDir, GRAPH, 'bob',
    intent.node.attachReference({ subject: 'user:alice', slot: 'child', reference: LiveGraphReference.of({ graph: 'team/live' }) }));
  expect(attach.outcome.kind).toBe('derived');
  return repository;
}

/** A runtime on the default Git trie storage, so materialization uses session replay. */
async function sessionRuntime(repository: Repository): Promise<RuntimeHost> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await RuntimeHost.open({
    persistence: repository.persistence, runtimeStorage: storage, graphName: GRAPH, writerId: 'reader', codec: repository.codec, crypto: repository.crypto,
  });
}

function liveTarget(state: WarpState | null): string {
  const reading = state?.references.slot(ALICE, SLOT);
  return reading instanceof LiveSlotOccupant ? reading.reference.graph.toString() : String(reading?.constructor.name);
}

async function inMemory(repository: Repository, writers: readonly string[]): Promise<WarpState> {
  const graph = await repository.openGraph(GRAPH, 'oracle');
  const entries: Array<Awaited<ReturnType<typeof graph.getWriterPatches>>[number]> = [];
  for (const writer of writers) {
    entries.push(...await graph.getWriterPatches(writer));
  }
  return reducePatches(entries, WarpState.empty());
}

it('materializes a public live reference through session replay, then keeps it through checkpoint, reopen and replay (#1283)', async () => {
  const repository = await repositoryWithLiveReference('graph-reference-session');
  const first = await sessionRuntime(repository);
  await first.materialize();
  expect(liveTarget(first._cachedState)).toBe('team/live');
  await first.createCheckpoint();

  // A later patch after the checkpoint: the reopened runtime starts from the checkpoint and replays it in a session.
  // It does not touch the slot, so only the checkpoint base can supply the reference.
  await writeThroughWarp(repository.tempDir, GRAPH, 'carol', [Intent.addNode({ subject: 'user:carol' })]);
  const reopened = await sessionRuntime(repository);
  await reopened.materialize();

  const oracle = await inMemory(repository, ['alice', 'bob', 'carol']);
  expect(reopened._cachedState?.nodeAlive.contains('user:carol')).toBe(true);
  expect(liveTarget(reopened._cachedState)).toBe('team/live');
  expect(liveTarget(reopened._cachedState)).toBe(liveTarget(oracle));
  expect(reopened._cachedState?.references.liveRegisters()).toEqual(oracle.references.liveRegisters());
});

it('completes git warp repair --action materialization on a graph with a public live reference (#1283)', async () => {
  const repository = await repositoryWithLiveReference('graph-reference-repair');
  const options = { repo: repository.tempDir, lane: GRAPH, json: true, jsonl: false, writer: 'reader', writerExplicit: true, help: false };
  try {
    await expect(prepareMaterialization(options, GRAPH)).resolves.toMatchObject({ status: 'completed' });
  } finally {
    await closeCliStorages();
  }
});
