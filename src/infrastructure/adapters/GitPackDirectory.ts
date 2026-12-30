import { readdir } from 'node:fs/promises';
import type { GitPlumbing } from './gitErrorClassification.ts';

/**
 * The pack count above which git-warp reduces the packs of a repository (#1041). It is an
 * internal constant, not configuration. In the measurements on the issue, a 30-process save
 * took 22.0 ms with 1 pack and 39.4 ms with 120 packs. Read linearly, a save passes 1.5 times
 * its one-pack cost near 76 packs and costs about 1.3 times at 50.
 */
export const PACK_COUNT_THRESHOLD = 50;

const PACK_SUFFIX = '.pack';

/**
 * The pack directory of one repository, shared by all its linked worktrees. Git names the
 * directory once; each count after that is one directory listing and starts no Git process.
 */
export default class GitPackDirectory {
  readonly #plumbing: Pick<GitPlumbing, 'execute'>;
  #path: string | null = null;

  constructor(options: { readonly plumbing: Pick<GitPlumbing, 'execute'> }) {
    this.#plumbing = options.plumbing;
  }

  /** The absolute path of the directory, which need not exist. */
  async path(): Promise<string> {
    this.#path ??= (await this.#plumbing.execute({
      args: ['rev-parse', '--path-format=absolute', '--git-path', 'objects/pack'],
    })).trim();
    return this.#path;
  }

  /** The number of packs, cruft and kept packs too: a Git process searches them all. */
  async count(): Promise<number> {
    const files = await filesIn(await this.path());
    return files.filter((file) => file.endsWith(PACK_SUFFIX)).length;
  }
}

/** A repository that never held a pack can lack the directory. */
async function filesIn(directory: string): Promise<readonly string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}
