/**
 * #1677: a real `git fetch --depth` cuts a writer chain, and Git prints no
 * parent at the cut. A read that needs the older patches is refused with the
 * cut and the repair, and nothing derived is written. Before, the cut commit
 * was taken for the first patch, and each reader answered from the rest.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, assert, describe, expect, it } from 'vitest';
import handleDoctor from '../../../bin/cli/commands/doctor/index.ts';
import { intent } from '../../../advanced.ts';
import { GitStorage } from '../../../index.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import { resolveWarpStorage } from '../../../src/application/WarpStorageRegistry.ts';
import type { NodeSnapshot } from '../../../src/domain/services/TemporalQuery.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { openRuntimeHostProduct, type RuntimeHostProduct } from '../../../src/domain/warp/RuntimeHostProduct.ts';
import {
  GRAPH, checkpointed, disposeWarpFixtures, git, materialized, nodeProperties, open, repository, retained, tip,
} from '../../helpers/WarpWriteFixture.ts';

const LANE = `refs/warp/${GRAPH}`;
const WRITER = `${LANE}/writers/alice`;
/** What a hub holds: the writer chains and the substrate marker. */
const HUB = [`${LANE}/writers/*:${LANE}/writers/*`, `${LANE}/substrate-version:${LANE}/substrate-version`];
/** The derived refs too: the cone basis, a checkpoint, and the allocation floor. */
const DERIVED = [`${LANE}/*:${LANE}/*`];
const directories: string[] = [];

afterEach(async () => {
  await disposeWarpFixtures();
  await Promise.all(directories.splice(0).map(async (path) => { await rm(path, { recursive: true, force: true }); }));
});

async function directory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'warp-shallow-'));
  directories.push(path);
  return path;
}

/** A chain of `length` patches: the first adds `n`, and patch `i` sets `v<i>`. */
async function chain(length: number): Promise<string> {
  const path = await repository();
  const alice = (await open(path)).as('alice');
  retained(await alice.execute(intent.node.add({ subject: 'n' })));
  for (let index = 1; index < length; index += 1) {
    retained(await alice.execute(intent.property.set({ subject: 'n', key: `v${String(index)}`, value: index })));
  }
  return path;
}

async function fetched(source: string, refspecs: readonly string[], depth: number): Promise<string> {
  const path = await directory();
  git(path, ['init', '--quiet']);
  git(path, ['config', 'user.name', 'Warp test']);
  git(path, ['config', 'user.email', 'warp@example.invalid']);
  git(path, ['remote', 'add', 'origin', `file://${source}`]);
  git(path, ['fetch', '--quiet', `--depth=${String(depth)}`, 'origin', ...refspecs]);
  return path;
}

async function withHost<T>(path: string, run: (host: RuntimeHostProduct) => Promise<T>, audit = false): Promise<T> {
  const storage = await GitStorage.open({ cwd: path });
  try {
    const { codec, crypto, trustCrypto, commitMessageCodec } = getDefaultRuntimeHostNodePorts();
    const { history, runtimeStorage } = resolveWarpStorage(storage);
    return await run(await openRuntimeHostProduct({
      persistence: history, runtimeStorage, graphName: GRAPH, writerId: 'alice', codec, crypto, trustCrypto, commitMessageCodec, audit,
    }));
  } finally {
    await storage.close();
  }
}

/** The lane and cache refs: a refused read or publication moves none of them. */
function derivedRefs(path: string): string {
  return git(path, ['for-each-ref', '--format=%(refname) %(objectname)', `${LANE}/`, 'refs/cas/caches/']);
}

/** The last commit of the chain that the clone has, and the parent that this commit names. */
function cutOf(path: string): { readonly commit: string; readonly parent: string } {
  const commit = git(path, ['rev-list', '--max-parents=0', WRITER]);
  return { commit, parent: /^parent (\w+)$/mu.exec(git(path, ['cat-file', '-p', commit]))?.[1] ?? '' };
}

const syncFrom = async (host: RuntimeHostProduct, frontier: Record<string, string>) =>
  await host.processSyncRequest({ type: 'sync-request', frontier });

