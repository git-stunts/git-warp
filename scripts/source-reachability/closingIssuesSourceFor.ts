import GhClosingIssuesSource from './GhClosingIssuesSource.ts';
import MergeGroupChange from './MergeGroupChange.ts';
import PullRequestChange from './PullRequestChange.ts';

const PULL_REQUEST = '--pull-request';
const MERGE_GROUP_HEAD = '--merge-group-head';
const DECIMAL = /^[1-9][0-9]*$/u;

/**
 * Selects the change whose closing issues gate 4k reads, from the command-line arguments:
 * `--pull-request <N>` on a `pull_request` run, `--merge-group-head <sha>` on a
 * `merge_group` run, and no arguments when nothing merges (a push to `main`). `null` means
 * that no change is under check. Any other argument list is refused.
 */
export default function closingIssuesSourceFor(args: readonly string[]): GhClosingIssuesSource | null {
  if (args.length === 0) return null;
  const [flag, value] = args;
  if (args.length !== 2 || value === undefined) throw new RangeError(`Expected ${PULL_REQUEST} <N> or ${MERGE_GROUP_HEAD} <sha>: ${args.join(' ')}`);
  if (flag === PULL_REQUEST) {
    if (!DECIMAL.test(value)) throw new RangeError(`Pull request must be a positive integer: ${value}`);
    return new GhClosingIssuesSource({ change: new PullRequestChange(Number(value)) });
  }
  if (flag === MERGE_GROUP_HEAD) return new GhClosingIssuesSource({ change: new MergeGroupChange(value) });
  throw new RangeError(`Unknown argument: ${String(flag)}`);
}
