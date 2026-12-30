/**
 * What a repository that the released v20.0.0 package wrote meets on this
 * runtime (#1648). v20 wrote its checkpoints with lifecycle schema 2, whose
 * receipt does not tell which dots are tombstoned, and without an admission
 * epoch. This runtime never reads such a checkpoint as one without
 * tombstones: the repository needs `git-warp-v20-to-v21` first, and that
 * migration rebuilds the checkpoint from the patches.
 *
 * Oracle: the answers of the v20 package itself, before the migration.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runV21MigrationCli } from '../../../scripts/v20-to-v21/migrate.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { openDefaultGitPlumbing } from '../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import type { PropValue } from '../../../src/domain/types/PropValue.ts';
import { withGitStorageHost } from '../../helpers/GitStorageJournalFixture.ts';

const FIXTURE = resolve(import.meta.dirname, '../../fixtures/v20-reader');
const LANE = 'todos';
const directories: string[] = [];

function git(at: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: at, encoding: 'utf8' }).trim();
}

type V20Result =
  | Readonly<{ outcome: string }>
  | Readonly<{ repaired: boolean }>
  | Readonly<{ error: string }>
  | Readonly<{ status: string; reason: string | null; values: readonly string[] }>;
type NodeReading = Readonly<{ kind: string; alive: boolean; title: PropValue | null }>;
type Basis = Awaited<ReturnType<ReturnType<GitCasRepositoryAdapter['createMigrationStorageServices']>['checkpoints']['loadBasis']>>;

/** Runs one operation of the released v20 package in its own process. */
function v20(args: readonly string[]): V20Result {
  return JSON.parse(execFileSync(process.execPath, [join(FIXTURE, 'V20Reader.mjs'), ...args], { cwd: FIXTURE, encoding: 'utf8' }));
}

async function emptyRepository(): Promise<string> {
  const at = await mkdtemp(join(tmpdir(), 'warp-v20-tail-'));
  directories.push(at);
  git(at, ['init', '--quiet']);
  git(at, ['config', 'user.name', 'v20 witness']);
  git(at, ['config', 'user.email', 'v20@example.invalid']);
  return at;
}

/** v20 checkpoints two nodes, then adds one and removes one as tail. */
async function v20Repository(): Promise<string> {
  const at = await emptyRepository();
  expect(v20(['write', at, 'alice', 'keep', 'kept'])).toEqual({ outcome: 'derived' });
  expect(v20(['write', at, 'alice', 'gone', 'lost'])).toEqual({ outcome: 'derived' });
  expect(v20(['repair', at])).toEqual({ repaired: true });
  expect(v20(['write', at, 'bob', 'late', 'added'])).toEqual({ outcome: 'derived' });
  expect(v20(['remove', at, 'bob', 'gone'])).toEqual({ outcome: 'derived' });
  return at;
}

async function reads(at: string, nodes: readonly string[]): Promise<Readonly<Record<string, NodeReading>>> {
  return await withGitStorageHost(at, 'reader', async (host) => {
    const seen: Record<string, NodeReading> = {};
    for (const node of nodes) {
      const { alive, readIdentity } = await host.worldline().optic().node(node).read();
      const title = await host.worldline().optic().node(node).prop('title').read();
      seen[node] = { kind: readIdentity.kind, alive, title: title.value ?? null };
    }
    return seen;
  }, LANE);
}

/** Loads the checkpoint head as a basis with the services of the migration, which have no substrate gate. */
async function loadCheckpointBasis(at: string): Promise<Basis> {
  const { codec, crypto, commitMessageCodec, clock } = getDefaultRuntimeHostNodePorts();
  const plumbing = await openDefaultGitPlumbing(at);
  const history = new GitTimelineHistoryAdapter({ plumbing });
  const repository = new GitCasRepositoryAdapter({ plumbing, history, clock });
  try {
    const { checkpoints } = repository.createMigrationStorageServices({ timelineName: LANE, codec, crypto, commitMessageCodec });
    return await checkpoints.loadBasis(git(at, ['rev-parse', `refs/warp/${LANE}/checkpoints/head`]), LANE);
  } finally {
    await repository.close();
    await history.close();
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async (at) => await rm(at, { recursive: true, force: true })));
});

