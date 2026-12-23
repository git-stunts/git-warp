/** The issues of this repository that a change closes when it merges (#1529). */
export default class ClosingIssues {
  static readonly NONE = new ClosingIssues([]);

  readonly issues: ReadonlySet<number>;

  constructor(issues: Iterable<number>) {
    const accepted = new Set<number>();
    for (const issue of issues) {
      if (!Number.isSafeInteger(issue) || issue < 1) throw new RangeError(`Closing issue must be a positive integer: ${String(issue)}`);
      accepted.add(issue);
    }
    this.issues = accepted;
    Object.freeze(this);
  }

  closes(issue: number): boolean {
    return this.issues.has(issue);
  }
}
