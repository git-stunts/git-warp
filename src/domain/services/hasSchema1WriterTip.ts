import type { CommitMessageKind } from '../../ports/CommitMessageCodecPort.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import type RefPort from '../../ports/RefPort.ts';
import readWriterTips from './readWriterTips.ts';
import { isRetiredPatchSchema } from './requireReplayablePatch.ts';

/** The part of a commit the scan reads. */
type TipCommit = Readonly<{ message: string }>;

/** Where the scan reads writer tips and their commits. */
type TipSource = Pick<RefPort, 'readRefTargets'> & {
  getNodeInfo(sha: string): Promise<TipCommit>;
  getNodeInfos(shas: readonly string[]): Promise<ReadonlyMap<string, TipCommit>>;
};

/** What the scan asks of the commit message codec. */
type TipMessageCodec = Readonly<{
  detectKind(message: string): CommitMessageKind | null;
  decodePatch(message: string): Readonly<{ schema: number }>;
}>;

export type Schema1TipScan = Readonly<{
  persistence: TipSource;
  graphName: string;
  commitMessageCodec: TipMessageCodec;
  logger: LoggerPort | null;
}>;

/**
 * Answers whether a writer of the graph has a schema 1 patch at its tip (#1228).
 *
 * One listing reads every writer tip and one batched read reads every tip commit, so the
 * number of reads does not grow with the number of writers. A graph with no writer tip needs
 * no commit read. The scan then takes the tips in sorted writer id order and stops at the
 * first schema 1 patch, as the per-writer loop did.
 *
 * The batched read answers every tip or none. When it answers none, the scan reads tip by tip
 * in the same order. An unreadable tip then raises the error it always raised, unless an
 * earlier writer has already answered.
 */
export default async function hasSchema1WriterTip(scan: Schema1TipScan): Promise<boolean> {
  const tips = [...(await readWriterTips(scan.persistence, scan.graphName)).values()];
  if (tips.length === 0) {
    return false;
  }
  const commits = await batchedTipCommits(scan, tips);
  for (const tip of tips) {
    const { message } = await tipCommit(scan.persistence, commits, tip);
    if (isSchema1Patch(scan.commitMessageCodec, message)) {
      return true;
    }
  }
  return false;
}

/** The tip's commit from the batched read, or from a read of that tip by itself when the batch does not hold it. */
async function tipCommit(
  persistence: TipSource,
  commits: ReadonlyMap<string, TipCommit> | null,
  tip: string,
): Promise<TipCommit> {
  return commits?.get(tip) ?? (await persistence.getNodeInfo(tip));
}

function isSchema1Patch(codec: TipMessageCodec, message: string): boolean {
  return codec.detectKind(message) === 'patch' && isRetiredPatchSchema(codec.decodePatch(message).schema);
}

/** Every tip commit from one read, or null when that read fails. */
async function batchedTipCommits(
  { persistence, graphName, logger }: Schema1TipScan,
  tips: readonly string[],
): Promise<ReadonlyMap<string, TipCommit> | null> {
  try {
    return await persistence.getNodeInfos(tips);
  } catch (error) {
    // The tip-by-tip read is correct, but it restores the cost of one read for each writer,
    // so it must be visible in the log.
    logger?.warn('batched tip read unavailable; reading tip by tip', {
      graphName,
      tips: tips.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
