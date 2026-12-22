import OwnerLookupFailure from './OwnerLookupFailure.ts';
import type OwnerIssueStateSource from './OwnerIssueStateSource.ts';
import parseSourceAllowances from './parseSourceAllowances.ts';

/** `passed` is true only when every owner issue was read and is open. */
export type AllowanceOwnerReport = Readonly<{ passed: boolean; violations: readonly string[] }>;

/**
 * An allowance row is an obligation of its owner issue. A closed owner, or an owner whose
 * state cannot be read, fails the gate. Each distinct issue is looked up one time.
 */
export default function checkAllowanceOwners(text: string, source: OwnerIssueStateSource): AllowanceOwnerReport {
  const allowed = parseSourceAllowances(text);
  if (allowed.problems.length > 0) return Object.freeze({ passed: false, violations: allowed.problems });
  const pathsByOwner = new Map<number, string[]>();
  for (const [path, issue] of allowed.owners) pathsByOwner.set(issue, [...(pathsByOwner.get(issue) ?? []), path]);
  const violations: string[] = [];
  for (const [issue, paths] of pathsByOwner) {
    const state = source.stateOf(issue);
    if (state instanceof OwnerLookupFailure) {
      violations.push(`NOT CHECKED owner #${String(issue)} (${String(paths.length)} allowances): ${state.reason}`);
    } else if (state.closed) {
      violations.push(...paths.map((path) => `CLOSED owner #${String(issue)} for allowance ${path}: connect the file, delete it, or move the row to an open owner`));
    }
  }
  return Object.freeze({ passed: violations.length === 0, violations: Object.freeze(violations) });
}
