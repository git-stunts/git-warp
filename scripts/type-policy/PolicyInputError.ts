/** A gate input that exists but cannot be read, listed, or validated. */
export class PolicyInputError extends Error {
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Failed to load ${path}: ${reason}`);
    this.name = 'PolicyInputError';
    this.path = path;
  }

  static fromCause(path: string, cause: unknown): PolicyInputError {
    return new PolicyInputError(path, cause instanceof Error ? cause.message : String(cause));
  }
}

/** True only for a path that does not exist. Every other failure must be reported. */
export function isAbsentPath(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}
