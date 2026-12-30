import type { GitPlumbing } from './GitTimelineHistoryAdapter.ts';
import HookPathPort from '../../ports/HookPathPort.ts';

type PathUtils = {
  resolve(...segments: string[]): string;
};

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
    const hooksDir = await this._plumbing.execute({ args: ['rev-parse', '--git-path', 'hooks'] });
    return this._path.resolve(repoPath, hooksDir.trim());
  }
}
