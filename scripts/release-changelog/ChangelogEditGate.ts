import ReleasePullRequest from '../release-pr/ReleasePullRequest.ts';

const CHANGELOG = 'CHANGELOG.md';

/** Only the release pull request changes `CHANGELOG.md`, so no two other pull requests conflict on it. */
export default class ChangelogEditGate {
  readonly headBranch: string;

  constructor(headBranch: string) {
    this.headBranch = headBranch;
    Object.freeze(this);
  }

  /** Why the change is refused, or null when it is accepted. */
  refusal(changedPaths: readonly string[]): string | null {
    if (!changedPaths.includes(CHANGELOG) || ReleasePullRequest.isReleaseBranch(this.headBranch)) {
      return null;
    }
    return `${CHANGELOG} changes only in the release pull request, from a release/vX.Y.Z branch, not from '${this.headBranch}'. `
      + 'Undo the change to the file and put the entry in the "## Changelog" section of the pull request body.';
  }
}
