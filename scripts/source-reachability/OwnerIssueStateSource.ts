import type OwnerIssueState from './OwnerIssueState.ts';
import type OwnerLookupFailure from './OwnerLookupFailure.ts';

/** Reads the state of one owner issue; a failure is a value, not a thrown error. */
export default interface OwnerIssueStateSource {
  stateOf(issue: number): OwnerIssueState | OwnerLookupFailure;
}
