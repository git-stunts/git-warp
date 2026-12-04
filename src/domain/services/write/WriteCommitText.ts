import WarpError from '../../errors/WarpError.ts';

/** A full SHA-1 or SHA-256 object id, as a publication names its commit. */
const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Refuses anything but a full object id, so a finalized outcome never names a partial or altered commit. */
export function requireWriteCommit(commit: string, owner: string): void {
  if (!COMMIT_PATTERN.test(commit)) {
    throw new WarpError(`${owner} names a full commit id`, 'E_WRITE_OUTCOME');
  }
}
