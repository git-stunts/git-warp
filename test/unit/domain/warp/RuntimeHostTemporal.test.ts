/**
 * #1336: a temporal query of a runtime host is a plain replay. It tests the
 * predicate after each patch, and a checkpoint of the graph never changes the
 * answer. Before, a checkpoint at exactly `since` hid each patch of that
 * Lamport value except the last one.
 */
import { assert, describe, expect, it, vi } from 'vitest';
import DotMint from '../../../../src/domain/crdt/DotMint.ts';
import RuntimeHost from '../../../../src/domain/RuntimeHost.ts';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { PatchBuilder } from '../../../../src/domain/services/PatchBuilder.ts';
import type { NodeSnapshot } from '../../../../src/domain/services/TemporalQuery.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryRuntimeHostProduct } from '../../../helpers/MemoryRuntimeHost.ts';

const GRAPH = 'temporal';
const NODE = 'X';
const active = (snapshot: NodeSnapshot): boolean => snapshot.props['status'] === 'active';
const draft = (snapshot: NodeSnapshot): boolean => snapshot.props['status'] === 'draft';

async function openHost(persistence: InMemoryGraphAdapter): Promise<RuntimeHost> {
  const host = await openMemoryRuntimeHostProduct({ persistence, graphName: GRAPH, writerId: 'a', checkpointPolicy: null });
  assert(host instanceof RuntimeHost);
  return host;
}

/** `a` writes active, draft and active at Lamport 1, 2 and 3; `b` writes active at 2, and did not see the draft. */
async function hostWithHistory(checkpoint: boolean): Promise<RuntimeHost> {
  const persistence = new InMemoryGraphAdapter();
  const host = await openHost(persistence);
  const first = await host.patch((patch) => { patch.addNode(NODE).setProperty(NODE, 'status', 'active'); });
  const observed = reducePatches(await host._loadPatchChainFromSha(first));
  await host.patch((patch) => { patch.setProperty(NODE, 'status', 'draft'); });
  await new PatchBuilder({
    persistence, graphName: GRAPH, writerId: 'b', lamport: 2, versionVector: observed.observedFrontier.clone(),
    dotMint: DotMint.after('b', 0), getCurrentState: () => observed, expectedParentSha: null,
    patchJournal: host._patchJournal, commitMessageCodec: host._commitMessageCodec,
  }).setProperty(NODE, 'status', 'active').commit();
  await host.materialize();
  if (checkpoint) { await host.createCheckpoint(); }
  await host.patch((patch) => { patch.setProperty(NODE, 'status', 'active'); });
  return host;
}

describe('RuntimeHost.temporal', () => {
  it.each([
    { since: 1, always: false, eventually: true },
    { since: 2, always: false, eventually: true },
    { since: 3, always: true, eventually: false },
  ])('gives one answer with and without a checkpoint at Lamport 2, from since $since', async ({ since, always, eventually }) => {
    for (const checkpoint of [false, true]) {
      const host = await hostWithHistory(checkpoint);
      const patches = await Promise.all(['a', 'b'].map(async (writer) => await host._loadWriterPatches(writer)));
      expect(patches.map((chain) => chain.map(({ patch }) => patch.lamport))).toEqual([[1, 2, 3], [2]]);
      expect(await host._loadLatestCheckpoint() !== null).toBe(checkpoint);
      const load = vi.spyOn(host, '_loadLatestCheckpoint');
      expect(await host.temporal.always(NODE, active, { since })).toBe(always);
      expect(await host.temporal.eventually(NODE, draft, { since })).toBe(eventually);
      expect(load).not.toHaveBeenCalled();
    }
  });
});
