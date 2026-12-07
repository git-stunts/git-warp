import { GitRefAdapter } from '@git-stunts/git-cas';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import { completeWithCleanup } from './OperationCleanup.ts';
import { validateRef } from './adapterValidation.ts';
import { type GitPlumbing, toGitError } from './gitErrorClassification.ts';

export type BasisReplacement = Readonly<{
  ref: string;
  previous: string | null;
  verified: string;
  archive: string;
}>;

export type VerifiedBasisPublication = Readonly<{
  authority: ReadonlyMap<string, string>;
  replacements: readonly BasisReplacement[];
}>;

/** Publishes verified derived refs beside their archives under one Git transaction. */
export default class GitBasisRefPublication {
  readonly #history: {
    readonly plumbing: Pick<GitPlumbing, 'execute'>;
    readRef(ref: string): Promise<string | null>;
  };

  constructor(history: {
    readonly plumbing: Pick<GitPlumbing, 'execute'>;
    readRef(ref: string): Promise<string | null>;
  }) {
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
    const commands = ['start'];
    for (const [ref, oid] of request.authority) {
      requireStoredRef(ref, oid);
      commands.push(`verify ${ref} ${oid}`);
    }
    for (const replacement of request.replacements) {
      commands.push(...await this.#commandsFor(replacement));
    }
    commands.push('prepare', 'commit', '');
    try {
      await this.#history.plumbing.execute({ args: ['update-ref', '--no-deref', '--stdin'], input: commands.join('\n') });
    } catch (error) {
      throw new PersistenceError('Could not publish the verified basis and its archive', PersistenceError.E_REF_IO, {
        cause: toGitError(error),
        context: { refs: request.replacements.map(({ ref }) => ref) },
      });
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
