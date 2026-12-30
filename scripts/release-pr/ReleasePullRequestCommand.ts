import type ReleaseChangelogStep from './ReleaseChangelogStep.ts';
import type ReleasePullRequest from './ReleasePullRequest.ts';
import ReleasePullRequestError from './ReleasePullRequestError.ts';
import type ReleaseWorkingTree from './ReleaseWorkingTree.ts';

const CHANGELOG = 'CHANGELOG.md';

/** Composes the release PR only when the release branch holds the generated changelog. */
export default class ReleasePullRequestCommand {
  readonly #changelog: ReleaseChangelogStep;
  readonly #workingTree: ReleaseWorkingTree;

  constructor({ changelog, workingTree }: { readonly changelog: ReleaseChangelogStep; readonly workingTree: ReleaseWorkingTree }) {
    this.#changelog = changelog;
    this.#workingTree = workingTree;
    Object.freeze(this);
  }

  /** Runs the changelog generator, refuses an uncommitted result, and then returns the PR body. */
  body(pullRequest: ReleasePullRequest): string {
    const report = this.#changelog.generate(pullRequest.tag);
    if (this.#workingTree.changesAgainstHead(CHANGELOG)) {
      throw new ReleasePullRequestError(`${report}\nreview, commit and push ${CHANGELOG}, then run this command again`);
    }
    return pullRequest.body();
  }
}
