import { afterEach, describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import { textEncode } from '../../../../src/domain/utils/bytes.ts';
import { readGitCommitNodeInfos } from '../../../../src/infrastructure/adapters/GitCommitNodeInfoRead.ts';
import { gitProcesses } from '../../../helpers/GitProcessCount.ts';
import { createGitRepo, type GitRepoFixture } from '../../../helpers/WarpGraphTestRepositories.ts';

/**
 * The batched commit read (#1228): `getNodeInfos` reads the metadata of many commits with one
 * `git log` that walks no history. Its answer for a commit must equal what `getNodeInfo` reads
 * for the same commit with one `git show`, for every shape of commit message, and it must
 * answer every id or none.
 */

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);
const MISSING_OBJECT = 'f'.repeat(40);

/** One `git log -z` record of a commit with one parent. */
function record(sha: string, message: string): string {
  return `${sha}\nFixture <fixture@example.invalid>\n2023-11-14T22:13:20+00:00\n${SECOND}\n${message}\x00`;
}

const repositories: GitRepoFixture[] = [];

afterEach(async () => {
  for (const repository of repositories.splice(0)) {
    await repository.cleanup();
  }
});

/** A repository with one root commit for each message, stored byte for byte; answers the commit ids in order. */
async function repositoryWith(messages: readonly string[]): Promise<{ repository: GitRepoFixture; shas: string[] }> {
  const repository = await createGitRepo('node-info-batch');
  repositories.push(repository);
  const commits = messages.map((message, index) => [
    `commit refs/shapes/${index}`,
    'author Ünï Çødé <author@example.invalid> 1700000000 +0100',
    'committer Fixture <fixture@example.invalid> 1700000100 +0000',
    `data ${textEncode(message).byteLength}`,
    `${message}\n`,
  ].join('\n'));
  await repository.plumbing.execute({ args: ['fast-import', '--quiet', '--done'], input: `${commits.join('')}done\n` });
  const shas: string[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    shas.push(await repository.persistence.readRef(`refs/shapes/${index}`) ?? '');
  }
  return { repository, shas };
}

describe('getNodeInfos over a real repository', () => {
  it('answers what getNodeInfo answers for every shape of commit message', async () => {
    const messages = [
      'no line feed at the end',
      'one line feed at the end\n',
      'blank lines at the end\n\n\n',
      'subject\n\nbody line\n  indented line\n\nKey: value\nOther-Key: other value',
      'spaces at the end   ',
      'tab at the end\t\n',
      'ünïçødé subject ✓\n\nbody',
      '\n\nblank lines at the start',
    ];
    const { repository, shas } = await repositoryWith(messages);

    const infos = await repository.persistence.getNodeInfos(shas);

    expect([...infos.keys()]).toEqual(shas);
    for (const sha of shas) {
      expect(infos.get(sha)).toEqual(await repository.persistence.getNodeInfo(sha));
    }
    expect(shas.map((sha) => infos.get(sha)?.message)).toEqual([
      'no line feed at the end',
      'one line feed at the end',
      'blank lines at the end',
      'subject\n\nbody line\n  indented line\n\nKey: value\nOther-Key: other value',
      'spaces at the end',
      'tab at the end',
      'ünïçødé subject ✓\n\nbody',
      (await repository.persistence.getNodeInfo(shas[7] ?? '')).message,
    ]);
    expect(infos.get(shas[0] ?? '')).toMatchObject({
      author: 'Ünï Çødé <author@example.invalid>',
      date: '2023-11-14T23:13:20+01:00',
      parents: [],
    });
  });

  it('answers the parents of a merge in order, as getNodeInfo does', async () => {
    const { repository } = await repositoryWith([]);
    const root = await repository.persistence.commitNode({ message: 'root' });
    const side = await repository.persistence.commitNode({ message: 'side', parents: [root] });
    const merge = await repository.persistence.commitNode({ message: 'merge', parents: [side, root] });

    const infos = await repository.persistence.getNodeInfos([merge, side, root]);

    expect(infos.get(merge)).toEqual(await repository.persistence.getNodeInfo(merge));
    expect(infos.get(merge)?.parents).toEqual([side, root]);
    expect(infos.get(root)?.parents).toEqual([]);
  });

  it('starts one Git process for 200 commits, and answers once for a commit named twice', async () => {
    const { repository, shas } = await repositoryWith(Array.from({ length: 200 }, (_unused, index) => `commit ${index}`));
    let infos: ReadonlyMap<string, { message: string }> = new Map();

    const processes = await gitProcesses(async () => {
      infos = await repository.persistence.getNodeInfos([...shas, ...shas]);
    });

    expect(processes).toBe(1);
    expect(infos.size).toBe(200);
    expect(infos.get(shas[199] ?? '')?.message).toBe('commit 199');
  });

  it('rejects the whole read when one id names no object', async () => {
    const { repository, shas } = await repositoryWith(['known']);

    await expect(repository.persistence.getNodeInfos([...shas, MISSING_OBJECT])).rejects.toMatchObject({
      name: 'PersistenceError',
      code: PersistenceError.E_MISSING_OBJECT,
    });
  });

  it('rejects the whole read when one id names an object that is not a commit', async () => {
    const { repository, shas } = await repositoryWith(['known']);
    const blob = await repository.persistence.writeBlob('not a commit');

    await expect(repository.persistence.getNodeInfos([...shas, blob])).rejects.toMatchObject({
      name: 'PersistenceError',
      code: PersistenceError.E_MISSING_OBJECT,
    });
  });

  it('rejects a commit with an empty message, which getNodeInfo reads as an empty message', async () => {
    const { repository, shas } = await repositoryWith(['known', '']);
    const [, empty = ''] = shas;

    await expect(repository.persistence.getNodeInfo(empty)).resolves.toMatchObject({ sha: empty, message: '' });
    await expect(repository.persistence.getNodeInfos(shas)).rejects.toMatchObject({
      code: PersistenceError.E_MISSING_OBJECT,
      context: { oid: empty },
    });
  });
});

