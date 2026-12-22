import type CommandProcess from './CommandProcess.ts';
import runErrorCodeCheck from './ErrorCodeCheckCommand.ts';
import ErrorCodeListHistory from './ErrorCodeListHistory.ts';

/** Gate 4l compares with this base unless the command names one. */
const DEFAULT_BASE = 'origin/main';

/** `check-error-codes.ts [pending|pinned|throwers]`: check the lists, or print one. */
export function runCheckCommand(host: CommandProcess, root: string, argv: readonly string[]): void {
  const result = runErrorCodeCheck(root, argv);
  host.stdout.write(result.stdout);
  host.stderr.write(result.stderr);
  host.exitCode = result.exitCode;
}

/** `check-error-code-history.ts [base]`: Gate 4l, the list changes since the branch point. */
export function runHistoryCommand(host: CommandProcess, root: string, argv: readonly string[]): void {
  const violations = new ErrorCodeListHistory(root).check(argv[0] ?? DEFAULT_BASE);
  for (const violation of violations) {
    host.stderr.write(`error codes: ${violation}\n`);
  }
  if (violations.length === 0) {
    host.stdout.write('error codes: the lists changed only as the policy allows since the branch point\n');
  }
  host.exitCode = violations.length === 0 ? 0 : 1;
}
