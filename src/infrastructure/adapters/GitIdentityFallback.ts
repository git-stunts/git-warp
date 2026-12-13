import type {
  CollectableStream,
  GitPlumbing,
  GitPlumbingStreamOptions,
} from './gitErrorClassification.ts';

/** Deterministic non-personal Git identity injected only when no identity is configured. */
export const FALLBACK_GIT_NAME = 'git-warp';
export const FALLBACK_GIT_EMAIL = 'warp@git-warp.local';

export type GitConfigReader = (key: string) => Promise<string | null>;
export type GitEnv = Readonly<Record<string, string | undefined>>;

type IdentityPairSpec = {
  readonly configKey: string;
  readonly authorKey: string;
  readonly committerKey: string;
  readonly fallbackValue: string;
  readonly readConfig: GitConfigReader;
  readonly callerEnv: GitEnv | undefined;
  readonly processEnv: GitEnv;
};

/**
 * Resolves fallback `GIT_AUTHOR_*` and `GIT_COMMITTER_*` environment variables for
 * `commit-tree` without mutating `.git/config` or overriding any configured identity.
 */
export async function resolveCommitIdentityEnv(
  readConfig: GitConfigReader,
  callerEnv: Readonly<Record<string, string>> | undefined,
  processEnv: GitEnv = process.env,
): Promise<Readonly<Record<string, string>> | undefined> {
  const nameFallback = await resolveIdentityPair({
    configKey: 'user.name',
    authorKey: 'GIT_AUTHOR_NAME',
    committerKey: 'GIT_COMMITTER_NAME',
    fallbackValue: FALLBACK_GIT_NAME,
    readConfig,
    callerEnv,
    processEnv,
  });
  const emailFallback = await resolveIdentityPair({
    configKey: 'user.email',
    authorKey: 'GIT_AUTHOR_EMAIL',
    committerKey: 'GIT_COMMITTER_EMAIL',
    fallbackValue: FALLBACK_GIT_EMAIL,
    readConfig,
    callerEnv,
    processEnv,
  });
  return mergeFallbackEnv(callerEnv, nameFallback, emailFallback);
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

async function resolveIdentityPair(spec: IdentityPairSpec): Promise<Record<string, string>> {
  const needAuthor = !hasIdentityValue(spec.authorKey, spec.callerEnv, spec.processEnv);
  const needCommitter = !hasIdentityValue(spec.committerKey, spec.callerEnv, spec.processEnv);
  if (!needAuthor && !needCommitter) {
    return {};
  }
  if (isNonEmpty(await spec.readConfig(spec.configKey))) {
    return {};
  }
  return buildFallbackEntries(needAuthor, needCommitter, spec);
}

function buildFallbackEntries(
  needAuthor: boolean,
  needCommitter: boolean,
  spec: Pick<IdentityPairSpec, 'authorKey' | 'committerKey' | 'fallbackValue'>,
): Record<string, string> {
  const entries: Record<string, string> = {};
  if (needAuthor) {
    entries[spec.authorKey] = spec.fallbackValue;
  }
  if (needCommitter) {
    entries[spec.committerKey] = spec.fallbackValue;
  }
  return entries;
}

function mergeFallbackEnv(
  callerEnv: Readonly<Record<string, string>> | undefined,
  nameFallback: Readonly<Record<string, string>>,
  emailFallback: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  const hasFallback = Object.keys(nameFallback).length > 0 || Object.keys(emailFallback).length > 0;
  if (!hasFallback) {
    return callerEnv;
  }
  return { ...callerEnv, ...nameFallback, ...emailFallback };
}

function hasIdentityValue(key: string, callerEnv: GitEnv | undefined, processEnv: GitEnv): boolean {
  return isNonEmpty(callerEnv?.[key]) || isNonEmpty(processEnv[key]);
}

function isNonEmpty(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

async function readGitConfigValue(
  execute: GitPlumbing['execute'],
  key: string,
): Promise<string | null> {
  try {
    return (await execute({ args: ['config', '--get', key] })).trim();
  } catch {
    return null;
  }
}
