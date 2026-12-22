import { spawnSync } from 'node:child_process';
import OwnerIssueState from './OwnerIssueState.ts';
import OwnerLookupFailure from './OwnerLookupFailure.ts';
import type OwnerIssueStateSource from './OwnerIssueStateSource.ts';

/** Allowance rows name issues of this repository with a bare `#N`. */
export const ALLOWANCE_OWNER_REPOSITORY = 'git-stunts/git-warp';
const GH_TIMEOUT_MS = 30_000;
const GH_OUTPUT_BYTES = 65_536;

/** Reads owner issue states through `gh api`, which takes its token from GH_TOKEN in CI. */
export default class GhOwnerIssueStateSource implements OwnerIssueStateSource {
  private readonly command: string;

  constructor(options: Readonly<{ command?: string }> = {}) {
    this.command = options.command ?? 'gh';
    Object.freeze(this);
  }

  stateOf(issue: number): OwnerIssueState | OwnerLookupFailure {
    const result = spawnSync(this.command, ['api', `repos/${ALLOWANCE_OWNER_REPOSITORY}/issues/${String(issue)}`, '--jq', '.state'], {
      encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: GH_OUTPUT_BYTES,
    });
    if (result.error !== undefined) return new OwnerLookupFailure(issue, 'gh api could not run');
    if (result.status !== 0) return new OwnerLookupFailure(issue, `gh api failed with status ${String(result.status)}`);
    const state = result.stdout.trim();
    if (state !== OwnerIssueState.OPEN && state !== OwnerIssueState.CLOSED) {
      return new OwnerLookupFailure(issue, `unexpected issue state "${state}"`);
    }
    return new OwnerIssueState(issue, state);
  }
}
