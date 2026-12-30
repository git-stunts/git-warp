import PersistenceError from '../../domain/errors/PersistenceError.ts';
import ShallowHistoryError from '../../domain/errors/ShallowHistoryError.ts';
import { REF_PREFIX } from '../../domain/utils/RefLayout.ts';

/** Runs one Git command and answers its output. */
type GitRun = (options: { args: string[] }) => Promise<string>;

type Cut = Readonly<{ readonly commit: string; readonly parent: string }>;

const PARENT_HEADER = 'parent ';
const WRITER_REF = '/writers/';

/**
 * Tells the first commit of a history from the cut of a shallow clone (#1677).
 *
 * `git log` and `git show` print no parent for both. The commit object is the
 * evidence: `git cat-file` prints it as it is stored, and at a cut it names the
 * parent that the clone does not have.
 */
export default class GitShallowHistory {
  readonly #run: GitRun;
  /** Each absent parent that a read met, and the commit that names it. */
  readonly #cuts = new Map<string, string>();

  constructor(run: GitRun) {
    this.#run = run;
  }

  /** The parents that the commit object names. One Git process: ask it only where Git printed no parent. */
  async storedParents(commit: string): Promise<string[]> {
    const parents = headerLines(await this.#run({ args: ['cat-file', '-p', commit] }))
      .filter((line) => line.startsWith(PARENT_HEADER))
      .map((line) => line.slice(PARENT_HEADER.length).trim());
    for (const parent of parents) {
      this.#cuts.set(parent, commit);
    }
    return parents;
  }

  /** The error for a commit that could not be read: the cut, if a cut commit names it as its parent. */
  async explain(commit: string, error: unknown): Promise<unknown> {
    const child = this.#cuts.get(commit);
    return child !== undefined && isMissingObject(error)
      ? await this.refusal({ commit: child, parent: commit })
      : error;
  }

  /** A cut that the history of `tips`, one revision argument, reaches, or null. A full clone costs one Git process. */
  async cutBelow(tips: string): Promise<Cut | null> {
    if ((await this.#run({ args: ['rev-parse', '--is-shallow-repository'] })).trim() !== 'true') {
      return null;
    }
    const ends = await this.#run({ args: ['rev-list', '--max-parents=0', tips] });
    for (const commit of lines(ends)) {
      const [parent] = await this.storedParents(commit);
      if (parent !== undefined) {
        return Object.freeze({ commit, parent });
      }
    }
    return null;
  }

  /** The typed error for a cut. It names a writer ref if one holds the cut, because that is the ref to fetch. */
  async refusal(cut: Cut): Promise<ShallowHistoryError> {
    const refs = lines(await this.#run({
      args: ['for-each-ref', `--contains=${cut.commit}`, '--format=%(refname)', `${REF_PREFIX}/`],
    }));
    return new ShallowHistoryError({ ...cut, ref: refs.find((ref) => ref.includes(WRITER_REF)) ?? refs[0] ?? null });
  }
}

function headerLines(commit: string): string[] {
  const [headers = ''] = commit.split('\n\n', 1);
  return headers.split('\n');
}

function lines(output: string): string[] {
  return output.split('\n').filter((line) => line !== '');
}

function isMissingObject(error: unknown): boolean {
  return error instanceof PersistenceError && error.code === PersistenceError.E_MISSING_OBJECT;
}
