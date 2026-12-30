/**
 * #1677: at the cut of a shallow clone Git prints no parent, as it does for a
 * first commit. The adapter tells them apart by the commit object. The answers
 * of Git are scripted here; `Warp.shallowHistory.integration.test.ts` runs the
 * same reads on a real `git fetch --depth`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import ShallowHistoryError from '../../../../src/domain/errors/ShallowHistoryError.ts';
import AssetHandle from '../../../../src/domain/storage/AssetHandle.ts';
import GitLogParser, { COMMIT_LOG_FORMAT } from '../../../../src/domain/services/GitLogParser.ts';
import readFirstParentLog from '../../../../src/infrastructure/adapters/GitFirstParentLog.ts';
import GitShallowFile from '../../../../src/infrastructure/adapters/GitShallowFile.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { createGitCasPatchStorage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import type { CollectableStream, GitPlumbing } from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';

const TIP = 'c'.repeat(40);
const CUT = 'b'.repeat(40);
const ABSENT = 'a'.repeat(40);
const OLDEST = '9'.repeat(40);
const OTHER = 'd'.repeat(40);
const WRITER = 'refs/warp/todos/writers/alice';
const MISSING = Object.assign(new Error('git failed'), { details: { code: 128, stderr: 'fatal: bad object' } });
const NO = Object.assign(new Error('git failed'), { details: { code: 1, stderr: '' } });

type Answers = Readonly<Record<string, string | Error>>;

/** Git that answers each command from a script, keyed by its arguments, and records what ran. */
function scripted(answers: Answers, logs: Readonly<Record<string, readonly (string | Uint8Array)[]>> = {}) {
  const ran: string[] = [];
  const plumbing: GitPlumbing = {
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    execute: async ({ args }) => {
      const command = args.filter((arg) => !arg.startsWith('--format=')).join(' ');
      ran.push(command);
      const answer = answers[command];
      if (answer === undefined || answer instanceof Error) {
        throw answer ?? new Error(`not scripted: ${command}`);
      }
      return await Promise.resolve(answer);
    },
    executeStream: async ({ args }) => {
      const range = args.at(-1) ?? '';
      ran.push(`log ${range} ${args.find((arg) => /^-\d/u.test(arg)) ?? ''}`);
      const chunks = logs[range] ?? [];
      const stream: CollectableStream = {
        collect: async () => await Promise.reject(new Error('not used')),
        async *[Symbol.asyncIterator]() {
          for (const chunk of chunks) { yield await Promise.resolve(chunk as Uint8Array); }
        },
      };
      return await Promise.resolve(stream);
    },
  };
  return { ran, adapter: new GitTimelineHistoryAdapter({ plumbing, retryOptions: { retries: 0 } }) };
}

const shown = (sha: string, parents = ''): string => [sha, 'A <a@x>', '2026-01-01T00:00:00Z', parents, 'message'].join('\0');
const logged = (sha: string, parents = ''): string => `${sha}\nA <a@x>\n2026-01-01T00:00:00Z\n${parents}\nmessage\0`;
const stored = (...parents: string[]): string => ['tree 1', ...parents.map((parent) => `parent ${parent}`), 'author A', '', 'parent of nothing', ''].join('\n');
/** Git's answer to `cat-file -e` for a commit that it does not hold. */
const HAS = `cat-file -e ${ABSENT}`;
const REFS = `for-each-ref --contains=${CUT} refs/warp/`;
const SHALLOW = 'rev-parse --is-shallow-repository';
const LOCATE = 'rev-parse --path-format=absolute --git-path shallow';
/** Any file that exists stands for the shallow file: only its presence counts. */
const PRESENT = { [LOCATE]: `${import.meta.filename}\n` };
const NO_FILE = { [LOCATE]: `${import.meta.filename}.absent\n` };