const OPERATIONS: Readonly<Record<string, (path: string) => Promise<object | string | void>>> = {
  'materialize()': materialized,
  'createCheckpoint()': checkpointed,
  'syncCoverage()': async (path) => { await withHost(path, async (host) => { await host.syncCoverage(); }); },
  'a sync answer for a new clone': async (path) => await withHost(path, async (host) => await syncFrom(host, {})),
  'discoverTicks()': async (path) => await withHost(path, async (host) => await host.discoverTicks()),
  'a write with an audit record': async (path) => await withHost(path, async (host) => {
    await host.materialize();
    return await host.patch((patch) => { patch.setProperty('n', 'late', 1); });
  }, true),
  'a Warp write, which folds the cone basis': async (path) =>
    await (await open(path)).as('alice').execute(intent.property.set({ subject: 'n', key: 'late', value: 1 })),
};

describe('a clone with half of a writer chain (#1677)', () => {
  it.each(Object.entries(OPERATIONS))('refuses %s, names the cut and the repair, and moves no ref', async (_name, operation) => {
    const clone = await fetched(await chain(6), HUB, 3);
    expect(git(clone, ['rev-list', '--count', WRITER])).toBe('3');
    const before = derivedRefs(clone);
    const refusal: unknown = await operation(clone).then(() => null, (error: unknown) => error);
    expect(refusal).toMatchObject({
      code: 'E_SHALLOW_HISTORY',
      cut: { ...cutOf(clone), ref: WRITER },
      repair: `git fetch --unshallow <remote> ${WRITER}`,
    });
    expect(String(refusal)).not.toContain(clone);
    expect(derivedRefs(clone)).toBe(before);
  });

  it('answers as a full clone after the repair that the error names, in the same process', async () => {
    const source = await chain(6);
    const clone = await fetched(source, HUB, 3);
    await withHost(clone, async (host) => {
      await expect(host.materialize()).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY' });
      git(clone, ['fetch', '--quiet', '--unshallow', 'origin', WRITER]);
      await host.materialize();
      expect(await host.getNodeProps('n')).toEqual({ v1: 1, v2: 2, v3: 3, v4: 4, v5: 5 });
      expect((await syncFrom(host, {})).patches).toHaveLength(6);
    });
  });

  it('answers a sync request that needs only patches above the cut, or the ones down to it', async () => {
    const clone = await fetched(await chain(6), HUB, 3);
    await withHost(clone, async (host) => {
      const above = git(clone, ['rev-parse', `${WRITER}~1`]);
      expect((await syncFrom(host, { alice: above })).patches).toHaveLength(1);
      await expect(syncFrom(host, { alice: '1'.repeat(40) })).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY' });
    });
  });

  it('refuses in a linked worktree, whose shallow file is in the common directory', async () => {
    const clone = await fetched(await chain(6), HUB, 3);
    git(clone, ['commit', '--quiet', '--allow-empty', '-m', 'source']);
    const linked = join(await directory(), 'linked');
    git(clone, ['worktree', 'add', '--quiet', '--detach', linked]);
    await expect(materialized(linked)).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY', cut: cutOf(clone) });
  });

  it('is a failure of doctor, which names the command', async () => {
    const source = await chain(6);
    const finding = async (path: string) => (await handleDoctor({
      options: { repo: path, lane: GRAPH, json: true, jsonl: false, writer: 'cli', writerExplicit: false, help: false },
    })).payload.findings.find(({ id }) => id === 'whole-history');
    expect(await finding(await fetched(source, HUB, 3))).toMatchObject({
      status: 'fail', code: 'HISTORY_SHALLOW', fix: `Run \`git fetch --unshallow <remote> ${WRITER}\``,
    });
    expect(await finding(source)).toMatchObject({ status: 'ok', code: 'HISTORY_WHOLE' });
  });
});

