import { writeFile } from 'node:fs/promises';
import nodePath, { join } from 'node:path';
import { CborCodec, GitRefAdapter } from '@git-stunts/git-cas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkHooksInstalled } from '../../../../bin/cli/commands/doctor/checksAux.ts';
import { CODES } from '../../../../bin/cli/commands/doctor/codes.ts';
import { createHookInstaller } from '../../../../bin/cli/shared.ts';
import AssetHandle from '../../../../src/domain/storage/AssetHandle.ts';
import WritePublicationProbe from '../../../../src/domain/services/write/WritePublicationProbe.ts';
import { buildTrustRecordRef, buildWriterRef } from '../../../../src/domain/utils/RefLayout.ts';
import type { GitPlumbing } from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';
import { FALLBACK_GIT_EMAIL, FALLBACK_GIT_NAME } from '../../../../src/infrastructure/adapters/GitIdentityFallback.ts';
import { openDefaultGitPlumbing } from '../../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import GitTrustChainAdapter from '../../../../src/infrastructure/adapters/GitTrustChainAdapter.ts';
import GitWritePublicationHistoryAdapter from '../../../../src/infrastructure/adapters/GitWritePublicationHistoryAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import PlumbingHookPathAdapter from '../../../../src/infrastructure/adapters/PlumbingHookPathAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { createGitCasPatchStorage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import { ATTEMPT, chainedAttemptRecord } from '../../../helpers/ScriptedWriterChain.ts';
import { disposeWarpFixtures, git, GRAPH, repository } from '../../../helpers/WarpWriteFixture.ts';

const TIMEOUT_MS = 60_000;
/** The process deadline of plumbing. The fake clock moves on by it, and the real process gets a shorter one. */
const PROCESS_DEADLINE_MS = 120_000;
const SHORT_DEADLINE_MS = 300;
/** Text that the retry policy of git-warp takes for a failure that a second run can clear. */
const TRANSIENT = 'echo "fork: Resource temporarily unavailable" >&2';

type Ending = Readonly<{ name: string; command: string; args: readonly string[]; timeout: number }>;

const DEADLINE: Ending = { name: 'its deadline', command: 'sh', args: ['-c', `${TRANSIENT}; exec sleep 60`], timeout: SHORT_DEADLINE_MS };
const SILENT_DEADLINE: Ending = { name: 'its deadline, with no text', command: 'sleep', args: ['60'], timeout: SHORT_DEADLINE_MS };
const SIGNAL: Ending = { name: 'a signal', command: 'sh', args: ['-c', `${TRANSIENT}; kill -KILL $$`], timeout: PROCESS_DEADLINE_MS };
const SILENT_SIGNAL: Ending = { name: 'a signal, with no text', command: 'sh', args: ['-c', 'kill -KILL $$'], timeout: PROCESS_DEADLINE_MS };
const NO_START: Ending = { name: 'a failed start', command: 'no-such-program', args: [], timeout: PROCESS_DEADLINE_MS };
const ENDINGS = [DEADLINE, SILENT_DEADLINE, SIGNAL, SILENT_SIGNAL, NO_START] as const;

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await disposeWarpFixtures();
});

/** From now on, each `subcommand` of the plumbing is a real process that ends as `ending` says. Returns its starts. */
function endEach(plumbing: GitPlumbing, subcommand: string, ending: Ending): () => number {
  const run = Reflect.get(plumbing, 'runner');
  let starts = 0;
  vi.useFakeTimers({ toFake: ['performance'] });
  Reflect.set(plumbing, 'runner', async (options: { readonly args: readonly string[] }) => {
    if (options.args[0] !== subcommand) { return await run(options); }
    starts += 1;
    const { command, args, timeout } = ending;
    const result = await run({ ...options, command, args, timeout });
    return { ...result, exitPromise: result.exitPromise.then((end: { readonly timedOut: boolean }) => {
      if (end.timedOut) { vi.advanceTimersByTime(PROCESS_DEADLINE_MS); }
      return end;
    }) };
  });
  return () => starts;
}

type Repository = Readonly<{ path: string; plumbing: GitPlumbing; history: GitTimelineHistoryAdapter; parent: string; child: string; ref: string }>;

/** Two commits, the second one on Alice's writer ref and on the trust ref. */
async function twoCommits(): Promise<Repository> {
  const path = await repository();
  git(path, ['commit', '--quiet', '--allow-empty', '-m', 'parent']);
  const parent = git(path, ['rev-parse', 'HEAD']);
  git(path, ['commit', '--quiet', '--allow-empty', '-m', 'child']);
  const child = git(path, ['rev-parse', 'HEAD']);
  const ref = buildWriterRef(GRAPH, 'alice');
  git(path, ['update-ref', ref, child]);
  git(path, ['update-ref', buildTrustRecordRef(GRAPH), child]);
  const plumbing = await openDefaultGitPlumbing(path);
  return { path, plumbing, history: new GitTimelineHistoryAdapter({ plumbing }), parent, child, ref };
}

