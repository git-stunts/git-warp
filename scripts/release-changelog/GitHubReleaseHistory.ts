import { z } from 'zod';

import type CommandRunner from '../coverage-evidence/CommandRunner.ts';
import MergedPullRequest from './MergedPullRequest.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';
import type ReleaseHistory from './ReleaseHistory.ts';

/** More than the repository's merged pull requests: `gh` pages through all of them and stops at the last. */
const PULL_REQUEST_LIMIT = 100_000;
const pullRequestListSchema = z.array(z.object({
  number: z.number(),
  body: z.string(),
  mergeCommit: z.object({ oid: z.string() }).nullable(),
}));

/** Reads tags and commits from `git`, and merged pull requests from `gh`, in the current directory's repository. */
export default class GitHubReleaseHistory implements ReleaseHistory {
  private readonly commands: CommandRunner;

  constructor(commands: CommandRunner) {
    this.commands = commands;
    Object.freeze(this);
  }

  isReleased(tag: string): boolean {
    return this.commands.text('git', ['tag', '--list', tag]).trim().length > 0;
  }

  previousReleaseTag(): string {
    return this.commands.text('git', ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD']).trim();
  }

  commitsBehindMain(): number {
    return Number(this.commands.text('git', ['rev-list', '--count', 'HEAD..refs/remotes/origin/main']).trim());
  }

  lastChangeOf(path: string): string {
    const commit = this.commands.text('git', ['log', '-1', '--format=%H', '--', path]).trim();
    if (commit.length === 0) { throw new ReleaseChangelogError(`no commit in HEAD's history changed ${path}`); }
    return commit;
  }

  /**
   * Selects by commit and not by date, so a pull request that merged on the day of the tag is
   * neither lost nor repeated.
   */
  pullRequestsMergedSince(revision: string): readonly MergedPullRequest[] {
    const commits = new Set(this.commands.text('git', ['rev-list', `${revision}..HEAD`]).split('\n').filter((line) => line.length > 0));
    const listed = pullRequestListSchema.parse(JSON.parse(this.commands.text('gh', [
      'pr', 'list', '--state', 'merged', '--limit', String(PULL_REQUEST_LIMIT), '--json', 'number,body,mergeCommit',
    ])));
    return listed
      .filter(({ mergeCommit }) => mergeCommit !== null && commits.has(mergeCommit.oid))
      .map(({ number, body }) => new MergedPullRequest({ number, body }));
  }
}