describe('a shallow clone that does not need the cut (#1677)', () => {
  it('answers from a checkpoint above the cut', async () => {
    const source = await chain(6);
    await checkpointed(source);
    const alice = (await open(source)).as('alice');
    for (const key of ['v6', 'v7']) {
      retained(await alice.execute(intent.property.set({ subject: 'n', key, value: 9 })));
    }
    const clone = await fetched(source, DERIVED, 4);
    expect(cutOf(clone).parent).toMatch(/^[0-9a-f]{40}$/u);
    expect(await nodeProperties(clone, 'n')).toEqual({ v1: 1, v2: 2, v3: 3, v4: 4, v5: 5, v6: 9, v7: 9 });
  });

  it('refuses a temporal query, which replays each patch, also with a checkpoint above the cut (#1336)', async () => {
    const source = await chain(4);
    await checkpointed(source);
    const alice = (await open(source)).as('alice');
    for (const value of [1, 2, 1]) {
      retained(await alice.execute(intent.property.set({ subject: 'n', key: 'v1', value })));
    }
    const clone = await fetched(source, DERIVED, 4);
    expect(await nodeProperties(clone, 'n')).toMatchObject({ v1: 1, v3: 3 });
    const isOne = ({ props }: NodeSnapshot): boolean => props['v1'] === 1;
    const isUnset = ({ props }: NodeSnapshot): boolean => props['v1'] === undefined;
    const asked = async (path: string, since: number) => await withHost(path, async (host) =>
      [await host.temporal.always('n', isOne, { since }), await host.temporal.eventually('n', isUnset, { since })]);
    for (const since of [0, 4, 7]) {
      await expect(asked(clone, since)).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY', cut: cutOf(clone) });
    }
    git(clone, ['fetch', '--quiet', '--unshallow', 'origin', WRITER]);
    expect(await asked(clone, 0)).toEqual([false, true]);
    expect(await asked(clone, 7)).toEqual([true, false]);
    for (const since of [0, 4, 7]) {
      expect(await asked(clone, since)).toEqual(await asked(source, since));
    }
  });

  it('lets a writer append when the clone has its cone basis and allocation floor, and the hub gets one whole chain', async () => {
    const source = await chain(6);
    const clone = await fetched(source, DERIVED, 3);
    const before = tip(clone, 'alice');
    retained(await (await open(clone)).as('alice').execute([intent.node.add({ subject: 'm' }), intent.property.set({ subject: 'n', key: 'late', value: 1 })]));
    expect(git(clone, ['rev-parse', `${WRITER}~1`])).toBe(before);
    git(clone, ['push', '--quiet', 'origin', `${WRITER}:${WRITER}`]);
    expect(await nodeProperties(source, 'n')).toEqual({ v1: 1, v2: 2, v3: 3, v4: 4, v5: 5, late: 1 });
    expect((await materialized(source)).nodes).toEqual(['m', 'n']);
  });

  it.each([[1, 1], [6, 6], [6, 20]])('takes a chain of %i, fetched with depth %i, for a whole one', async (length, depth) => {
    const source = await chain(length);
    const clone = await fetched(source, HUB, depth);
    expect(await nodeProperties(clone, 'n')).toEqual(await nodeProperties(source, 'n'));
    await withHost(clone, async (host) => { await host.syncCoverage(); });
    expect(git(clone, ['rev-parse', `${LANE}/coverage/head^1`])).toBe(tip(source, 'alice'));
  });
});

it('reads past a cut that a later `fetch --depth` made in a full clone, which still has the commits (#1677)', async () => {
  const source = await chain(6);
  const clone = await fetched(source, HUB, 20);
  git(clone, ['fetch', '--quiet', '--depth=3', 'origin', ...HUB]);
  expect(git(clone, ['rev-list', '--count', WRITER])).toBe('3');
  expect(await nodeProperties(clone, 'n')).toEqual(await nodeProperties(source, 'n'));
});

describe('ancestry in a shallow clone (#1677)', () => {
  it('answers what the clone can prove, and refuses the rest', async () => {
    const source = await chain(6);
    const clone = await fetched(source, HUB, 3);
    const at = (back: number): string => git(source, ['rev-parse', `${WRITER}~${String(back)}`]);
    const other = git(clone, ['commit-tree', '-m', 'other', git(clone, ['rev-parse', `${WRITER}^{tree}`])]);
    const storage = await GitStorage.open({ cwd: clone });
    try {
      const { history } = resolveWarpStorage(storage);
      assert(history instanceof GitTimelineHistoryAdapter);
      expect(await history.isAncestor(at(2), at(0))).toBe(true);
      expect(await history.isAncestor(at(0), at(2))).toBe(false);
      await expect(history.isAncestor(other, at(0))).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY' });
      await expect(history.isAncestor(at(4), at(0))).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY' });
      expect(await history.isAncestor(at(0), other)).toBe(false);
    } finally {
      await storage.close();
    }
  });
});
