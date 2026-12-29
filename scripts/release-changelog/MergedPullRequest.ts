import PullRequestChangelog from './PullRequestChangelog.ts';
import ReleaseChangelogError from './ReleaseChangelogError.ts';

/** A merged pull request, the source of the changelog entries in its body. */
export default class MergedPullRequest {
  readonly number: number;
  readonly body: string;

  constructor({ number, body }: { readonly number: number; readonly body: string }) {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new ReleaseChangelogError(`invalid pull request number: ${String(number)}`);
    }
    this.number = number;
    this.body = body;
    Object.freeze(this);
  }

  /** The body's changelog section. A refused section names this pull request. */
  changelog(): PullRequestChangelog {
    try {
      return new PullRequestChangelog(this.body);
    } catch (error) {
      if (!(error instanceof ReleaseChangelogError)) throw error;
      throw new ReleaseChangelogError(`pull request #${String(this.number)}: ${error.message}`);
    }
  }
}
