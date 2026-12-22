// Checks the error-code adoption of #265 against its lists, or prints a list.
//
//   node scripts/error-codes/check-error-codes.ts            check; exit 1 on a violation
//   node scripts/error-codes/check-error-codes.ts pending    print the codes src/ still passes as literals
//   node scripts/error-codes/check-error-codes.ts pinned     print the E_ code values in src/ tokens (the census)
//   node scripts/error-codes/check-error-codes.ts throwers   print each literal code with the error classes that throw it
//
// After a family adopts owner constants, regenerate the pending list with
// `pending`. Never regenerate the pinned list to make a check pass: a changed
// value there is a changed public error code. The logic is in
// ErrorCodeCommandLine.ts, where the unit tests import it.
import process from 'node:process';
import { runCheckCommand } from './ErrorCodeCommandLine.ts';

runCheckCommand(process, process.cwd(), process.argv.slice(2));
