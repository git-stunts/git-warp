/** A change under review: one pull request, checked on its `pull_request` run. */
export default class PullRequestChange {
  readonly number: number;

  constructor(number: number) {
    if (!Number.isSafeInteger(number) || number < 1) throw new RangeError(`Pull request must be a positive integer: ${String(number)}`);
    this.number = number;
    Object.freeze(this);
  }
}