async function drained(adapter: GitTimelineHistoryAdapter, options: { readonly limit?: number; readonly stopAt?: string } = {}) {
  const nodes: { sha: string; parents: readonly string[] }[] = [];
  const stream = await adapter.logNodesStream({ ref: TIP, format: COMMIT_LOG_FORMAT, firstParent: true, ...options });
  for await (const { sha, parents } of new GitLogParser().parse(stream)) { nodes.push({ sha, parents }); }
  return nodes;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('one commit', () => {
  it.each([[true, false], [false, true]])('names the absent parent when the shallow file is there before the read (%s) or after it (%s)', async (before, after) => {
    vi.spyOn(GitShallowFile.prototype, 'mayExist').mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    const { adapter } = scripted({ [`show -s ${CUT}`]: shown(CUT), [`cat-file -p ${CUT}`]: stored(ABSENT) });
    expect((await adapter.getNodeInfo(CUT)).parents).toEqual([ABSENT]);
  });

  it('names the absent parent of a cut commit, and the read of that parent gives the cut and the repair', async () => {
    const { adapter } = scripted({
      ...PRESENT, [`show -s ${CUT}`]: shown(CUT), [`cat-file -p ${CUT}`]: stored(ABSENT), [`show -s ${ABSENT}`]: MISSING,
      [REFS]: `refs/warp/todos/coverage/head\n${WRITER}\n`,
    });
    expect((await adapter.getNodeInfo(CUT)).parents).toEqual([ABSENT]);
    const refusal = { code: 'E_SHALLOW_HISTORY', cut: { commit: CUT, parent: ABSENT, ref: WRITER }, repair: `git fetch --unshallow --refmap= <remote> ${WRITER}` };
    await expect(adapter.getNodeInfo(ABSENT)).rejects.toMatchObject(refusal);
    await expect(adapter.showNode(ABSENT)).rejects.toMatchObject(refusal);
  });

  it('keeps a first commit without a parent, and asks nothing more for a commit that has one', async () => {
    const { adapter, ran } = scripted({
      ...PRESENT, [`show -s ${CUT}`]: shown(CUT), [`cat-file -p ${CUT}`]: stored(), [`show -s ${TIP}`]: shown(TIP, CUT),
    });
    expect((await adapter.getNodeInfo(CUT)).parents).toEqual([]);
    expect((await adapter.getNodeInfo(TIP)).parents).toEqual([CUT]);
    expect(ran).toEqual([LOCATE, `show -s ${CUT}`, `cat-file -p ${CUT}`, `show -s ${TIP}`]);
  });

  it('starts no process for a first commit when the repository has no shallow file', async () => {
    const { adapter, ran } = scripted({ ...NO_FILE, [`show -s ${CUT}`]: shown(CUT) });
    expect((await adapter.getNodeInfo(CUT)).parents).toEqual([]);
    expect(ran).toEqual([LOCATE, `show -s ${CUT}`]);
  });

  it('keeps the error of an object that no cut names, and of a parent that failed for another reason', async () => {
    const { adapter } = scripted({
      ...PRESENT, [`show -s ${CUT}`]: shown(CUT), [`cat-file -p ${CUT}`]: stored(ABSENT), [`show -s ${OTHER}`]: MISSING, [`show -s ${ABSENT}`]: new Error('disk'),
    });
    await adapter.getNodeInfo(CUT);
    await expect(adapter.getNodeInfo(OTHER)).rejects.toMatchObject({ code: 'E_MISSING_OBJECT' });
    await expect(adapter.getNodeInfo(ABSENT)).rejects.toThrow('disk');
  });
});

describe('a first-parent log', () => {
  const whole = { ...PRESENT, [`cat-file -p ${CUT}`]: stored() };
  const cut = { ...PRESENT, [`cat-file -p ${CUT}`]: stored(ABSENT), [`show -s ${ABSENT}`]: MISSING, [REFS]: '' };

  it('starts no process for a chain when the repository has no shallow file, after the one that names the file', async () => {
    const { adapter, ran } = scripted(NO_FILE, { [TIP]: [logged(TIP, CUT), logged(CUT)] });
    expect(await drained(adapter)).toHaveLength(2);
    expect((await drained(adapter)).at(-1)).toEqual({ sha: CUT, parents: [] });
    expect(ran).toEqual([LOCATE, `log ${TIP} -1000000`, `log ${TIP} -1000000`]);
  });

  it.each([[true, false, 1], [false, true, 1], [false, false, 0]])('checks a first commit when a cut could exist before the log (%s) or after it (%s): %i', async (before, after, checks) => {
    const answers = [before, after];
    const storedParents = vi.fn(async () => await Promise.resolve([]));
    const log = readFirstParentLog({
      ref: TIP, limit: 5, stopAt: undefined, storedParents, requireParent: async () => { await Promise.resolve(); },
      mayBeCut: async () => await Promise.resolve(answers.shift() ?? false),
      open: async () => await Promise.resolve((async function* () { yield await Promise.resolve(logged(CUT)); })()),
    });
    for await (const _record of log) { /* drain */ }
    expect(storedParents).toHaveBeenCalledTimes(checks);
  });

  it('costs one check at the first commit in a shallow clone, however the chunks fall', async () => {
    const text = logged(TIP, CUT) + logged(CUT);
    const splits = [[text], [Buffer.from(text)], [...text], [text.slice(0, -1)]];
    for (const chunks of splits) {
      const { adapter, ran } = scripted(whole, { [TIP]: chunks });
      expect(await drained(adapter)).toEqual([{ sha: TIP, parents: [CUT] }, { sha: CUT, parents: [] }]);
      expect(ran).toEqual([LOCATE, `log ${TIP} -1000000`, `cat-file -p ${CUT}`]);
    }
  });

  it('gives each record above the cut with its stored parent, then refuses', async () => {
    const { adapter } = scripted(cut, { [TIP]: [logged(TIP, CUT), logged(CUT)] });
    const seen: string[][] = [];
    const stream = await adapter.logNodesStream({ ref: TIP, format: COMMIT_LOG_FORMAT, firstParent: true });
    await expect(async () => {
      for await (const { parents } of new GitLogParser().parse(stream)) { seen.push([...parents]); }
    }).rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY', cut: { ref: null }, repair: 'git fetch --unshallow --refmap= <remote> <ref>' });
    expect(seen).toEqual([[CUT], [ABSENT]]);
  });

  it('does not refuse a reader that stops at the cut: by its range, or by its limit', async () => {
    const byRange = scripted(cut, { [`${ABSENT}..${TIP}`]: [logged(TIP, CUT), logged(CUT)] });
    expect(await drained(byRange.adapter, { stopAt: ABSENT })).toHaveLength(2);
    const byLimit = scripted(cut, { [TIP]: [logged(TIP, CUT), logged(CUT)] });
    expect(await drained(byLimit.adapter, { limit: 2 })).toHaveLength(2);
  });

  it('goes on past a cut when the repository still has the parent, within the limit', async () => {
    const { adapter, ran } = scripted(
      { ...PRESENT, [`cat-file -p ${CUT}`]: stored(ABSENT), [`show -s ${ABSENT}`]: 'message', [`cat-file -p ${OLDEST}`]: stored() },
      { [TIP]: [logged(TIP, CUT), logged(CUT)], [ABSENT]: [logged(ABSENT, OLDEST), logged(OLDEST)] },
    );
    expect((await drained(adapter, { limit: 9 })).map(({ sha }) => sha)).toEqual([TIP, CUT, ABSENT, OLDEST]);
    expect(ran).toContain(`log ${ABSENT} -7`);
  });

  it('passes a record that is not in the commit format through', async () => {
    const { adapter, ran } = scripted(PRESENT, { [TIP]: ['two\nlines\0'] });
    expect(await drained(adapter)).toEqual([]);
    expect(ran).toEqual([LOCATE, `log ${TIP} -1000000`]);
  });
});

describe('ancestry', () => {
  const ask = `merge-base --is-ancestor ${OTHER} ${TIP}`;
  const back = `merge-base --is-ancestor ${TIP} ${OTHER}`;
  const ends = `rev-list --max-parents=0 ${TIP}`;

  it('gives a no of a whole repository after one more check, and rethrows its error', async () => {
    const { adapter, ran } = scripted({ [ask]: NO, [SHALLOW]: 'false\n' });
    expect(await adapter.isAncestor(OTHER, TIP)).toBe(false);
    expect(ran).toEqual([ask, SHALLOW]);
    const failing = scripted({ [ask]: MISSING, [SHALLOW]: 'false\n' });
    await expect(failing.adapter.isAncestor(OTHER, TIP)).rejects.toBe(MISSING);
  });

  it('gives a no of a shallow repository when the history of the descendant is whole', async () => {
    const { adapter } = scripted({ [ask]: NO, [SHALLOW]: 'true\n', [ends]: `${OLDEST}\n`, [`cat-file -p ${OLDEST}`]: stored() });
    expect(await adapter.isAncestor(OTHER, TIP)).toBe(false);
  });

  it('refuses a no that the cut can cause, and keeps one that the reverse order proves', async () => {
    const cut = { [ask]: NO, [SHALLOW]: 'true\n', [ends]: `${CUT}\n`, [`cat-file -p ${CUT}`]: stored(ABSENT), [HAS]: NO, [REFS]: 'refs/warp/todos/coverage/head\n' };
    await expect(scripted({ ...cut, [back]: NO }).adapter.isAncestor(OTHER, TIP))
      .rejects.toMatchObject({ code: 'E_SHALLOW_HISTORY', cut: { commit: CUT, parent: ABSENT, ref: 'refs/warp/todos/coverage/head' } });
    expect(await scripted({ ...cut, [back]: '' }).adapter.isAncestor(OTHER, TIP)).toBe(false);
  });

  it('goes on below a cut whose parent the repository holds, and walks from each parent once', async () => {
    const below = `rev-list --max-parents=0 ${ABSENT}`;
    const question = `merge-base --is-ancestor ${OTHER} ${ABSENT}`;
    // Two ends name the same parent.
    const held = {
      [ask]: NO, [SHALLOW]: 'true\n', [ends]: `${CUT}\n${OLDEST}\n`, [`cat-file -p ${CUT}`]: stored(ABSENT), [`cat-file -p ${OLDEST}`]: stored(ABSENT),
      [HAS]: '', [below]: `${ABSENT}\n`, [`cat-file -p ${ABSENT}`]: stored(),
    };
    expect(await scripted({ ...held, [question]: '' }).adapter.isAncestor(OTHER, TIP)).toBe(true);
    const no = scripted({ ...held, [question]: NO });
    expect(await no.adapter.isAncestor(OTHER, TIP)).toBe(false);
    expect(no.ran.filter((command) => command === below)).toHaveLength(1);
  });
});

describe('the ref to fetch', () => {
  const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
    kind: 'patch', graph: 'todos', writer: 'alice', lamport: 1, patchHandle: new AssetHandle('asset:1'), schema: 2, storage: createGitCasPatchStorage({ encrypted: false }),
  });
  const patch = ['tree 1', `parent ${ABSENT}`, 'author A', '', message].join('\n');
  const FORK = 'refs/warp/archive/writers/z';

  it.each([
    ['the ref that the patch was written to, not the first one', `${FORK}\n${WRITER}\n`, WRITER],
    ['a ref that the clone has, when it does not have that one', `refs/warp/archive/coverage/head\n${FORK}\n`, FORK],
    ['the ref of the patch, when no ref reaches the cut', '', WRITER],
  ])('is %s', async (_name, refs, ref) => {
    const { adapter } = scripted({ ...PRESENT, [`show -s ${CUT}`]: shown(CUT), [`cat-file -p ${CUT}`]: patch, [`show -s ${ABSENT}`]: MISSING, [REFS]: refs });
    await adapter.getNodeInfo(CUT);
    await expect(adapter.getNodeInfo(ABSENT)).rejects.toMatchObject({ cut: { commit: CUT, parent: ABSENT, ref } });
  });
});

