import { GitPlumbingError } from '@git-stunts/plumbing/errors';
import type { CollectableStream, GitPlumbing, GitPlumbingStatusOptions, GitPlumbingStreamOptions, GitProcessEnd } from './gitErrorClassification.ts';

/**
 * Makes plumbing report `null`, not an exit code, for a Git process that gave none (#1041). When a deadline
 * or another signal ended the process, or the process never started, plumbing fills in the code 1. Several
 * Git commands use 1 for "no", so git-warp and git-cas, which share this plumbing, would read it as an answer.
 */
export function attachOwnExitCodes(plumbing: GitPlumbing): GitPlumbing {
  const baseExecuteStream = plumbing.executeStream.bind(plumbing);
  Object.defineProperty(plumbing, 'executeStream', {
    configurable: true,
    writable: true,
    value: async (options: GitPlumbingStreamOptions): Promise<CollectableStream> =>
      withOwnExitCode(await baseExecuteStream(options)),
  });
  attachStatusRefusal(plumbing);
  return plumbing;
}

/**
 * Makes `executeWithStatus()` reject for a process that gave no exit code (#1650). Plumbing itself returns
 * `code || 0`, so the `null` above would become the status 0, a success.
 */
function attachStatusRefusal(plumbing: GitPlumbing): void {
  const base = plumbing.executeWithStatus;
  if (base === undefined) {
    return;
  }
  Object.defineProperty(plumbing, 'executeWithStatus', {
    configurable: true,
    writable: true,
    value: async (options: GitPlumbingStatusOptions) => {
      const seen: { finished?: Promise<GitProcessEnd> | undefined } = {};
      // Each call has its own receiver, so that it sees the end of its own process.
      const receiver = {
        executeStream: async (streamed: GitPlumbingStreamOptions): Promise<CollectableStream> => {
          const stream = await plumbing.executeStream(streamed);
          seen.finished = stream.finished;
          return stream;
        },
      };
      Reflect.setPrototypeOf(receiver, plumbing);
      const result = await base.call(receiver, options);
      refuseWithoutExitCode(options, await seen.finished);
      return result;
    },
  });
}

/** Throws what `execute()` throws for such a process, so that `getExitCode` and the retry policy read it alike. */
function refuseWithoutExitCode({ args }: GitPlumbingStatusOptions, end: GitProcessEnd | undefined): void {
  if (end?.code === null) {
    throw new GitPlumbingError('Git command failed with code null', 'GitPlumbing.executeWithStatus', {
      args,
      code: null,
      stderr: end.stderr,
    });
  }
}

/** `execute()` reads `finished` too, so its errors carry the same code. */
function withOwnExitCode(stream: CollectableStream): CollectableStream {
  if (stream.finished === undefined) {
    return stream;
  }
  return Object.defineProperty(stream, 'finished', {
    configurable: true,
    writable: true,
    value: stream.finished.then((end) => gaveOwnExitCode(end) ? end : { ...end, code: null }),
  });
}

function gaveOwnExitCode(end: GitProcessEnd): boolean {
  return end.timedOut !== true && (end.signal ?? null) === null && end.error === undefined;
}
