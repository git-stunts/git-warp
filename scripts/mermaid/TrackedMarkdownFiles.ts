import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const TRACKED_COMMAND = Object.freeze(['ls-files', '-z', '--', '*.md']);
const DELETED_COMMAND = Object.freeze(['ls-files', '-z', '--deleted', '--', '*.md']);
const MAX_LIST_BYTES = 64 * 1024 * 1024;

/**
 * The Markdown files of one repository that Mermaid validation reads: the
 * files that Git tracks. Ignored and untracked files, such as linked
 * worktrees under `.claude/worktrees/`, are not read (#1305).
 */
export default class TrackedMarkdownFiles {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    Object.freeze(this);
  }

  /**
   * Absolute paths, sorted. A tracked file that is deleted from the working
   * tree is left out, because there is nothing to read. Rejects when the root
   * is not a Git working tree.
   */
  async list(): Promise<readonly string[]> {
    const tracked = new Set(await this.#gitPaths(TRACKED_COMMAND));
    const deleted = new Set(await this.#gitPaths(DELETED_COMMAND));
    const candidates = [...tracked].filter((path) => !deleted.has(path));
    const checked = await Promise.all(
      candidates.map(async (path) => {
        const absolute = join(this.root, path);
        return (await this.#isRegularFile(absolute)) ? absolute : null;
      }),
    );
    const paths = checked.filter((path): path is string => path !== null);
    return Object.freeze(paths.sort());
  }

  async #isRegularFile(filePath: string): Promise<boolean> {
    try {
      return (await lstat(filePath)).isFile();
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return false;
      }
      throw error;
    }
  }

  async #gitPaths(command: readonly string[]): Promise<readonly string[]> {
    let stdout: string;
    try {
      ({ stdout } = await runFile('git', command, {
        cwd: this.root,
        encoding: 'utf8',
        maxBuffer: MAX_LIST_BYTES,
      }));
    } catch (error) {
      throw new Error(`Mermaid validation could not list tracked Markdown files in ${this.root}`, { cause: error });
    }
    return stdout.split('\0').filter((path) => path !== '');
  }
}
