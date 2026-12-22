/** A lookup that could not read an owner issue state. It never counts as an open owner. */
export default class OwnerLookupFailure {
  readonly issue: number;
  readonly reason: string;

  constructor(issue: number, reason: string) {
    this.issue = issue;
    this.reason = reason;
    Object.freeze(this);
  }
}
