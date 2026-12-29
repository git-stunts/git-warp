import type MergedPullRequest from './MergedPullRequest.ts';

/** What the changelog generator needs to know about tags and merged pull requests. */
export default interface ReleaseHistory {
  /** True when the tag exists, so its changelog section is fixed. */
  isReleased(tag: string): boolean;
  /** The nearest version tag that HEAD contains. */
  previousReleaseTag(): string;
  /** Every pull request whose merge commit HEAD contains and `tag` does not. */
  pullRequestsMergedSince(tag: string): readonly MergedPullRequest[];
}