describe('readGitCommitNodeInfos', () => {
  it('starts no Git command for no id', async () => {
    const run = vi.fn<() => Promise<string>>();

    await expect(readGitCommitNodeInfos(run, [])).resolves.toEqual(new Map());
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a text that is not an object id before it starts a Git command', async () => {
    const run = vi.fn<() => Promise<string>>();

    await expect(readGitCommitNodeInfos(run, [FIRST, '--all'])).rejects.toBeInstanceOf(AdapterValidationError);
    expect(run).not.toHaveBeenCalled();
  });

  it('names the commits on standard input of one log that walks no history', async () => {
    const run = vi.fn<(options: { args: string[]; input?: string }) => Promise<string>>()
      .mockResolvedValue(`${record(FIRST, 'first')}${record(SECOND, 'second')}`);

    const infos = await readGitCommitNodeInfos(run, [FIRST, SECOND]);

    expect(run).toHaveBeenCalledExactlyOnceWith({
      args: ['log', '--no-walk=unsorted', '--stdin', '-z', '--format=%H%n%an <%ae>%n%aI%n%P%n%B'],
      input: `${FIRST}\n${SECOND}\n`,
    });
    expect(infos).toEqual(new Map([
      [FIRST, { sha: FIRST, author: 'Fixture <fixture@example.invalid>', date: '2023-11-14T22:13:20+00:00', parents: [SECOND], message: 'first' }],
      [SECOND, { sha: SECOND, author: 'Fixture <fixture@example.invalid>', date: '2023-11-14T22:13:20+00:00', parents: [SECOND], message: 'second' }],
    ]));
  });

  it('rejects when the answer leaves out a commit that was named', async () => {
    const run = vi.fn<() => Promise<string>>().mockResolvedValue(record(FIRST, 'first'));

    await expect(readGitCommitNodeInfos(run, [FIRST, SECOND])).rejects.toMatchObject({
      name: 'PersistenceError',
      message: `Commit ${SECOND} is missing from the batched read`,
      code: PersistenceError.E_MISSING_OBJECT,
      context: { oid: SECOND },
    });
  });

  it('passes on a failure that is not a missing object', async () => {
    const failure = new Error('spawn git ENOENT');
    const run = vi.fn<() => Promise<string>>().mockRejectedValue(failure);

    await expect(readGitCommitNodeInfos(run, [FIRST])).rejects.toBe(failure);
  });
});
