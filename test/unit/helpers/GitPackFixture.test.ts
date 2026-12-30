import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { objectContents, objectIds, packFiles, writePacks } from '../../helpers/GitPackFixture.ts';
import { disposeWarpFixtures, git, repository } from '../../helpers/WarpWriteFixture.ts';

/** Every path in the Git directory, and the configuration that the fixture sets. */
function gitDirectoryState(path: string): { readonly files: readonly string[]; readonly config: string } {
  const gitDirectory = join(path, '.git');
  return {
    files: readdirSync(gitDirectory, { recursive: true, encoding: 'utf8' }).sort(),
    config: readFileSync(join(gitDirectory, 'config'), 'utf8'),
  };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await disposeWarpFixtures();
});

describe('GitPackFixture', () => {
  it.each([
    ['GIT_DIR', '.git'],
    ['GIT_OBJECT_DIRECTORY', join('.git', 'objects')],
  ])('writes only the named repository when %s names another one', async (variable, location) => {
    const target = await repository();
    const other = await repository();
    const before = gitDirectoryState(other);
    vi.stubEnv(variable, join(other, location));

    writePacks(target, 2);

    expect(gitDirectoryState(other)).toEqual(before);
    expect(packFiles(target)).toHaveLength(2);
    expect(gitDirectoryState(target).config).toMatch(/unpackLimit = 1/u);
  });

  it('lists every object of a repository, and shows a lost object as missing', async () => {
    const path = await repository();
    writePacks(path, 1);
    const idOf = (name: string): string => git(path, ['rev-parse', name]);
    const blob = idOf('fixture-0:fixture.txt');
    const lost = '0'.repeat(40);

    expect(objectIds(path)).toEqual(expect.arrayContaining([idOf('fixture-0'), idOf('fixture-0^{tree}'), blob]));
    expect(objectContents(path, [blob, lost])).toBe(`${blob} blob 9\nfixture-0\n${lost} missing\n`);
  });
});
