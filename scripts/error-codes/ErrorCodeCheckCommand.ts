import type ErrorCodeCensus from './ErrorCodeCensus.ts';
import ErrorCodeCheckResult from './ErrorCodeCheckResult.ts';
import ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import { readErrorCodePolicy, readSourceTreeCensus } from './SourceTreeErrorCodes.ts';

const PASSED = 'error codes: every literal is pending and every value is pinned\n';

/** The lists the command can print instead of checking. */
const LISTS: ReadonlyMap<string, (census: ErrorCodeCensus) => readonly string[]> = new Map([
  ['pending', (census: ErrorCodeCensus) => census.literalCodes()],
  ['pinned', (census: ErrorCodeCensus) => census.emittedCodes()],
  ['throwers', (census: ErrorCodeCensus) => census.throwerLines()],
]);

/**
 * Checks the error-code adoption of #265 in the repository at `root`, or, with
 * `pending`, `pinned` or `throwers`, prints that list as the source has it now.
 */
export default function runErrorCodeCheck(root: string, argv: readonly string[]): ErrorCodeCheckResult {
  const census = readSourceTreeCensus(root);
  const list = LISTS.get(argv[0] ?? '');
  if (list !== undefined) {
    return new ErrorCodeCheckResult(0, `${list(census).join('\n')}\n`, '');
  }
  const policy = readErrorCodePolicy(root);
  const violations = policy instanceof ErrorCodePolicyRefusal ? [policy.reason] : census.violations(policy);
  return violations.length === 0
    ? new ErrorCodeCheckResult(0, PASSED, '')
    : new ErrorCodeCheckResult(1, '', violations.map((violation) => `${violation}\n`).join(''));
}
