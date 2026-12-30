import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Warp } from '../../../index.ts';
import { disposeWarpFixtures, git, open } from '../../helpers/WarpWriteFixture.ts';
import WarpWriteSeed from '../../helpers/WarpWriteSeed.ts';

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'warp-write-seed-test-'));
  vi.stubEnv('TMPDIR', scratch);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await disposeWarpFixtures();
  await rm(scratch, { recursive: true, force: true });
});

describe('Warp write repository seeds', () => {
  it('removes a repository when Git initialization fails', async () => {
    const seed = new WarpWriteSeed(() => Promise.resolve());
    // Git rejects the config before initializing the new repository.
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.bare');
    vi.stubEnv('GIT_CONFIG_VALUE_0', undefined);
    const stderr = vi.spyOn(process.stderr, 'write');

    await expect(seed.copy()).rejects.toThrow('missing config value GIT_CONFIG_VALUE_0');
    expect(stderr).not.toHaveBeenCalled();
    expect(await readdir(scratch)).toEqual([]);
    await seed.dispose();
  });

  it('preserves the build failure, removes the partial repository, and builds again on retry', async () => {
    const failure = new Error('fixture build failed after Git wrote a repository');
    let ready = false;
    const failedWarp = Promise.withResolvers<Warp>();
    const seed = new WarpWriteSeed(async (path) => {
      git(path, ['symbolic-ref', 'HEAD', 'refs/heads/seed']);
      if (!ready) {
        failedWarp.resolve(await open(path));
        throw failure;
      }
      return 'ready';
    });

    await Promise.all([
      expect(seed.copy()).rejects.toBe(failure),
      expect(seed.copy()).rejects.toBe(failure),
    ]);
    expect(await readdir(scratch)).toEqual([]);
    const closedWarp = await failedWarp.promise;
    expect(() => closedWarp.as('alice')).toThrow(expect.objectContaining({ code: 'E_WARP_CLOSED' }));
    ready = true;

    try {
      const copy = await seed.copy();
      expect(copy.seeded).toBe('ready');
      expect(git(copy.path, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/seed');
      await seed.dispose();
      expect(await readdir(scratch)).toEqual([basename(copy.path)]);
    } finally {
      await seed.dispose();
    }
  });

  it('keeps the build failure when closing a Warp also fails', async () => {
    const failure = new Error('fixture build failed');
    const closeFailure = new Error('fixture close failed');
    const seed = new WarpWriteSeed(async (path) => {
      const warp = await open(path);
      const close = warp.close.bind(warp);
      vi.spyOn(warp, 'close').mockImplementationOnce(async () => {
        await close();
        throw closeFailure;
      });
      throw failure;
    });

    await expect(seed.copy()).rejects.toMatchObject({
      cause: failure,
      errors: [failure, closeFailure],
    });
    expect(await readdir(scratch)).toEqual([]);
    await seed.dispose();
  });

  it('copies the seed refs and objects independently for each test', async () => {
    const ref = 'refs/fixture/seed';
    let builds = 0;
    const seed = new WarpWriteSeed(async (path) => {
      builds++;
      await writeFile(join(path, 'object'), `seed data ${String(builds)}`);
      const oid = git(path, ['hash-object', '-w', 'object']);
      git(path, ['update-ref', ref, oid]);
      return oid;
    });

    try {
      const first = await seed.copy();
      git(first.path, ['update-ref', '-d', ref]);
      await writeFile(join(first.path, '.git', 'objects', first.seeded.slice(0, 2), first.seeded.slice(2)), 'corrupt object');
      const second = await seed.copy();

      expect(first.path).not.toBe(second.path);
      expect(git(first.path, ['for-each-ref', '--format=%(objectname)', ref])).toBe('');
      expect(git(second.path, ['rev-parse', ref])).toBe(first.seeded);
      expect(git(second.path, ['cat-file', '-p', second.seeded])).toBe('seed data 1');
    } finally {
      await seed.dispose();
    }
  });
});
