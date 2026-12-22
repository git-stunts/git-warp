// Gate 4l: the pending error-code list of #265 only shrinks from its branch point.
//
//   node scripts/error-codes/check-error-code-history.ts [base]   base defaults to origin/main
import process from 'node:process';
import PendingListHistory from './PendingListHistory.ts';

const violations = new PendingListHistory(process.cwd()).check(process.argv[2] ?? 'origin/main');
for (const violation of violations) {
  process.stderr.write(`error codes: ${violation}\n`);
}
process.exitCode = violations.length === 0 ? 0 : 1;
if (violations.length === 0) {
  process.stdout.write('error codes: the pending list did not grow from its branch point\n');
}
