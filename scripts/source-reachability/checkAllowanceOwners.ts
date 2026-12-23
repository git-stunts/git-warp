import type ClosingIssues from './ClosingIssues.ts';
import ClosingIssuesLookupFailure from './ClosingIssuesLookupFailure.ts';
import OwnerIssueState from './OwnerIssueState.ts';
import type OwnerLookupFailure from './OwnerLookupFailure.ts';
import type OwnerIssueStateSource from './OwnerIssueStateSource.ts';
import parseSourceAllowances from './parseSourceAllowances.ts';

/** `passed` is true only when every owner issue was read, is open, and stays open after the change. */
export type AllowanceOwnerReport = Readonly<{ passed: boolean; violations: readonly string[] }>;

/**
 * An allowance row is an obligation of its owner issue. A closed owner, an owner that the
 * change closes when it merges (#1529), or an owner whose state cannot be read, fails the
 * gate. So does a failed read of the issues that the change closes. Each distinct issue is
 * looked up one time.
 */
export default function checkAllowanceOwners(
  text: string, source: OwnerIssueStateSource, closing: ClosingIssues | ClosingIssuesLookupFailure,
): AllowanceOwnerReport {
  const allowed = parseSourceAllowances(text);
  if (allowed.problems.length > 0) return Object.freeze({ passed: false, violations: allowed.problems });
  const closingViolations = closing instanceof ClosingIssuesLookupFailure ? [`NOT CHECKED closing issues: ${closing.reason}`] : [];
  const ownerViolations = [...groupByOwner(allowed.owners)]
    .flatMap(([issue, paths]) => violationsOf(paths, source.stateOf(issue), closing));
  const violations = [...closingViolations, ...ownerViolations];
  return Object.freeze({ passed: violations.length === 0, violations: Object.freeze(violations) });
}

function groupByOwner(owners: ReadonlyMap<string, number>): ReadonlyMap<number, readonly string[]> {
  const pathsByOwner = new Map<number, string[]>();
  for (const [path, issue] of owners) pathsByOwner.set(issue, [...(pathsByOwner.get(issue) ?? []), path]);
  return pathsByOwner;
}

/** `state` names the owner issue: both an `OwnerIssueState` and an `OwnerLookupFailure` carry it. */
function violationsOf(
  paths: readonly string[], state: OwnerIssueState | OwnerLookupFailure, closing: ClosingIssues | ClosingIssuesLookupFailure,
): readonly string[] {
  const { issue } = state;
  if (!(state instanceof OwnerIssueState)) {
    return [`NOT CHECKED owner #${String(issue)} (${String(paths.length)} allowances): ${state.reason}`];
  }
  if (state.closed) {
    return paths.map((path) => `CLOSED owner #${String(issue)} for allowance ${path}: connect the file, or delete it and its allowance`);
  }
  if (closing instanceof ClosingIssuesLookupFailure || !closing.closes(issue)) return [];
  return paths.map((path) => `CLOSING owner #${String(issue)} for allowance ${path}: this change closes #${String(issue)}; connect the file, or delete it and its allowance`);
}
