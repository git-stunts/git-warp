// Checks the error-code adoption of #265 against its two lists, or prints a list.
//
//   node scripts/error-codes/check-error-codes.ts            check; exit 1 on a violation
//   node scripts/error-codes/check-error-codes.ts pending    print the codes src/ still passes as literals
//   node scripts/error-codes/check-error-codes.ts pinned     print every code value src/ emits
//   node scripts/error-codes/check-error-codes.ts throwers   print each literal code with the error classes that throw it
//
// After a family adopts owner constants, regenerate the pending list with
// `pending`. Never regenerate the pinned list to make a check pass: a changed
// value there is a changed public error code.
import process from 'node:process';
import runErrorCodeCheck from './ErrorCodeCheckCommand.ts';

const result = runErrorCodeCheck(process.cwd(), process.argv.slice(2));
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
