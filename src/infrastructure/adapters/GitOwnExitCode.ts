import type { CollectableStream, GitPlumbing, GitPlumbingStreamOptions, GitProcessEnd } from './gitErrorClassification.ts';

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
  return plumbing;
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
