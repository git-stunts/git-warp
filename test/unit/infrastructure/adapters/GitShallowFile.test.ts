import { describe, expect, it, vi } from 'vitest';
import GitShallowFile from '../../../../src/infrastructure/adapters/GitShallowFile.ts';

const PRESENT = import.meta.filename;

function named(...answers: readonly (string | Error)[]) {
  const execute = vi.fn<(options: { readonly args: readonly string[] }) => Promise<string>>();
  for (const answer of answers) {
    if (answer instanceof Error) { execute.mockRejectedValueOnce(answer); } else { execute.mockResolvedValueOnce(answer); }
  }
  return { execute, file: new GitShallowFile({ plumbing: { execute } }) };
}

describe('GitShallowFile (#1677)', () => {
  it('names the file once, and answers each check from its presence', async () => {
    const present = named(`${PRESENT}\n`);
    expect([await present.file.mayExist(), await present.file.mayExist()]).toEqual([true, true]);
    const absent = named(`${PRESENT}.absent\n`);
    expect([await absent.file.mayExist(), await absent.file.mayExist()]).toEqual([false, false]);
    for (const { execute } of [present, absent]) {
      expect(execute.mock.calls).toEqual([[{ args: ['rev-parse', '--path-format=absolute', '--git-path', 'shallow'] }]]);
    }
  });

  it('takes no failure for proof that there is no cut', async () => {
    expect(await named('').file.mayExist()).toBe(true);
    expect(await named('--path-format=absolute\n.git/shallow').file.mayExist()).toBe(true);
    // A path below a file: the check fails with ENOTDIR.
    expect(await named(`${PRESENT}/shallow`).file.mayExist()).toBe(true);
  });

  it('asks Git again after Git failed to name the file, also when Git itself was not found', async () => {
    const { file, execute } = named(Object.assign(new Error('spawn git'), { code: 'ENOENT' }), `${PRESENT}.absent`);
    expect(await file.mayExist()).toBe(true);
    expect(await file.mayExist()).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
