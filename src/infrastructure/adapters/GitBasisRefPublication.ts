import { GitRefAdapter } from '@git-stunts/git-cas';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import { completeWithCleanup } from './OperationCleanup.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';
import { validateRef } from './adapterValidation.ts';
import { toGitError } from './gitErrorClassification.ts';

export type BasisReplacement = Readonly<{
  ref: string;
  previous: string | null;
  verified: string;
  archive: string;
}>;

/** Publishes verified derived refs after idempotently archiving prior targets via single-ref CAS. */
export default class GitBasisRefPublication {
  readonly #history: Pick<GitTimelineHistoryAdapter, 'plumbing' | 'readRef' | 'compareAndSwapRef'>;

  constructor(history: Pick<GitTimelineHistoryAdapter, 'plumbing' | 'readRef' | 'compareAndSwapRef'>) {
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

  async publish(replacements: readonly BasisReplacement[]): Promise<void> {
    for (const replacement of replacements) {
      validateReplacement(replacement);
    }
    for (const replacement of replacements) {
      await this.#publishReplacement(replacement);
    }
  }

  async #publishReplacement({ ref, previous, verified, archive }: BasisReplacement): Promise<void> {
    if (previous !== null) {
      await this.#pinArchive(archive, previous);
    }
    try {
      await this.#history.compareAndSwapRef(ref, verified, previous);
    } catch (error) {
      throw new PersistenceError('Could not publish the verified basis and its archive', PersistenceError.E_REF_IO, {
        cause: toGitError(error),
        context: { ref, previous, verified },
      });
    }
  }

  async #pinArchive(archive: string, previous: string): Promise<void> {
    const existing = await this.#history.readRef(archive);
    if (existing === previous) {
      return;
    }
    if (existing !== null) {
      throw new PersistenceError('The basis archive already names another revision', PersistenceError.E_REF_IO, {
        context: { archive, previous, existingArchive: existing },
      });
    }
    try {
      await this.#history.compareAndSwapRef(archive, previous, null);
    } catch (error) {
      // Another caller may have archived the exact same prior revision concurrently.
      if (await this.#history.readRef(archive) === previous) {
        return;
      }
      throw new PersistenceError('Could not pin the prior basis archive', PersistenceError.E_REF_IO, {
        cause: toGitError(error),
        context: { archive, previous },
      });
    }
  }
}

function validateReplacement({ ref, previous, verified, archive }: BasisReplacement): void {
  requireStoredRef(ref, verified);
  if (previous === null) {
    return;
  }
  requireStoredRef(archive, previous);
  if (archive === ref) {
    throw new AdapterValidationError('Basis archive ref must differ from the target ref');
  }
}

function requireStoredRef(ref: string, oid: string): void {
  validateRef(ref);
  if (!ref.startsWith('refs/') || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(oid)) {
    throw new AdapterValidationError('Basis publication requires full Git refs and object IDs');
  }
}
