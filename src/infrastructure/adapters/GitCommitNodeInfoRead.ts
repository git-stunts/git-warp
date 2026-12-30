import PersistenceError from '../../domain/errors/PersistenceError.ts';
import GitLogParser, { COMMIT_LOG_FORMAT } from '../../domain/services/GitLogParser.ts';
import type { NodeInfo } from '../../ports/CommitPort.ts';
import { validateOid } from './adapterValidation.ts';
import decodeGitCommitNodeInfo from './GitCommitNodeInfoDecoder.ts';
import { toGitError, wrapGitError } from './gitErrorClassification.ts';

/** Runs one Git command and answers its output with surrounding whitespace removed. */
type GitRun = (options: { args: string[]; input?: string }) => Promise<string>;

/** One `git show` record: the fields of {@link NodeInfo}, separated by NUL. */
const SHOW_FORMAT = '%H%x00%an <%ae>%x00%aI%x00%P%x00%B';

const RECORD_END = '\x00';

/** The metadata of one commit, from one `git show`. */
export async function readGitCommitNodeInfo(run: GitRun, sha: string): Promise<NodeInfo> {
  validateOid(sha);
  let output: string;
  try {
    output = await run({ args: ['show', '-s', `--format=${SHOW_FORMAT}`, sha] });
  } catch (raw) {
    throw wrapGitError(toGitError(raw), { oid: sha });
  }
  return decodeGitCommitNodeInfo(output, sha);
}

/**
 * The metadata of every commit named, from one `git log` that walks no history (#1228).
 *
 * Each answer equals what {@link readGitCommitNodeInfo} answers for the same commit. So at the
 * cut of a shallow clone it has no parent: `GitTimelineHistoryAdapter.getNodeInfo` is the read
 * for a walk (#1677). That
 * read loses the whitespace at the end of the message, because it is the end of its output;
 * this one removes it from each record.
 *
 * Git refuses the whole read when one id names no object, and it leaves out an id that names
 * an object which is not a commit. The parser leaves out a commit with an empty message.
 * In each case the read rejects: it answers every id or none. No id is no read, because
 * `git log` without a revision reads `HEAD`.
 */
export async function readGitCommitNodeInfos(
  run: GitRun,
  shas: readonly string[],
): Promise<ReadonlyMap<string, NodeInfo>> {
  for (const sha of shas) {
    validateOid(sha);
  }
  if (shas.length === 0) {
    return new Map();
  }
  const infos = decodeLogRecords(await logWithoutWalk(run, shas));
  for (const sha of shas) {
    if (!infos.has(sha)) {
      throw new PersistenceError(
        `Commit ${sha} is missing from the batched read`,
        PersistenceError.E_MISSING_OBJECT,
        { context: { oid: sha } },
      );
    }
  }
  return infos;
}

/** The output of one `git log` that prints the commits named on its standard input and walks no history. */
async function logWithoutWalk(run: GitRun, shas: readonly string[]): Promise<string> {
  try {
    return await run({
      args: ['log', '--no-walk=unsorted', '--stdin', '-z', `--format=${COMMIT_LOG_FORMAT}`],
      input: `${shas.join('\n')}\n`,
    });
  } catch (raw) {
    throw wrapGitError(toGitError(raw));
  }
}

function decodeLogRecords(output: string): Map<string, NodeInfo> {
  const parser = new GitLogParser();
  const infos = new Map<string, NodeInfo>();
  for (const record of output.split(RECORD_END)) {
    const node = parser.parseNode(record);
    if (node !== null) {
      infos.set(node.sha, {
        sha: node.sha,
        author: (node.author ?? '').trim(),
        date: (node.date ?? '').trim(),
        parents: [...node.parents],
        message: node.message.trimEnd(),
      });
    }
  }
  return infos;
}
