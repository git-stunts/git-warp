import { GitPlumbingError } from '@git-stunts/plumbing/errors';
import type { GitError } from './gitErrorClassification.ts';

/** The most UTF-16 code units of Git's stderr that a warning carries: the last ones, where Git says why it stopped. */
const STDERR_LIMIT = 2_000;
/** The second half of a character that the limit cut in two. */
const LEADING_LOW_SURROGATE = /^[\uDC00-\uDFFF]/;

/**
 * What one failed step of pack maintenance said (#1041). It says nothing about what the step did.
 * The constructor accepts every thrown value and never throws: a fact that cannot be read has its fallback.
 */
export default class PackMaintenanceError {
  readonly reason: string;
  readonly stderr: string;
  /** Plumbing stopped waiting for the command, so the command may have completed or may still run. */
  readonly deadline: boolean;

  constructor(error: unknown) {
    this.reason = readOr('The failure has no readable reason', () => String(error instanceof Error ? error.message : error));
    this.stderr = readOr('', () => error instanceof Error ? endOfStderr(error) : '');
    this.deadline = readOr(false, () => error instanceof GitPlumbingError && passedDeadline(error.details));
    Object.freeze(this);
  }

  /** The log fields of the step: `stderr` only when Git printed something. */
  fields(): Readonly<{ reason: string; stderr?: string }> {
    return this.stderr === '' ? { reason: this.reason } : { reason: this.reason, stderr: this.stderr };
  }
}

/** One fact of a failure, or the fallback when reading it throws. */
function readOr<T>(fallback: T, read: () => T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function endOfStderr({ details }: GitError): string {
  return (details?.stderr ?? '').trim().slice(-STDERR_LIMIT).replace(LEADING_LOW_SURROGATE, '');
}

/** Plumbing marks a process that it stopped with `timedOut`, and a call past its total budget with `totalTimeout`. */
function passedDeadline(details: unknown): boolean {
  if (typeof details !== 'object' || details === null) { return false; }
  return ('timedOut' in details && details.timedOut === true) || 'totalTimeout' in details;
}
