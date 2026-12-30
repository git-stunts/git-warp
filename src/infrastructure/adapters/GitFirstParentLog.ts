import type { CommitLogChunk } from '../../ports/CommitPort.ts';

const NUL = 0;
const NEWLINE = 10;

/** One first-parent log of commit records, which may have to pass the cut of a shallow clone. */
export type FirstParentLogRead = Readonly<{
  readonly ref: string;
  readonly limit: number;
  readonly stopAt: string | undefined;
  /** Opens `git log -z --first-parent` in the record format of `GitLogParser`. */
  readonly open: (ref: string, limit: number) => Promise<AsyncIterable<CommitLogChunk>>;
  /** False only when the repository is known to have no cut now. */
  readonly mayBeCut: () => Promise<boolean>;
  /** The parents that a commit object names. */
  readonly storedParents: (commit: string) => Promise<readonly string[]>;
  /** Rejects when the repository does not have a commit that a cut commit names as its parent. */
  readonly requireParent: (commit: string) => Promise<void>;
}>;

/**
 * Streams the records of a first-parent log, each with the parents that its commit names.
 *
 * Git ends the log at the cut of a shallow clone, and prints no parent there. So where a
 * cut can exist, the one record without a parent is checked against its commit object. If
 * that names a parent, the log goes on from the parent when the repository has it, and
 * rejects when it does not. A reader that stops before the cut never meets the rejection.
 *
 * The question whether a cut can exist is put before Git opens the log and again at that
 * record, so a fetch that makes or removes the cut during the read cannot hide it.
 */
export default async function* readFirstParentLog(read: FirstParentLogRead): AsyncGenerator<Uint8Array> {
  let from: string | null = read.ref;
  let left = read.limit;
  while (from !== null && left > 0) {
    const cutBefore = await read.mayBeCut();
    const log: AsyncIterable<CommitLogChunk> = await openFrom(read, from, left);
    from = null;
    for await (const printed of nulRecords(log)) {
      left -= 1;
      const { record, resumeAt } = await completed(read, printed, cutBefore);
      from = resumeAt;
      yield record;
    }
  }
}

async function openFrom(read: FirstParentLogRead, from: string, limit: number): Promise<AsyncIterable<CommitLogChunk>> {
  if (from !== read.ref) {
    await read.requireParent(from);
  }
  return await read.open(from, limit);
}

/** A record with the parents of its commit, and where the log goes on if Git ended it at a cut. */
async function completed(
  read: FirstParentLogRead,
  printed: Buffer,
  cutBefore: boolean,
): Promise<{ readonly record: Buffer; readonly resumeAt: string | null }> {
  const isEnd = printsNoParent(printed) && (cutBefore || await read.mayBeCut());
  const parents = isEnd ? await read.storedParents(commitOf(printed)) : [];
  const parent = parents[0];
  return parent === undefined
    ? { record: printed, resumeAt: null }
    : { record: withParents(printed, parents), resumeAt: resumeFrom(read, parent) };
}

function resumeFrom(read: FirstParentLogRead, parent: string): string | null {
  return parent === read.stopAt ? null : parent;
}

/** Splits the log into records. Each one keeps the NUL at its end. */
async function* nulRecords(chunks: AsyncIterable<CommitLogChunk>): AsyncGenerator<Buffer> {
  let pending = Buffer.alloc(0);
  for await (const chunk of chunks) {
    pending = Buffer.concat([pending, Buffer.from(chunk)]);
    for (let end = pending.indexOf(NUL); end !== -1; end = pending.indexOf(NUL)) {
      yield pending.subarray(0, end + 1);
      pending = pending.subarray(end + 1);
    }
  }
  if (pending.length > 0) {
    yield pending;
  }
}

/** Where the fourth line of a record, its parents, starts; -1 for a record without one. */
function parentLineOf(record: Buffer): number {
  let at = 0;
  for (let line = 0; line < 3; line += 1) {
    const end = record.indexOf(NEWLINE, at);
    if (end === -1) {
      return -1;
    }
    at = end + 1;
  }
  return at;
}

function printsNoParent(record: Buffer): boolean {
  return record[parentLineOf(record)] === NEWLINE;
}

function commitOf(record: Buffer): string {
  return record.toString('utf8', 0, record.indexOf(NEWLINE));
}

function withParents(record: Buffer, parents: readonly string[]): Buffer {
  const at = parentLineOf(record);
  return Buffer.concat([record.subarray(0, at), Buffer.from(parents.join(' ')), record.subarray(at)]);
}
