/**
 * Git error classification and retry configuration for persistence adapters.
 *
 * Pure functions that classify raw Git plumbing errors into typed
 * PersistenceError categories. Extracted from GitTimelineHistoryAdapter to keep
 * the adapter under the 500 LOC limit.
 */
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import { readGitCasErrorCode } from './GitCasErrorCode.ts';
import type { OperationPolicyExecuteOptions } from '../../ports/OperationPolicyPort.ts';

// ---------------------------------------------------------------------------
// Types — shapes of errors and dependencies from the Git plumbing boundary
// ---------------------------------------------------------------------------

export interface GitErrorDetails {
  readonly stderr?: string;
  readonly stdout?: string;
  /** The exit code, or `null` when the process ended without one of its own. */
  readonly code?: number | null;
  /** Plumbing stopped the process at its time limit. The code it gives with this is not Git's. */
  readonly timedOut?: boolean;
}

/** Shape of errors produced by @git-stunts/plumbing commands. */
export interface GitError extends Error {
  readonly details?: GitErrorDetails;
  readonly exitCode?: number;
  /**
   * Upstream plumbing commands use `code` for a numeric exit/errno
   * value. When a non-Error throwable is wrapped into a PersistenceError
   * by `toGitError`, the WarpError inheritance surfaces `code` as a
   * string — accept both at the boundary so the union narrows cleanly.
   */
  readonly code?: number | string;
}

/** How a Git process ended. */
export interface GitProcessEnd {
  readonly code?: number | null;
  readonly stderr?: string;
  readonly timedOut?: boolean;
  /** The signal that ended the process, if any. */
  readonly signal?: string | null;
  /** Why the process did not start. */
  readonly error?: Error;
}

/** Shape of a stream with a collect() method from plumbing. */
export interface CollectableStream extends AsyncIterable<Uint8Array> {
  collect(opts?: { asString?: boolean; maxBytes?: number }): Promise<Buffer | string>;
  readonly finished?: Promise<GitProcessEnd>;
}

/** What plumbing reads from the retry policy of a call. Its `CommandRetryPolicy` has this shape. */
export interface GitCommandRetryPolicy {
  /** How many times plumbing may start the command. */
  readonly maxAttempts: number;
  /**
   * The retry budget, in milliseconds: no attempt after the first starts once it has passed. It does
   * not stop a running attempt or change its outcome. 0 means no budget.
   */
  readonly totalTimeout: number;
  /** The wait before the next attempt, in milliseconds. Plumbing calls it only when an attempt remains. */
  getDelay(_attempt: number): number;
}

/** Options accepted by Git plumbing command execution. */
export interface GitPlumbingExecuteOptions {
  readonly args: string[];
  readonly input?: string | Buffer;
  readonly env?: Readonly<Record<string, string>>;
  /** Without it, plumbing makes up to three attempts, and starts none after 30 seconds. */
  readonly retryPolicy?: GitCommandRetryPolicy;
  /**
   * The time limit of each attempt's process, in milliseconds: an integer from 1 to 2,147,483,647.
   * Plumbing stops the process at the limit and rejects. Without it, the limit is 120 seconds.
   */
  readonly timeout?: number;
}

/** Options accepted by Git plumbing streaming command execution. */
export interface GitPlumbingStreamOptions {
  readonly args: string[];
  readonly input?: string | Buffer;
  readonly env?: Readonly<Record<string, string>>;
}

/** Options accepted by the Git plumbing command that returns a status. */
export interface GitPlumbingStatusOptions {
  readonly args: string[];
  readonly maxBytes?: number;
}

/** Minimal contract for the plumbing dependency injected into adapters. */
export interface GitPlumbing {
  readonly emptyTree: string;
  execute(options: GitPlumbingExecuteOptions): Promise<string>;
  executeStream(options: GitPlumbingStreamOptions): Promise<CollectableStream>;
  /** The plumbing package has it. Nothing in git-warp calls it, so other plumbing can leave it out. */
  readonly executeWithStatus?: (this: Pick<GitPlumbing, 'executeStream'>, options: GitPlumbingStatusOptions) => Promise<{ readonly stdout: string; readonly status: number }>;
}

// ---------------------------------------------------------------------------
// Error pattern constants
// ---------------------------------------------------------------------------

/** Transient Git errors safe to retry (lock contention, I/O, timeout). */
const TRANSIENT_ERROR_PATTERNS: readonly string[] = [
  'cannot lock ref',
  'resource temporarily unavailable',
  'connection timed out',
];

/** Stderr patterns indicating a missing Git object. */
const MISSING_OBJECT_PATTERNS: readonly string[] = [
  'bad object',
  'not a valid object name',
  'does not point to a valid object',
  'missing object',
  'not a commit',
  'could not read',
];

/** Stderr patterns indicating a ref was not found. */
const REF_NOT_FOUND_PATTERNS: readonly string[] = [
  'not found',
  'does not exist',
  'unknown revision',
  'bad revision',
];

/** Stderr patterns indicating a ref I/O failure. */
const REF_IO_PATTERNS: readonly string[] = [
  'cannot lock ref',
  'unable to create',
  'permission denied',
  'failed to lock',
];

// ---------------------------------------------------------------------------
// Error inspection helpers
// ---------------------------------------------------------------------------

/** Did the process end without an exit code of its own: at a deadline, by a signal, or because it never started? */
function endedWithoutExitCode(err: GitError): boolean {
  return err.details?.timedOut === true || err.details?.code === null;
}

/** Extracts the exit code that Git itself gave. A process that ended without one answered nothing. */
export function getExitCode(err: GitError): number | undefined {
  if (endedWithoutExitCode(err)) {
    return undefined;
  }
  const raw = err.details?.code ?? err.exitCode ?? err.code;
  return typeof raw === 'number' ? raw : undefined;
}

