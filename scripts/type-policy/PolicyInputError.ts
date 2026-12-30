/** A gate input that cannot be read, listed, or validated. */
export class PolicyInputError extends Error {
  readonly path: string;
  /** True only when `path` does not exist. Every other failure must be reported. */
  readonly absent: boolean;

  constructor(path: string, reason: string, state: { readonly absent: boolean } = { absent: false }) {
    super(`Failed to load ${path}: ${reason}`);
    this.name = 'PolicyInputError';
    this.path = path;
    this.absent = state.absent;
  }
}
