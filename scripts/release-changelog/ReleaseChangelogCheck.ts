import { readFileSync } from 'node:fs';

import { RELEASE_TAG } from '../release-pr/ReleasePullRequest.ts';
import ChangelogSectionText from './ChangelogSectionText.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';
import type ReleaseHistory from './ReleaseHistory.ts';

/**
 * The last check before the tag. An entry that the dated section does not hold at the tag is
 * lost, because the next release reads only the pull requests that merged after the tag.
 */
export default class ReleaseChangelogCheck {
  readonly #history: ReleaseHistory;
  readonly #path: string;

  constructor({ history, path }: { readonly history: ReleaseHistory; readonly path: string }) {
    this.#history = history;
    this.#path = path;
    Object.freeze(this);
  }

  /** Changes nothing. Throws with the number of each pull request that the dated section does not account for. */
  verify(tag: string): string {
    if (!RELEASE_TAG.test(tag)) { throw new ReleaseChangelogError(`invalid release tag: '${tag}'`); }
    if (this.#history.isReleased(tag)) { throw new ReleaseChangelogError(`${tag} is already released`); }
    const pullRequests = this.#history.pullRequestsMergedSince(this.#history.previousReleaseTag());
    const section = ChangelogSectionText.released(readFileSync(this.#path, 'utf8'), tag.slice(1));
    const missing = pullRequests.filter((pullRequest) => pullRequest.changelog().entries.some((entry) => !section.holds(entry)));
    // Whoever last generated the section read the list of the pull requests without one, up to that commit.
    const unread = this.#history.pullRequestsMergedSince(this.#history.lastChangeOf(this.#path))
      .filter((pullRequest) => !pullRequest.changelog().present);
    const problems = [
      ...missing.map(({ number }) => `#${String(number)} has an entry that the ${tag} section does not hold`),
      ...unread.map(({ number }) => `#${String(number)} merged after the last change to ${this.#path} and has no "## Changelog" section`),
    ];
    if (problems.length > 0) {
      throw new ReleaseChangelogError(`${this.#path} does not account for every pull request in ${tag}:\n${problems.join('\n')}\n`
        + 'Follow "When the pre-tag changelog check fails" in .github/RELEASE.md.');
    }
    return `${this.#path} accounts for the ${String(pullRequests.length)} pull requests in ${tag}`;
  }
}
