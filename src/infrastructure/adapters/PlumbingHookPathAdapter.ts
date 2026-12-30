import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import type { GitPlumbing } from './GitTimelineHistoryAdapter.ts';
import HookPathPort from '../../ports/HookPathPort.ts';

type PathUtils = {
  resolve(...segments: string[]): string;
};

/**
 * The hook that Git is asked about. For an empty `core.hooksPath`, Git prints `./` for the directory, as it does for
 * the path `./`. For a hook it prints `/<hook>`, and for no other path, so the question is about a hook.
 */
const ANY_HOOK = 'post-merge';

/**
 * Plumbing trims the answer, and a path can start with a space. `--is-bare-repository` prints one word on a line
 * before the path, so that the path is not at the start.
 */
const ANSWER = /^(?:true|false)\r?\n(?<hookPath>.+?)(?:\r?\n)?$/su;

export default class PlumbingHookPathAdapter extends HookPathPort {
  private readonly _plumbing: GitPlumbing;
  private readonly _path: PathUtils;

  constructor({
    plumbing,
    path,
  }: {
    plumbing: GitPlumbing;
    path: PathUtils;
  }) {
    super();
    this._plumbing = plumbing;
    this._path = path;
  }

  /**
   * Git itself names the directory that it runs hooks from: it applies `core.hooksPath`, expands `~` in it, and
   * finds the shared directory of a linked worktree. When Git gives no answer, this rejects (#1656).
   */
  override async resolveHooksDir(repoPath: string): Promise<string> {
    const printed = await this._plumbing.execute({ args: ['rev-parse', '--is-bare-repository', '--git-path', `hooks/${ANY_HOOK}`] });
    const hookPath = ANSWER.exec(printed)?.groups?.['hookPath'];
    if (hookPath === undefined || hookPath === `/${ANY_HOOK}`) {
      throw new AdapterValidationError('Git names no hooks directory: core.hooksPath is empty, or the answer has no path');
    }
    return this._path.resolve(repoPath, hookPath, '..');
  }
}
