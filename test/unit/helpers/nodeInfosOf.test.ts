import { describe, expect, it, vi } from 'vitest';

import type { NodeInfo } from '../../../src/ports/CommitPort.ts';
import HistoryOnlyKernel from '../../helpers/HistoryOnlyKernel.ts';
import InMemoryGraphAdapter from '../../helpers/InMemoryGraphAdapter.ts';
import { createMockPersistence } from '../../helpers/mockPorts.ts';
import nodeInfosOf from '../../helpers/nodeInfosOf.ts';
import { createWarpGraphMockPersistence } from '../../helpers/WarpGraphMockPersistence.ts';
import { createPatchBuilderMockPersistence } from '../domain/services/PatchBuilderTestHarness.ts';

const FIRST = 'a'.repeat(40);
const SECOND = 'b'.repeat(40);

function infoOf(sha: string): NodeInfo {
  return { sha, message: `message of ${sha}`, author: 'A <a@example.com>', date: '2026-01-01T00:00:00Z', parents: [] };
}

/** A commit double scripted the way hand-built test doubles are: one read for each commit. */
function scriptedCommits(known: readonly string[]) {
  return {
    getNodeInfo: vi.fn(async (sha: string): Promise<NodeInfo> => {
      if (!known.includes(sha)) {
        throw new RangeError(`no commit ${sha}`);
      }
      return infoOf(sha);
    }),
  };
}

describe('nodeInfosOf', () => {
  it('answers each id with what getNodeInfo answers for it, in the order asked', async () => {
    const commits = scriptedCommits([FIRST, SECOND]);

    const infos = await nodeInfosOf(commits, [SECOND, FIRST]);

    expect([...infos]).toEqual([[SECOND, infoOf(SECOND)], [FIRST, infoOf(FIRST)]]);
    expect(commits.getNodeInfo.mock.calls).toEqual([[SECOND], [FIRST]]);
  });

  it('answers an empty map for no id, and reads nothing', async () => {
    const commits = scriptedCommits([FIRST]);

    await expect(nodeInfosOf(commits, [])).resolves.toEqual(new Map());
    expect(commits.getNodeInfo).not.toHaveBeenCalled();
  });

  it('rejects with the error of the first id that the double cannot answer, and reads no later id', async () => {
    const commits = scriptedCommits([FIRST]);

    await expect(nodeInfosOf(commits, [FIRST, SECOND, FIRST])).rejects.toThrow(new RangeError(`no commit ${SECOND}`));
    expect(commits.getNodeInfo.mock.calls).toEqual([[FIRST], [SECOND]]);
  });
});

describe('persistence doubles that answer getNodeInfos from their own getNodeInfo', () => {
  it('createMockPersistence', async () => {
    const persistence = createMockPersistence();
    persistence.getNodeInfo.mockImplementation(async (sha) => infoOf(sha));

    expect([...await persistence.getNodeInfos([FIRST, SECOND])]).toEqual([[FIRST, infoOf(FIRST)], [SECOND, infoOf(SECOND)]]);
  });

  it('createWarpGraphMockPersistence', async () => {
    const persistence = createWarpGraphMockPersistence();
    persistence.getNodeInfo.mockImplementation(async (sha: string) => infoOf(sha));

    expect([...await persistence.getNodeInfos([FIRST])]).toEqual([[FIRST, infoOf(FIRST)]]);
  });

  it('createPatchBuilderMockPersistence', async () => {
    const persistence = createPatchBuilderMockPersistence();
    persistence.getNodeInfo.mockImplementation(async (sha) => infoOf(sha));

    expect([...await persistence.getNodeInfos([FIRST])]).toEqual([[FIRST, infoOf(FIRST)]]);
  });

  it('InMemoryGraphAdapter, also through a kernel that exposes only commits and refs', async () => {
    const history = new InMemoryGraphAdapter();
    const sha = await history.commitNode({ message: 'one commit' });
    const kernel = new HistoryOnlyKernel(history);

    const direct = await history.getNodeInfos([sha]);
    const throughKernel = await kernel.getNodeInfos([sha]);

    expect([...direct]).toEqual([[sha, await history.getNodeInfo(sha)]]);
    expect([...throughKernel]).toEqual([...direct]);
    await expect(history.getNodeInfos([sha, FIRST])).rejects.toThrow(`Commit not found: ${FIRST}`);
  });
});
