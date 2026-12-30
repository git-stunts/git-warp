import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { GitPlumbing } from './gitErrorClassification.ts';

/**
 * The file in which Git lists the cut commits of a shallow clone, shared by all linked
 * worktrees (#1677). A repository without it has no cut. Git names the file once; each
 * check after that is one `stat` and starts no Git process.
 */
export default class GitShallowFile {
  readonly #plumbing: Pick<GitPlumbing, 'execute'>;
  #path: string | null = null;

  constructor(options: { readonly plumbing: Pick<GitPlumbing, 'execute'> }) {
    this.#plumbing = options.plumbing;
  }

  /** False only when the file is known to be absent. A path or a file that cannot be read is no proof. */
  async mayExist(): Promise<boolean> {
    try {
      const path = await this.#locate();
      return !isAbsolute(path) || await isPresent(path);
    } catch {
      return true;
    }
  }

  async #locate(): Promise<string> {
    this.#path ??= (await this.#plumbing.execute({
      args: ['rev-parse', '--path-format=absolute', '--git-path', 'shallow'],
    })).trim();
    return this.#path;
  }
}

async function isPresent(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}