/** Builds a lowercase search string from an error's message and stderr. */
function errorSearchText(err: GitError): string {
  const msg = err.message ?? '';
  const stderr = err.details?.stderr ?? '';
  return `${msg} ${stderr}`.toLowerCase();
}

/**
 * Returns stderr+stdout diagnostic text, ignoring wrapper messages
 * like "Git command failed with code 1" that carry no object-lookup semantics.
 */
export function gitDiagnosticText(err: GitError): string {
  const stderr = err.details?.stderr !== null && err.details?.stderr !== undefined ? String(err.details.stderr) : '';
  const stdout = err.details?.stdout !== null && err.details?.stdout !== undefined ? String(err.details.stdout) : '';
  return `${stderr} ${stdout}`.trim().toLowerCase();
}

/**
 * Is the error transient and safe to retry? A command that ended without an exit code can have done its
 * work, so it is not run again, whatever it printed (#1041).
 */
function isTransientError(error: Error): boolean {
  const gitErr = error as GitError;
  if (endedWithoutExitCode(gitErr)) {
    return false;
  }
  const message = (gitErr.message ?? '').toLowerCase();
  const stderr = (gitErr.details?.stderr ?? '').toLowerCase();
  const searchText = `${message} ${stderr}`;
  return TRANSIENT_ERROR_PATTERNS.some(pattern => searchText.includes(pattern));
}

/** Does the error indicate a dangling or missing Git object at exit code 128? */
export function isDanglingObjectError(err: GitError): boolean {
  if (getExitCode(err) !== 128) {
    return false;
  }
  const stderr = (err.details?.stderr ?? '').toLowerCase();
  return (
    stderr.includes('bad object') ||
    stderr.includes('not a valid object name') ||
    stderr.includes('does not point to a valid object')
  );
}

/** The code git-cas persistence reports for an absent object, which carries no Git exit code. */
const GIT_CAS_OBJECT_NOT_FOUND = 'GIT_OBJECT_NOT_FOUND';

/** Does the error indicate a missing Git object? */
function isMissingObjectError(err: GitError): boolean {
  const code = getExitCode(err);
  if (code !== 128 && code !== 1) {
    return false;
  }
  const text = errorSearchText(err);
  return MISSING_OBJECT_PATTERNS.some(p => text.includes(p));
}

/** Does the error indicate a ref was not found? */
function isRefNotFoundError(err: GitError): boolean {
  const code = getExitCode(err);
  if (code !== 128 && code !== 1) {
    return false;
  }
  const text = errorSearchText(err);
  return REF_NOT_FOUND_PATTERNS.some(p => text.includes(p));
}

/** Does the error indicate a ref I/O failure? */
function isRefIoError(err: GitError): boolean {
  if (getExitCode(err) !== 128) {
    return false;
  }
  const text = errorSearchText(err);
  return REF_IO_PATTERNS.some(p => text.includes(p));
}

// ---------------------------------------------------------------------------
// Error wrapping
// ---------------------------------------------------------------------------

interface GitErrorHint {
  readonly ref?: string;
  readonly oid?: string;
}

/**
 * Wraps a raw Git error in a typed PersistenceError when the failure
 * matches a known pattern. Returns the original error unchanged otherwise.
 */
export function wrapGitError(err: GitError, hint: GitErrorHint = {}): GitError | PersistenceError {
  if (readGitCasErrorCode(err) === GIT_CAS_OBJECT_NOT_FOUND || isMissingObjectError(err)) {
    return new PersistenceError(
      (hint.oid !== undefined && hint.oid.length > 0) ? `Missing Git object: ${hint.oid}` : err.message,
      PersistenceError.E_MISSING_OBJECT,
      { cause: err, context: { ...hint } },
    );
  }
  if (isRefNotFoundError(err)) {
    return new PersistenceError(
      (hint.ref !== undefined && hint.ref.length > 0) ? `Ref not found: ${hint.ref}` : err.message,
      PersistenceError.E_REF_NOT_FOUND,
      { cause: err, context: { ...hint } },
    );
  }
  if (isRefIoError(err)) {
    return new PersistenceError(
      (hint.ref !== undefined && hint.ref.length > 0) ? `Ref I/O error: ${hint.ref}` : err.message,
      PersistenceError.E_REF_IO,
      { cause: err, context: { ...hint } },
    );
  }
  return err;
}

// ---------------------------------------------------------------------------
// Retry configuration
// ---------------------------------------------------------------------------

/** Default retry options for git operations. Exponential backoff with jitter. */
export const DEFAULT_RETRY_OPTIONS: OperationPolicyExecuteOptions = {
  retries: 3,
  delay: 100,
  maxDelay: 2000,
  backoff: 'exponential',
  jitter: 'decorrelated',
  shouldRetry: isTransientError,
};

/**
 * Narrows a caught unknown to GitError for classification functions.
 * This is the single boundary parser for Git plumbing errors.
 *
 * Non-`Error` throwables are wrapped in a `PersistenceError` with
 * `E_MISSING_OBJECT` — the adapter-boundary representation of an
 * opaque git failure. The return type is `GitError | PersistenceError`
 * so downstream classifiers can read `details` / `exitCode` / `code`
 * defensively on the git-surface branch and `instanceof
 * PersistenceError` on the wrapped branch.
 */
export function toGitError(err: unknown): GitError | PersistenceError {
  if (err instanceof Error) {
    return err;
  }
  return new PersistenceError(
    String(err),
    PersistenceError.E_MISSING_OBJECT,
    {},
  );
}
