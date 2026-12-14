import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import GitStorage from '../../../src/application/GitStorage.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import NodePropertyQuestion from '../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../src/domain/api/WarpReadGrant.ts';
import type { SyncResponse } from '../../../src/domain/capabilities/SyncCapability.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import { createFrontier } from '../../../src/domain/services/Frontier.ts';
import { createEmptyState, reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import ConeReadExecutor from '../../../src/domain/services/read/ConeReadExecutor.ts';
import { applySyncResponse } from '../../../src/domain/services/sync/SyncProtocol.ts';
import type { DecodedPatch } from '../../../src/domain/services/sync/syncPatchLoader.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import V21MigrationSession from '../../../scripts/v20-to-v21/V21MigrationSession.ts';
import { accessOfGrant, drainObservation } from '../../helpers/CurrentReadGitFixture.ts';
import { readV19PreWorldlineManifest, restoreV19PreWorldlineFixture, withFixtureHost } from '../../helpers/V19PreWorldlineFixture.ts';
import { createTestRepo } from './helpers/setup.ts';

const OBSERVER = ObserverIdentity.of('person', 'bun-node-gate');
const PURPOSE = Purpose.of('acceptance', 'verify', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });
const scratchDirs: string[] = [];

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
function wirePatch(writer: string, ops: readonly object[]): DecodedPatch {
  // @ts-expect-error raw wire fixture for sync ingress verification
  return { schema: 2, writer, lamport: 1, context: {}, ops };
}

describe('API: Add-dot admission and v19 migration gate (#1132)', () => {
  afterEach(async () => {
    for (const dir of scratchDirs.splice(0)) { await rm(dir, { recursive: true, force: true }); }
  });

  it('refuses E_PATCH_FOREIGN_ADD_DOT on sync ingress and accepts valid gapped counters and cross-writer removes', async () => {
    const repo = await createTestRepo('gate-1132');
    try {
      const alice = await repo.openGraph('admission', 'alice');
      const foreign: SyncResponse = {
        type: 'sync-response', frontier: { bob: 'a'.repeat(40) },
        patches: [{ writerId: 'bob', sha: 'a'.repeat(40), patch: wirePatch('bob', [{ type: 'NodeAdd', node: 'forged', dot: { writerId: 'alice', counter: 5 } }]) }],
      };
      expect(() => applySyncResponse(foreign, createEmptyState(), createFrontier())).toThrow(expect.objectContaining({ code: 'E_PATCH_FOREIGN_ADD_DOT' }));
      await expect(alice.syncWith({ processSyncRequest: () => Promise.resolve(foreign) })).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
      const p1 = new Patch({ writer: 'alice', lamport: 1, context: { alice: 19 }, ops: [new NodeAdd('gapped', new Dot('alice', 3)), new NodeAdd('kept', new Dot('alice', 19))] });
      const p2 = new Patch({ writer: 'bob', lamport: 2, context: { alice: 19, bob: 7 }, ops: [new NodeRemove('gapped', ['alice:3']), new NodeAdd('peer', new Dot('bob', 7))] });
      expect([...reducePatches([{ patch: p1, sha: 'b'.repeat(40) }, { patch: p2, sha: 'c'.repeat(40) }]).nodeAlive.elements()].sort()).toEqual(['kept', 'peer']);
    } finally { await repo.cleanup(); }
  });

  it('refuses unmigrated v19/pre-worldline and preserves lane SHAs with cone reads after migration', async () => {
    const repository = await restoreV19PreWorldlineFixture(await readV19PreWorldlineManifest());
    scratchDirs.push(repository);
    await expect(withFixtureHost(repository, 'golden', 'reader', async (host) => await host.materialize())).rejects.toMatchObject({ code: 'E_SUBSTRATE_MIGRATION_REQUIRED' });

    const beforeShas = new Map<string, string>();
    const graphs: readonly string[] = ['golden', 'counter-reset'];
    for (const graph of graphs) {
      for (const line of git(repository, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${graph}/writers/`]).split('\n')) {
        const [ref, sha] = line.split(' ');
        if (ref !== undefined && sha !== undefined) { beforeShas.set(ref, sha); }
      }
    }
    expect(beforeShas.size).toBeGreaterThan(0);
    const session = await V21MigrationSession.open(repository);
    try {
      expect((await session.migrate('golden', new Map())).status).toBe('migrated');
      expect((await session.migrate('counter-reset', new Map())).status).toBe('migrated');
    } finally { await session.close(); }
    for (const [ref, sha] of beforeShas) { expect(git(repository, ['rev-parse', ref]), ref).toBe(sha); }

    const storage = await GitStorage.open({ cwd: repository });
    try {
      const ports = getDefaultRuntimeHostNodePorts();
      const rt = resolveWarpStorage(storage).runtimeStorage;
      if (!(rt instanceof GitCasRepositoryAdapter)) { throw new Error('expected GitCasRepositoryAdapter'); }
      const cases: readonly (readonly [string, NodePropertyQuestion | NodeQuestion, { readonly value?: string; readonly present?: boolean }])[] = [
        ['golden', new NodePropertyQuestion('doc:readme', 'title'), { value: 'Read me' }],
        ['counter-reset', new NodeQuestion('item:001'), { present: true }],
      ];
      for (const [lane, question, expected] of cases) {
        const svcs = await rt.createConeDerivationServices({ timelineName: lane, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec, random: ports.random });
        const exec = new ConeReadExecutor({ graph: lane, access: accessOfGrant(GRANT), cone: () => Promise.resolve(ConeLaneBasis.ofLane({ lane, store: svcs.store, feed: svcs.feed })) });
        const res = await drainObservation(await exec.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question }));
        expect(res.receipt).toMatchObject({ status: 'completed' });
        expect(res.answers[0]).toMatchObject(expected);
      }
    } finally { await storage.close(); }
  }, 180_000);
});
