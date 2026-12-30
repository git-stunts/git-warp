import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GitPackDirectory from '../../../../src/infrastructure/adapters/GitPackDirectory.ts';

let root = '';

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'pack-directory-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function packs(files: readonly string[]): Promise<string> {
  const directory = join(root, 'pack');
  await mkdir(directory);
  await Promise.all(files.map(async (file) => await writeFile(join(directory, file), '')));
  return directory;
}

describe('GitPackDirectory (#1041)', () => {
  it('counts pack files, not their indexes or other files', async () => {
    const directory = await packs(['pack-a.pack', 'pack-a.idx', 'pack-b.pack', 'pack-b.idx', 'pack-b.rev', 'tmp_pack_x']);
    const execute = vi.fn(async () => await Promise.resolve(`${directory}\n`));

    await expect(new GitPackDirectory({ plumbing: { execute } }).count()).resolves.toBe(2);

    expect(execute).toHaveBeenCalledWith({ args: ['rev-parse', '--path-format=absolute', '--git-path', 'objects/pack'] });
  });

  it('counts none for a repository with no pack directory', async () => {
    const execute = async (): Promise<string> => await Promise.resolve(join(root, 'absent'));
    await expect(new GitPackDirectory({ plumbing: { execute } }).count()).resolves.toBe(0);
  });

  it('asks Git for the directory once', async () => {
    const directory = await packs(['pack-a.pack']);
    const execute = vi.fn(async () => await Promise.resolve(directory));
    const subject = new GitPackDirectory({ plumbing: { execute } });

    await expect(subject.path()).resolves.toBe(directory);
    await expect(subject.count()).resolves.toBe(1);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('passes a failure to read the directory to the caller', async () => {
    const file = join(root, 'file');
    await writeFile(file, '');
    const execute = async (): Promise<string> => await Promise.resolve(file);
    await expect(new GitPackDirectory({ plumbing: { execute } }).count()).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('asks Git again after Git failed to name the directory', async () => {
    const directory = await packs(['pack-a.pack']);
    const execute = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('git failed')).mockResolvedValue(directory);
    const subject = new GitPackDirectory({ plumbing: { execute } });

    await expect(subject.count()).rejects.toThrow('git failed');
    await expect(subject.count()).resolves.toBe(1);
  });
});
