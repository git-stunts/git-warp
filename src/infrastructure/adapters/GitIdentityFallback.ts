import {
  getExitCode,
  toGitError,
  type CollectableStream,
  type GitError,
  type GitPlumbing,
  type GitPlumbingStreamOptions,
} from './gitErrorClassification.ts';

/** Deterministic non-personal Git identity injected only when no identity is configured. */
export const FALLBACK_GIT_NAME = 'git-warp';
export const FALLBACK_GIT_EMAIL = 'warp@git-warp.local';

/** The exit code of `git config --get` for a key that is not set. */
const KEY_NOT_SET = 1;

export type GitConfigReader = (key: string) => Promise<string | null>;
export type GitEnv = Readonly<Record<string, string | undefined>>;

type IdentityFieldSpec = {
  readonly envKey: string;
  readonly roleConfigKey: string;
  readonly userConfigKey: string;
  readonly fallbackValue: string;
};

type IdentityLookupContext = {
  readonly readConfig: GitConfigReader;
  readonly callerEnv: GitEnv | undefined;
  readonly processEnv: GitEnv;
};

const IDENTITY_FIELDS: readonly IdentityFieldSpec[] = Object.freeze([
  { envKey: 'GIT_AUTHOR_NAME', roleConfigKey: 'author.name', userConfigKey: 'user.name', fallbackValue: FALLBACK_GIT_NAME },
  { envKey: 'GIT_COMMITTER_NAME', roleConfigKey: 'committer.name', userConfigKey: 'user.name', fallbackValue: FALLBACK_GIT_NAME },
  { envKey: 'GIT_AUTHOR_EMAIL', roleConfigKey: 'author.email', userConfigKey: 'user.email', fallbackValue: FALLBACK_GIT_EMAIL },
  { envKey: 'GIT_COMMITTER_EMAIL', roleConfigKey: 'committer.email', userConfigKey: 'user.email', fallbackValue: FALLBACK_GIT_EMAIL },
]);

/**
 * Resolves fallback `GIT_AUTHOR_*` and `GIT_COMMITTER_*` environment variables for
 * `commit-tree` without mutating `.git/config` or overriding any configured identity
 * (`author.*`, `committer.*`, `user.*`, or environment variables).
 */
export async function resolveCommitIdentityEnv(
  readConfig: GitConfigReader,
  callerEnv: Readonly<Record<string, string>> | undefined,
  processEnv: GitEnv = process.env,
): Promise<Readonly<Record<string, string>> | undefined> {
  const cachedRead = memoizedConfigReader(readConfig);
  const context: IdentityLookupContext = { readConfig: cachedRead, callerEnv, processEnv };
  const fallback: Record<string, string> = {};
  for (const spec of IDENTITY_FIELDS) {
    if (await needsFallback(spec, context)) {
      fallback[spec.envKey] = spec.fallbackValue;
    }
  }
  return mergeFallbackEnv(callerEnv, fallback);
}

/**
 * Attaches lazy commit-identity fallback injection to a `@git-stunts/plumbing` runtime.
 * Only `commit-tree` invocations without configured identity receive fallback env vars.
 */
export function attachGitIdentityFallback(plumbing: GitPlumbing): GitPlumbing {
  const baseExecute = plumbing.execute.bind(plumbing);
  const baseExecuteStream = plumbing.executeStream.bind(plumbing);
  const readConfig: GitConfigReader = async (key) => await readGitConfigValue(baseExecute, key);
  Object.defineProperty(plumbing, 'executeStream', {
    configurable: true,
    writable: true,
    value: async (options: GitPlumbingStreamOptions): Promise<CollectableStream> => {
      if (options.args[0] !== 'commit-tree') {
        return await baseExecuteStream(options);
      }
      const env = await resolveCommitIdentityEnv(readConfig, options.env);
      return await baseExecuteStream(env === undefined ? options : { ...options, env });
    },
  });
  return plumbing;
}

function memoizedConfigReader(readConfig: GitConfigReader): GitConfigReader {
  const cache = new Map<string, Promise<string | null>>();
  return async (key: string): Promise<string | null> => {
    const cached = cache.get(key);
    if (cached !== undefined) {
      return await cached;
    }
    const pending = readConfig(key);
    cache.set(key, pending);
    return await pending;
  };
}

async function needsFallback(
  spec: IdentityFieldSpec,
  context: IdentityLookupContext,
): Promise<boolean> {
  if (hasIdentityValue(spec.envKey, context.callerEnv, context.processEnv)) {
    return false;
  }
  if (isNonEmpty(await context.readConfig(spec.roleConfigKey))) {
    return false;
  }
  return !isNonEmpty(await context.readConfig(spec.userConfigKey));
}

function mergeFallbackEnv(
  callerEnv: Readonly<Record<string, string>> | undefined,
  fallback: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  return Object.keys(fallback).length === 0 ? callerEnv : { ...callerEnv, ...fallback };
}

function hasIdentityValue(key: string, callerEnv: GitEnv | undefined, processEnv: GitEnv): boolean {
  return isNonEmpty(callerEnv?.[key]) || isNonEmpty(processEnv[key]);
}

function isNonEmpty(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * The value of `key`, or `null` when Git says that it is not set. Every other failure rejects: a commit with
 * the fallback identity cannot be corrected later, so a read that gave no answer must stop it (#1645).
 */
async function readGitConfigValue(
  execute: GitPlumbing['execute'],
  key: string,
): Promise<string | null> {
  try {
    return (await execute({ args: ['config', '--get', key] })).trim();
  } catch (error) {
    const failure = toGitError(error);
    if (getExitCode(failure) === KEY_NOT_SET) {
      return null;
    }
    throw nameIdentityRead(failure, key);
  }
}

/**
 * Says in the message which read failed and what Git printed, such as the file and the line to repair (#1656).
 * It is the same error, so its class, code and details stay.
 */
function nameIdentityRead<T extends GitError>(failure: T, key: string): T {
  const printed = failure.details?.stderr?.trim() ?? '';
  const reason = printed === '' ? failure.message : `${failure.message}: ${printed}`;
  return Object.assign(failure, { message: `Could not read the Git identity (git config --get ${key}). ${reason}` });
}