describe('a repository that v20.0.0 checkpointed and then extended (#1648)', () => {
  it('refuses the v20 checkpoint, and gives the v20 answers after the migration rebuilds it', { timeout: 180_000 }, async () => {
    const at = await v20Repository();
    expect(v20(['read', at, 'keep'])).toEqual({ status: 'completed', reason: null, values: ['kept'] });
    expect(v20(['read', at, 'late'])).toEqual({ status: 'completed', reason: null, values: ['added'] });
    // v20 itself refuses the node that its tail removes.
    expect(v20(['read', at, 'gone'])).toEqual({ status: 'obstructed', reason: 'missing_bounded_basis', values: [] });

    await expect(reads(at, ['keep'])).rejects.toMatchObject({ code: 'E_SUBSTRATE_MIGRATION_REQUIRED' });
    await expect(loadCheckpointBasis(at)).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });

    expect(await runV21MigrationCli({ repositoryPath: at, graphs: [], assignOwners: new Map(), check: false }, () => { /* the report is not the subject */ })).toBe(0);
    await expect(loadCheckpointBasis(at)).resolves.toBeDefined();
    const live = (title: string) => ({ kind: 'checkpoint-tail-read', alive: true, title });
    const absent = { kind: 'checkpoint-tail-read', alive: false, title: null };
    expect(await reads(at, ['keep', 'late', 'gone'])).toEqual({ keep: live('kept'), late: live('added'), gone: absent });

    // An ordinary tail after the migration: adds, and the remove of another node.
    await withGitStorageHost(at, 'carol', async (host) => {
      await host.materialize();
      await (await host.createPatch()).addNode('gone').addNode('new').removeNode('late').commit();
    }, LANE);
    expect(await reads(at, ['keep', 'gone', 'new'])).toMatchObject({ keep: live('kept'), gone: { alive: true }, new: { alive: true } });
  });

  it('hides an edge of a removed node that v20 still listed (#1663)', { timeout: 180_000 }, async () => {
    const at = await v20Repository();
    expect(v20(['edge', at, 'alice', 'keep', 'late'])).toEqual({ outcome: 'derived' });
    expect(v20(['repair', at])).toEqual({ repaired: true });
    expect(v20(['remove', at, 'alice', 'late'])).toEqual({ outcome: 'derived' });
    // This is the wrong answer of v20: its own repair, which reads every patch, hides the edge.
    expect(v20(['neighbors', at, 'keep'])).toEqual({ status: 'completed', reason: null, values: ['late'] });
    expect(v20(['repair', at])).toEqual({ repaired: true });
    expect(v20(['neighbors', at, 'keep'])).toEqual({ status: 'completed', reason: null, values: [] });
  });

  it('shows an edge of a node that came back, which v20 missed (#1663)', { timeout: 180_000 }, async () => {
    const at = await emptyRepository();
    for (const node of ['keep', 'late']) {
      expect(v20(['write', at, 'alice', node, 'first'])).toEqual({ outcome: 'derived' });
    }
    expect(v20(['edge', at, 'alice', 'keep', 'late'])).toEqual({ outcome: 'derived' });
    expect(v20(['remove', at, 'alice', 'late'])).toEqual({ outcome: 'derived' });
    expect(v20(['repair', at])).toEqual({ repaired: true });
    expect(v20(['write', at, 'alice', 'late', 'back'])).toEqual({ outcome: 'derived' });
    // This is the wrong answer of v20: its own repair, which reads every patch, shows the edge.
    expect(v20(['neighbors', at, 'keep'])).toEqual({ status: 'completed', reason: null, values: [] });
    expect(v20(['repair', at])).toEqual({ repaired: true });
    expect(v20(['neighbors', at, 'keep'])).toEqual({ status: 'completed', reason: null, values: ['late'] });
  });
});
