/** A lookup that could not read the issues a change closes. It never counts as "closes none". */
export default class ClosingIssuesLookupFailure {
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
    Object.freeze(this);
  }
}
