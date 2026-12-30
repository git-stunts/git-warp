import type MergedPullRequest from './MergedPullRequest.ts';

/** What the changelog generator needs to know about tags, commits and merged pull requests. */
export default interface ReleaseHistory {
  /** True when the tag exists, so its changelog section is fixed. */
  isReleased(tag: string): boolean;
  /** The nearest version tag that HEAD contains. */
  previousReleaseTag(): string;
  /** The number of commits on `origin/main` that HEAD does not contain. */
  commitsBehindMain(): number;
  /** The newest commit in HEAD's history that changed `path`. */
  lastChangeOf(path: string): string;
  /** Every pull request whose merge commit HEAD contains and `revision` does not. */
  pullRequestsMergedSince(revision: string): readonly MergedPullRequest[];
}
