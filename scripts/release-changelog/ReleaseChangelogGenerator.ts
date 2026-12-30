import { readFileSync, writeFileSync } from 'node:fs';

import type ReleaseChangelogStep from '../release-pr/ReleaseChangelogStep.ts';
import type MergedPullRequest from './MergedPullRequest.ts';
import ReleaseChangelogComposer from './ReleaseChangelogComposer.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';
import type ReleaseHistory from './ReleaseHistory.ts';

/** Writes the release section of the changelog file from the pull requests merged since the previous release. */
export default class ReleaseChangelogGenerator implements ReleaseChangelogStep {
  readonly #history: ReleaseHistory;
  readonly #path: string;
  readonly #date: string;

  constructor({ history, path, date }: { readonly history: ReleaseHistory; readonly path: string; readonly date: string }) {
    this.#history = history;
    this.#path = path;
    this.#date = date;
    Object.freeze(this);
  }

  /** Released sections are never rewritten, so an existing tag is refused. */
  generate(tag: string): string {
    const composer = new ReleaseChangelogComposer({ tag, date: this.#date });
    if (this.#history.isReleased(tag)) { throw new ReleaseChangelogError(`${tag} is already released`); }
    const behind = this.#history.commitsBehindMain();
    if (behind > 0) {
      throw new ReleaseChangelogError(`this branch is behind origin/main by ${String(behind)} commit(s), and the entries that merged there would be lost; `
        + 'merge origin/main into the release branch and run this command again. '
        + 'A maintenance release does not use this command: write its dated section by hand on its release branch ("Maintenance Releases" in .github/RELEASE.md)');
    }
    const previous = this.#history.previousReleaseTag();
    const pullRequests = this.#history.pullRequestsMergedSince(previous);
    const changelog = readFileSync(this.#path, 'utf8');
    const composed = composer.compose({ changelog, pullRequests });
    if (composed !== changelog) { writeFileSync(this.#path, composed); }
    return report(previous, pullRequests);
  }
}

function report(previous: string, pullRequests: readonly MergedPullRequest[]): string {
  const count = pullRequests.reduce((sum, pullRequest) => sum + pullRequest.changelog().entries.length, 0);
  const without = pullRequests.filter((pullRequest) => !pullRequest.changelog().present);
  const read = `changelog entries: ${String(count)}; pull requests merged since ${previous}: ${String(pullRequests.length)}`;
  return without.length === 0
    ? read
    : `${read}\nwithout a "## Changelog" section: ${without.map(({ number }) => `#${String(number)}`).join(', ')}`;
}