it('finds the cut of the writers of one graph for doctor and the coverage anchor', async () => {
  const roots = 'rev-list --max-parents=0 --glob=refs/warp/todos/writers/*';
  const { adapter } = scripted({ [SHALLOW]: 'true\n', [roots]: `${OLDEST}\n${CUT}\n`, [`cat-file -p ${OLDEST}`]: stored(), [`cat-file -p ${CUT}`]: stored(ABSENT), [HAS]: NO, [REFS]: WRITER });
  const refusal = await adapter.writerHistoryCut('todos');
  expect(refusal).toBeInstanceOf(ShallowHistoryError);
  expect(refusal?.message).toBe(
    `This repository is a shallow clone. The history of ${WRITER} is cut at commit ${CUT}, whose parent ${ABSENT} was not fetched. `
      + `Run "git fetch --unshallow --refmap= <remote> ${WRITER}", then try again.`,
  );
  expect(await scripted({ [SHALLOW]: 'false' }).adapter.writerHistoryCut('todos')).toBeNull();
});

it('finds no cut for doctor when the repository still holds the parent of the cut commit', async () => {
  const roots = 'rev-list --max-parents=0 --glob=refs/warp/todos/writers/*';
  const { adapter, ran } = scripted({
    [SHALLOW]: 'true\n', [roots]: `${CUT}\n`, [`cat-file -p ${CUT}`]: stored(ABSENT), [HAS]: '',
    [`rev-list --max-parents=0 ${ABSENT}`]: `${ABSENT}\n`, [`cat-file -p ${ABSENT}`]: stored(),
  });
  expect(await adapter.writerHistoryCut('todos')).toBeNull();
  expect(ran).toContain(`rev-list --max-parents=0 ${ABSENT}`);
});
