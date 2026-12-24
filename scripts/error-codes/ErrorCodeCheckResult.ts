/** What `check-error-codes.ts` prints and how it exits. */
export default class ErrorCodeCheckResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;

  constructor(exitCode: number, stdout: string, stderr: string) {
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
    Object.freeze(this);
  }
}
