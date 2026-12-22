// Gate 4l: since the branch point, the pending error-code list of #265 only
// shrank, and a pinned value left only by a line in the retirement list.
//
//   node scripts/error-codes/check-error-code-history.ts [base]   base defaults to origin/main
//
// The logic is in ErrorCodeCommandLine.ts, where the unit tests import it.
import process from 'node:process';
import { runHistoryCommand } from './ErrorCodeCommandLine.ts';

runHistoryCommand(process, process.cwd(), process.argv.slice(2));
