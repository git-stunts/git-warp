/**
 * #1657: a retained liveness root is the result of an earlier replay, and that
 * replay asked the policy of its own host. A host whose policy is closed must
 * refuse the root of a history that it refuses to replay, on one Git
 * repository. The descriptor of the root carries the mark, so a root over
 * admitted history still answers with no new replay.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import DotMint from '../../../src/domain/crdt/DotMint.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import type GraphReference from '../../../src/domain/graph/reference/GraphReference.ts';
import OwnedReferenceActivation from '../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { live, owned } from '../../helpers/graphReferenceFixtures.ts';
import { writeThroughWarp } from '../../helpers/WarpSeed.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const GRAPH = 'events';
const OPEN_GATE = OwnedReferenceActivation.forState({ open: true });
const OPEN = ReferenceAdmissionPolicy.of(OPEN_GATE);
const CLOSED = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: false }));
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
type Repository = Awaited<ReturnType<typeof createTestRepo>>;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function openHost(repository: Repository, referenceAdmission: ReferenceAdmissionPolicy): Promise<RuntimeHost> {
  const storage = new GitCasRepositoryAdapter({ plumbing: repository.plumbing, history: repository.persistence, clock: getDefaultRuntimeHostNodePorts().clock });
  cleanups.push(async () => await storage.close());
  return await RuntimeHost.open({
    persistence: repository.persistence, runtimeStorage: storage, graphName: GRAPH, writerId: 'reader',
    codec: repository.codec, crypto: repository.crypto, checkpointPolicy: null, referenceAdmission,
  });
}

/** A repository whose second writer adds node `secret` and attaches `reference` in one patch. */
async function repositoryWith(label: string, reference: GraphReference): Promise<Repository> {
  const repository = await createTestRepo(label);
  cleanups.push(async () => await repository.cleanup());
  await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [Intent.addNode({ subject: 'user:alice' })]);
  const host = await openHost(repository, OPEN);
  const state = reducePatches(await host._loadWriterPatches('alice'));
  const builder = new PatchBuilder({
    persistence: host._persistence, graphName: GRAPH, writerId: 'mallory', lamport: 10,
    versionVector: state.observedFrontier.clone(), dotMint: DotMint.after('mallory', 0), getCurrentState: () => state,
    expectedParentSha: null, patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec, referenceActivation: OPEN_GATE,
  });
  builder.addNode('secret');
  builder.attachReference(NodeRecord.fromLegacyNodeId('user:alice'), 'child', reference);
  await builder.commit();
  return repository;
}

const PRODUCERS: ReadonlyArray<[string, (host: RuntimeHost) => Promise<unknown>]> = [
  ['hasNode', async (host) => await host.hasNode('secret')],
  ['materialize', async (host) => await host.materialize()],
];

describe('a retained root under the policy of the host that reads it (#1657)', () => {
  it.each(PRODUCERS)('is refused by a closed host when an open host retained it with %s', async (label, produce) => {
    const repository = await repositoryWith(`retained-root-owned-${label.toLowerCase()}`, owned('team/child'));
    await produce(await openHost(repository, OPEN));

    await expect((await openHost(repository, CLOSED)).hasNode('secret')).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect((await openHost(repository, CLOSED)).getNodeProps('secret')).rejects.toMatchObject(ADMISSION_CLOSED);

    // The refusal leaves the root in place: another open host reads it, and reads no patch.
    const opened = await openHost(repository, OPEN);
    const readPatch = vi.spyOn(opened._patchJournal, 'readPatch');
    await expect(opened.hasNode('secret')).resolves.toBe(true);
    expect(readPatch).not.toHaveBeenCalled();
  });

  it.each(PRODUCERS)('is read under both policies, with no new replay, when %s retained it over admitted history', async (label, produce) => {
    const repository = await repositoryWith(`retained-root-live-${label.toLowerCase()}`, live('team/child'));
    await produce(await openHost(repository, OPEN));

    for (const admission of [CLOSED, OPEN]) {
      const reader = await openHost(repository, admission);
      const readPatch = vi.spyOn(reader._patchJournal, 'readPatch');
      await expect(reader.hasNode('secret')).resolves.toBe(true);
      expect(readPatch).not.toHaveBeenCalled();
    }
  });
});