function commitOn(path: string, parent: string, message: string): string {
  return git(path, ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message]);
}

type Question = Readonly<{ name: string; subcommand: string; ask: (from: Repository) => Promise<string | boolean | null> }>;

const QUESTIONS: readonly Question[] = [
  { name: 'isAncestor', subcommand: 'merge-base', ask: async ({ history, parent, child }) => await history.isAncestor(parent, child) },
  { name: 'nodeExists', subcommand: 'cat-file', ask: async ({ history, child }) => await history.nodeExists(child) },
  { name: 'readRef', subcommand: 'rev-parse', ask: async ({ history, ref }) => await history.readRef(ref) },
  { name: 'configGet', subcommand: 'config', ask: async ({ history }) => await history.configGet('user.name') },
];

describe('a Git command that ends without an exit code of its own (#1041)', { timeout: TIMEOUT_MS }, () => {
  describe.each(QUESTIONS)('$name', ({ subcommand, ask }) => {
    it.each(ENDINGS)('gives no answer when the process ended by $name', async (ending) => {
      const from = await twoCommits();
      expect(await ask(from)).toBeTruthy();
      const starts = endEach(from.plumbing, subcommand, ending);

      await expect(ask(from)).rejects.toMatchObject({ details: { code: null } });

      expect(starts()).toBe(1);
    });
  });

  it.each(ENDINGS)('the trust chain does not report an absent tip when the read ended by $name', async (ending) => {
    const { plumbing } = await twoCommits();
    endEach(plumbing, 'rev-parse', ending);
    const unused = vi.fn();
    const chain = new GitTrustChainAdapter({
      plumbing,
      crypto: new NodeCryptoAdapter(),
      cas: { assets: { put: unused, adopt: unused, open: unused }, publications: { commit: unused } },
      cbor: new CborCodec(),
    });

    await expect(chain.readTip(GRAPH)).rejects.toMatchObject({ details: { code: null } });
  });

  it.each(ENDINGS)('a published write is not contradicted when the ancestor check ended by $name', async (ending) => {
    const { path, plumbing, history, child, ref } = await twoCommits();
    const own = commitOn(path, child, DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
      kind: 'patch', graph: GRAPH, writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle(`asset:${ATTEMPT}`),
      storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: ATTEMPT,
    }));
    git(path, ['update-ref', ref, commitOn(path, own, 'a later write')]);
    const record = chainedAttemptRecord(child);
    const probe = new WritePublicationProbe({
      graph: GRAPH, history: new GitWritePublicationHistoryAdapter(history), messages: DEFAULT_COMMIT_MESSAGE_CODEC,
    });
    expect(await probe.published(own, record)).toBe('established');
    endEach(plumbing, 'merge-base', ending);

    expect(await probe.published(own, record)).toBe('unavailable');
  });
});

describe('a mutating Git command that ends without an exit code of its own (#1041)', { timeout: TIMEOUT_MS }, () => {
  const mutations = [
    { name: 'updateRef', subcommand: 'update-ref', change: async ({ history, ref, parent }: Repository) => { await history.updateRef(ref, parent); } },
    { name: 'deleteRef', subcommand: 'update-ref', change: async ({ history, ref }: Repository) => { await history.deleteRef(ref); } },
    { name: 'configSet', subcommand: 'config', change: async ({ history }: Repository) => { await history.configSet('warp.test', 'value'); } },
  ] as const;

  describe.each(mutations)('$name', ({ subcommand, change }) => {
    it.each(ENDINGS)('starts once when the process ended by $name', async (ending) => {
      const from = await twoCommits();
      const starts = endEach(from.plumbing, subcommand, ending);

      await expect(change(from)).rejects.toMatchObject({ details: { code: null } });

      expect(starts()).toBe(1);
    });
  });
});

describe('executeWithStatus() of the plumbing that git-warp opens (#1650)', { timeout: TIMEOUT_MS }, () => {
  it.each(ENDINGS)('gives no status when the process ended by $name', async (ending) => {
    const { plumbing, child } = await twoCommits();
    const ask = async (oid: string) => await plumbing.executeWithStatus?.({ args: ['cat-file', '-e', oid] });
    expect(await ask(child)).toMatchObject({ status: 0 });
    expect(await ask('f'.repeat(child.length))).toMatchObject({ status: 1 });
    endEach(plumbing, 'cat-file', ending);

    await expect(ask(child)).rejects.toMatchObject({ details: { code: null } });
  });
});

