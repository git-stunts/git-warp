import type ClosingIssues from './ClosingIssues.ts';
import type ClosingIssuesLookupFailure from './ClosingIssuesLookupFailure.ts';

/** Reads the issues that one change closes; a failure is a value, not a thrown error. */
export default interface ClosingIssuesSource {
  closingIssues(): ClosingIssues | ClosingIssuesLookupFailure;
}
