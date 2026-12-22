// Checks the error-code adoption of #265 against its two lists, or prints a list.
//
//   node scripts/error-codes/check-error-codes.ts            check; exit 1 on a violation
//   node scripts/error-codes/check-error-codes.ts pending    print the codes src/ still passes as literals
//   node scripts/error-codes/check-error-codes.ts pinned     print every code value src/ emits
//
// After a family adopts owner constants, regenerate the pending list with
// `pending`. Never regenerate the pinned list to make a check pass: a changed
// value there is a changed public error code.
import process from 'node:process';
import { readErrorCodePolicy, readSourceTreeCensus } from './SourceTreeErrorCodes.ts';

const root = process.cwd();
const census = readSourceTreeCensus(root);
const [mode] = process.argv.slice(2);

if (mode === 'pending' || mode === 'pinned') {
  process.stdout.write(`${(mode === 'pending' ? census.literalCodes() : census.emittedCodes()).join('\n')}\n`);
} else {
  const policy = readErrorCodePolicy(root);
  const violations = typeof policy === 'string' ? [policy] : census.violations(policy);
  for (const violation of violations) {
    process.stderr.write(`${violation}\n`);
  }
  process.stdout.write(violations.length === 0 ? 'error codes: every literal is pending and every value is pinned\n' : '');
  process.exitCode = violations.length === 0 ? 0 : 1;
}
