/** The GitHub state of the issue that owns a source allowance row. */
export default class OwnerIssueState {
  static readonly OPEN = 'open';
  static readonly CLOSED = 'closed';

  readonly issue: number;
  readonly state: typeof OwnerIssueState.OPEN | typeof OwnerIssueState.CLOSED;

  constructor(issue: number, state: string) {
    if (!Number.isSafeInteger(issue) || issue < 1) throw new RangeError(`Owner issue must be a positive integer: ${String(issue)}`);
    if (state !== OwnerIssueState.OPEN && state !== OwnerIssueState.CLOSED) throw new RangeError(`Unknown owner issue state: ${state}`);
    this.issue = issue;
    this.state = state;
    Object.freeze(this);
  }

  get closed(): boolean {
    return this.state === OwnerIssueState.CLOSED;
  }
}
