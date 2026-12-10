import { GitRefAdapter } from '@git-stunts/git-cas';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import { completeWithCleanup } from './OperationCleanup.ts';
import runPreparedGitRefTransaction from './GitPreparedRefTransaction.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';
import { validateRef } from './adapterValidation.ts';
import { toGitError } from './gitErrorClassification.ts';

export type BasisReplacement = Readonly<{
  ref: string;
  previous: string | null;
  verified: string;
  archive: string;
}>;

export type RefAuthoritySnapshot = Readonly<{
  prefix: string;
  refs: ReadonlyMap<string, string>;
}>;

export type VerifiedBasisPublication = Readonly<{
  authority: ReadonlyMap<string, string>;
  replacements: readonly BasisReplacement[];
  prefixes: readonly RefAuthoritySnapshot[];
}>;

/** Publishes verified derived refs beside their archives under one Git transaction. */
export default class GitBasisRefPublication {
  readonly #history: Pick<GitTimelineHistoryAdapter, 'plumbing' | 'readRef' | 'readRefTargets'>;

  constructor(history: Pick<GitTimelineHistoryAdapter, 'plumbing' | 'readRef' | 'readRefTargets'>) {
    this.#history = history;
  }

  async prepareCommit(options: {
    readonly treeOid: string;
    readonly parentOids: string[];
    readonly message: string;
  }): Promise<string> {
    const commits = new GitRefAdapter({ plumbing: this.#history.plumbing });
    return await completeWithCleanup(
      async () => (await commits.createCommit(options)).trim(),
      async () => await commits.close(),
      'checkpoint commit staging and Git adapter closure both failed',
    );
  }

  async publish(request: VerifiedBasisPublication): Promise<void> {
    const commands: string[] = [];
    for (const [ref, oid] of request.authority) {
      requireStoredRef(ref, oid);
      commands.push(`verify ${ref} ${oid}`);
    }
    for (const replacement of request.replacements) {
      commands.push(...await this.#commandsFor(replacement));
    }
    try {
      await runPreparedGitRefTransaction({
        plumbing: this.#history.plumbing, commands,
        verifyAuthority: async () => await this.#verifyPrefixes(request.prefixes),
      });
    } catch (error) {
      throw new PersistenceError('Could not publish the verified basis and its archive', PersistenceError.E_REF_IO, {
        cause: toGitError(error),
        context: { refs: request.replacements.map(({ ref }) => ref) },
      });
    }
  }

  async #verifyPrefixes(prefixes: readonly RefAuthoritySnapshot[]): Promise<void> {
    // One Git listing provides the namespace snapshot while existing authority refs are locked.
    const refs = await this.#history.readRefTargets('refs/warp/');
    for (const { prefix, refs: captured } of prefixes) {
      const current = [...refs].filter(([ref]) => ref.startsWith(prefix));
      if (current.length !== captured.size || current.some(([ref, sha]) => captured.get(ref) !== sha)) {
        throw new PersistenceError('Authoritative refs changed during the verified rebuild', PersistenceError.E_REF_IO, {
          context: { prefix },
        });
      }
    }
  }

  async #commandsFor({ ref, previous, verified, archive }: BasisReplacement): Promise<readonly string[]> {
    requireStoredRef(ref, verified);
    if (previous === null) {
      return [`create ${ref} ${verified}`];
    }
    requireStoredRef(archive, previous);
    const existingArchive = await this.#history.readRef(archive);
    if (existingArchive !== null && existingArchive !== previous) {
      throw new PersistenceError('The basis archive already names another revision', PersistenceError.E_REF_IO, {
        context: { archive, previous, existingArchive },
      });
    }
    const archiveCommand = existingArchive === null
      ? `create ${archive} ${previous}`
      : `verify ${archive} ${previous}`;
    return [archiveCommand, `update ${ref} ${verified} ${previous}`];
  }
}

function requireStoredRef(ref: string, oid: string): void {
  validateRef(ref);
  if (!ref.startsWith('refs/') || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) {
    throw new AdapterValidationError('Basis publication requires full Git refs and object IDs');
  }
}
