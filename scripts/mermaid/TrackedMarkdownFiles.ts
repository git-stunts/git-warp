import { execFile } from 'node:child_process';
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
    const tracked = await this.#gitPaths(TRACKED_COMMAND);
    const deleted = new Set(await this.#gitPaths(DELETED_COMMAND));
    const paths = tracked.filter((path) => !deleted.has(path)).map((path) => join(this.root, path));
    return Object.freeze(paths.sort());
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
