/**
 * #819, Baker Street F-8 (ruling M6 of #1200 on every admission path): a
 * patch with an owned graph reference that reaches the repository by another
 * path (here: a writer whose activation gate was opened, as another build or a
 * peer could have) is imported history. With the gate closed, reopening and
 * materializing the graph on the default Git runtime (session replay) is
 * refused with the typed obstruction. The patch bytes stay in the writer
 * chain, and an injected open policy admits the same history. External live
 * references keep working end to end.
 */

import { afterEach, expect, it } from 'vitest';
import { GitStorage, LiveGraphReference, UnpublishedWriteReceipt, Warp, WarpAccessPort, WarpAddress, WarpWriteGrant } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import DotMint from '../../../src/domain/crdt/DotMint.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import OwnedGraphReference from '../../../src/domain/graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import ReferenceAttach from '../../../src/domain/types/ops/ReferenceAttach.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { writeThroughWarp } from '../../helpers/WarpSeed.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const GRAPH = 'events';
const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
type Repository = Awaited<ReturnType<typeof createTestRepo>>;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

/** A runtime on the default Git trie storage, so materialization uses session replay. */
async function sessionRuntime(repository: Repository, writerId: string): Promise<RuntimeHost> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await RuntimeHost.open({
    persistence: repository.persistence, runtimeStorage: storage, graphName: GRAPH, writerId, codec: repository.codec, crypto: repository.crypto,
  });
}

/** Commits one owned attach on `user:alice` as writer `mallory`, through a builder whose activation gate is open. */
async function importOwnedAttach(repository: Repository): Promise<void> {
  const host = await sessionRuntime(repository, 'mallory');
  await host.materialize();
  const state = host._cachedState ?? WarpState.empty();
  const builder = new PatchBuilder({
    persistence: host._persistence, graphName: GRAPH, writerId: 'mallory', lamport: 10,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after('mallory', 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.attachReference(NodeRecord.fromLegacyNodeId('user:alice'), 'child', OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) }));
  await builder.commit();
}

/** Grants every write, so the receipt shows what the cone write path decides. */
class GrantingWriteAccess extends WarpAccessPort {
  override authorizeWrite(request: { readonly writer: string }): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({ authority: `test:${request.writer}`, budget: { records: 4096, bytes: 16_777_216, work: 1_000_000 } }));
  }
}

it('refuses a public write on imported owned history with the admission code and no rebuild hint (#819, F-24)', async () => {
  const repository = await createTestRepo('graph-reference-admission-write');
  cleanups.push(async () => await repository.cleanup());
  await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [Intent.addNode({ subject: 'user:alice' })]);
  await importOwnedAttach(repository);

  const warp = await Warp.open(WarpAddress.of(GitStorage.at(repository.tempDir), GRAPH), new GrantingWriteAccess());
  try {
    const receipt = await warp.as('alice').execute([Intent.addNode({ subject: 'user:bob' })]);
    if (!(receipt instanceof UnpublishedWriteReceipt)) {
      throw new TypeError(`expected an UnpublishedWriteReceipt, got ${receipt.constructor.name}`);
    }
    expect(receipt.cause).toBe('E_GRAPH_REFERENCE_ADMISSION_CLOSED');
    expect(receipt.repairHints.map((hint) => hint.code)).toEqual(['await_owned_reference_admission']);
  } finally {
    await warp.close();
  }
});

it('refuses to materialize imported owned history after reopen, keeps the patch, and admits it under an open policy (#819, F-8)', async () => {
  const repository = await createTestRepo('graph-reference-admission');
  cleanups.push(async () => await repository.cleanup());
  await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [Intent.addNode({ subject: 'user:alice' })]);
  await writeThroughWarp(repository.tempDir, GRAPH, 'bob',
    intent.node.attachReference({ subject: 'user:alice', slot: 'mirror', reference: LiveGraphReference.of({ graph: 'team/live' }) }));

  // External live references are unaffected: the default runtime materializes them with the gate closed.
  const before = await sessionRuntime(repository, 'reader');
  await before.materialize();
  expect(before._cachedState?.references.liveRegisters()).toHaveLength(1);

  await importOwnedAttach(repository);
  const reopened = await sessionRuntime(repository, 'reader');
  await expect(reopened.materialize()).rejects.toMatchObject(ADMISSION_CLOSED);

  // The causal evidence is kept: the owned patch is still in the writer chain and still decodes.
  const reader = await repository.openGraph(GRAPH, 'oracle');
  const imported = await reader.getWriterPatches('mallory');
  expect(imported).toHaveLength(1);
  expect(imported[0]?.patch.ops.some((op) => op instanceof ReferenceAttach)).toBe(true);

  // #821's open policy admits the same history; the closed default refuses it in memory too.
  const entries = [...await reader.getWriterPatches('alice'), ...await reader.getWriterPatches('bob'), ...imported];
  expect(() => reducePatches(entries, WarpState.empty())).toThrow(expect.objectContaining(ADMISSION_CLOSED));
  const opened = reducePatches(entries, WarpState.empty(), { admission: ReferenceAdmissionPolicy.of(OPEN_GATE) });
  expect(opened.references.facts().facts()).toHaveLength(1);
  expect(opened.references.liveRegisters()).toHaveLength(1);
});
