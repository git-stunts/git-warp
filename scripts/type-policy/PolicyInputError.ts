/** A gate input that exists but cannot be read, listed, or validated. */
export class PolicyInputError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Failed to load ${path}: ${reason}`);
    this.name = 'PolicyInputError';
    this.path = path;
  }

  /** The failure to load `path`; `cause` is null when the thrown value was not an Error. */
  static fromCause(path: string, cause: Error | null): PolicyInputError {
    return new PolicyInputError(path, cause === null ? 'the thrown value is not an Error' : cause.message);
  }
}

/** True only for a path that does not exist. Every other failure must be reported. */
export function isAbsentPath(cause: Error): boolean {
  return 'code' in cause && cause.code === 'ENOENT';
}
