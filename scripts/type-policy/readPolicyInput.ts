import { PolicyInputError } from './PolicyInputError.ts';

/**
 * Runs `read` for the gate input at `path`. A failure is returned, not thrown, so that a
 * caller can skip an absent optional input; every other caller throws it.
 */
export async function readPolicyInput<T>(path: string, read: () => T | Promise<T>): Promise<T | PolicyInputError> {
  try {
    return await read();
  } catch (cause) {
    if (cause instanceof Error) {
      return new PolicyInputError(path, cause.message, { absent: 'code' in cause && cause.code === 'ENOENT' });
    }
    return new PolicyInputError(path, 'the thrown value is not an Error');
  }
}