describe('the identity of a commit when git-warp reads it from the configuration (#1645)', { timeout: TIMEOUT_MS }, () => {
  /** The configuration of the repository is then the only identity. */
  function onlyRepositoryIdentity(): void {
    for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
      vi.stubEnv(key, undefined);
    }
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  }

  function identityOf(path: string, commit: string): string {
    return git(path, ['show', '--no-patch', '--format=%an <%ae> %cn <%ce>', commit]);
  }

  const COMMIT = 'commit-tree';
  async function commitTree({ plumbing }: Repository): Promise<string> {
    return (await plumbing.execute({ args: [COMMIT, plumbing.emptyTree, '-m', 'a commit'] })).trim();
  }

  /** Counts the starts of `commit-tree`, which still runs as it is. */
  function commitStarts(plumbing: GitPlumbing): () => number {
    const run = Reflect.get(plumbing, 'runner');
    let starts = 0;
    Reflect.set(plumbing, 'runner', async (options: { readonly args: readonly string[] }) => {
      starts += options.args[0] === COMMIT ? 1 : 0;
      return await run(options);
    });
    return () => starts;
  }

  it('is the configured one', async () => {
    onlyRepositoryIdentity();
    const from = await twoCommits();
    const configured = `${git(from.path, ['config', 'user.name'])} <${git(from.path, ['config', 'user.email'])}>`;

    expect(identityOf(from.path, await commitTree(from))).toBe(`${configured} ${configured}`);
  });

  it('is the fallback when Git says that none is configured', async () => {
    onlyRepositoryIdentity();
    const from = await twoCommits();
    git(from.path, ['config', '--unset', 'user.name']);
    git(from.path, ['config', '--unset', 'user.email']);
    const fallback = `${FALLBACK_GIT_NAME} <${FALLBACK_GIT_EMAIL}>`;

    expect(identityOf(from.path, await commitTree(from))).toBe(`${fallback} ${fallback}`);
  });

  it.each(ENDINGS)('is not guessed when the read ended by $name: nothing is committed', async (ending) => {
    onlyRepositoryIdentity();
    const from = await twoCommits();
    const starts = commitStarts(from.plumbing);
    endEach(from.plumbing, 'config', ending);

    const made = commitTree(from).then((commit) => identityOf(from.path, commit));

    await expect(made).rejects.toMatchObject({ details: { code: null } });
    expect(starts()).toBe(0);
  });

  it('is not guessed when Git cannot read the configuration: nothing is committed', async () => {
    onlyRepositoryIdentity();
    const from = await twoCommits();
    const starts = commitStarts(from.plumbing);
    const damaged = join(from.path, 'damaged-config');
    await writeFile(damaged, '[user\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', damaged);

    const committed = commitTree(from);
    await expect(committed).rejects.toMatchObject({ details: { code: 128 } });
    await expect(committed).rejects.toThrow(
      `Could not read the Git identity (git config --get author.name). Git command failed with code 128: fatal: bad config line 1 in file ${damaged}`,
    );
    expect(starts()).toBe(0);
  });
});

describe('git-cas on the plumbing of git-warp (#1041)', { timeout: TIMEOUT_MS }, () => {
  it.each(ENDINGS)('does not replace a symbolic ref when its check of that ref ended by $name', async (ending) => {
    const { path, plumbing, parent, ref } = await twoCommits();
    const alias = 'refs/warp/alias';
    git(path, ['symbolic-ref', alias, ref]);
    const refs = new GitRefAdapter({ plumbing });
    endEach(plumbing, 'symbolic-ref', ending);
    try {
      await expect(refs.updateRef({ ref: alias, newOid: parent })).rejects.toMatchObject({ details: { code: null } });
    } finally {
      await refs.close();
    }
    expect(git(path, ['symbolic-ref', alias])).toBe(ref);
  });
});

describe('the hooks check of the doctor (#1656)', { timeout: TIMEOUT_MS }, () => {
  it.each(ENDINGS)('gives no answer about a hook when its read ended by $name', async (ending) => {
    const { path, plumbing } = await twoCommits();
    const hookPaths = new PlumbingHookPathAdapter({ plumbing, path: nodePath });
    const installer = createHookInstaller(hookPaths);
    await installer.install(path, { strategy: 'install' });
    git(path, ['config', 'core.hooksPath', 'team-hooks']);
    await expect(checkHooksInstalled({ hookPaths, repoPath: path })).resolves.toMatchObject({ code: CODES.HOOKS_MISSING });
    endEach(plumbing, 'rev-parse', ending);

    await expect(checkHooksInstalled({ hookPaths, repoPath: path })).resolves.toMatchObject({ status: 'fail', code: CODES.CHECK_INTERNAL_ERROR });
  });
});
