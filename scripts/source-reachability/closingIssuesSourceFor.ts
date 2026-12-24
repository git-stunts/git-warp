import GhClosingIssuesSource from './GhClosingIssuesSource.ts';
import MergeGroupChange from './MergeGroupChange.ts';
import PullRequestChange from './PullRequestChange.ts';

const PULL_REQUEST = '--pull-request';
const MERGE_GROUP_HEAD = '--merge-group-head';
const USAGE = `Expected ${PULL_REQUEST} <N> or ${MERGE_GROUP_HEAD} <sha>`;
const DECIMAL = /^[1-9][0-9]*$/u;
type ChangeFactory = (value: string) => PullRequestChange | MergeGroupChange;
const CHANGES: ReadonlyMap<string, ChangeFactory> = new Map<string, ChangeFactory>([
  [PULL_REQUEST, (value: string) => new PullRequestChange(pullRequestNumber(value))],
  [MERGE_GROUP_HEAD, (value: string) => new MergeGroupChange(value)],
]);

/**
 * Selects the change whose closing issues gate 4k reads, from the command-line arguments:
 * `--pull-request <N>` on a `pull_request` run, `--merge-group-head <sha>` on a
 * `merge_group` run, and no arguments when nothing merges (a push to `main`). `null` means
 * that no change is under check. Any other argument list is refused.
 */
export default function closingIssuesSourceFor(args: readonly string[]): GhClosingIssuesSource | null {
  if (args.length === 0) return null;
  const [flag, value] = flagAndValue(args);
  const change = CHANGES.get(flag);
  if (change === undefined) throw new RangeError(`${USAGE}; unknown argument: ${flag}`);
  return new GhClosingIssuesSource({ change: change(value) });
}

function flagAndValue(args: readonly string[]): readonly [string, string] {
  const [flag, value] = args;
  if (args.length !== 2 || flag === undefined || value === undefined) throw new RangeError(`${USAGE}: ${args.join(' ')}`);
  return [flag, value];
}

function pullRequestNumber(value: string): number {
  if (!DECIMAL.test(value)) throw new RangeError(`Pull request must be a positive integer: ${value}`);
  return Number(value);
}
