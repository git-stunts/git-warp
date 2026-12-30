import PersistenceError from '../../domain/errors/PersistenceError.ts';
import ShallowHistoryError from '../../domain/errors/ShallowHistoryError.ts';
import { REF_PREFIX, buildWriterRef } from '../../domain/utils/RefLayout.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from './TrailerCommitMessageCodecAdapter.ts';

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
  readonly #has: (commit: string) => Promise<boolean>;
  /** Each absent parent that a read met, and the commit that names it. */
  readonly #cuts = new Map<string, string>();

  /** `has` tells whether the repository holds a commit. */
  constructor(options: { readonly run: GitRun; readonly has: (commit: string) => Promise<boolean> }) {
    this.#run = options.run;
    this.#has = options.has;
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

  /** The first cut that the history of `tips`, one revision argument, cannot pass, or null. */
  async cutBelow(tips: string): Promise<Cut | null> {
    const walk = this.pastCuts(tips);
    let next = await walk.next();
    while (next.done !== true) {
      next = await walk.next();
    }
    return next.value;
  }

  /**
   * Gives each parent at which the history of `tips` goes on after Git ended it: a later
   * `fetch --depth` can list a commit as cut while the repository still holds its parent, and
   * a first-parent log goes on there too. It ends at a cut whose parent is absent, or with null
   * when the history is whole. A full clone costs one Git process.
   */
  async *pastCuts(tips: string): AsyncGenerator<string, Cut | null, undefined> {
    if ((await this.#run({ args: ['rev-parse', '--is-shallow-repository'] })).trim() !== 'true') {
      return null;
    }
    // The loop also visits what it adds, and visits each parent once.
    const starts = new Set([tips]);
    for (const from of starts) {
      for (const cut of await this.#ends(from)) {
        if (!await this.#has(cut.parent)) {
          return cut;
        }
        starts.add(cut.parent);
        yield cut.parent;
      }
    }
    return null;
  }

  /** Each commit where Git ends the history of `from` although the commit names a parent, one entry for each parent. */
  async #ends(from: string): Promise<Cut[]> {
    const cuts: Cut[] = [];
    for (const commit of lines(await this.#run({ args: ['rev-list', '--max-parents=0', from] }))) {
      cuts.push(...(await this.storedParents(commit)).map((parent) => Object.freeze({ commit, parent })));
    }
    return cuts;
  }

  /** The typed error for a cut, with the ref to fetch. */
  async refusal(cut: Cut): Promise<ShallowHistoryError> {
    // At a cut above this one, Git ends each ref, so no ref can contain the commit. Then the commit alone names it.
    const refs = lines(await this.#run({
      args: ['for-each-ref', `--contains=${cut.commit}`, '--format=%(refname)', `${REF_PREFIX}/`],
    }));
    const written = await this.#writerRefOf(cut.commit);
    return new ShallowHistoryError({ ...cut, ref: refs.find((ref) => ref === written) ?? refs.find((ref) => ref.includes(WRITER_REF)) ?? refs[0] ?? written });
  }

  /**
   * The writer ref that a patch commit was written to. More refs can hold the commit: the remote
   * has no ref for a local fork, but the cut came from the remote, so it has this one.
   */
  async #writerRefOf(commit: string): Promise<string | null> {
    const stored = await this.#run({ args: ['cat-file', '-p', commit] });
    const message = stored.slice(stored.indexOf('\n\n') + 2);
    try {
      const { graph, writer } = DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(message);
      return buildWriterRef(graph, writer);
    } catch {
      // Not a patch, or one that this version cannot decode: the commit names no ref.
      return null;
    }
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
