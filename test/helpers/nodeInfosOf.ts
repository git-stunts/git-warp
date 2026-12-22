import type CommitPort from '../../src/ports/CommitPort.ts';
import type { NodeInfo } from '../../src/ports/CommitPort.ts';

/**
 * The `getNodeInfos` answer of a commit double (#1228): what its own `getNodeInfo` answers for
 * each id. It rejects with the error of the first id that the double cannot answer, so it
 * answers every id or none, as the port requires.
 */
export default async function nodeInfosOf(
  commits: Pick<CommitPort, 'getNodeInfo'>,
  shas: readonly string[],
): Promise<ReadonlyMap<string, NodeInfo>> {
  const infos = new Map<string, NodeInfo>();
  for (const sha of shas) {
    infos.set(sha, await commits.getNodeInfo(sha));
  }
  return infos;
}
