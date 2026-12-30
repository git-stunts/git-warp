/**
 * #1663 on Git storage, with patches that the patch builder writes. The
 * default delete policy leaves the edges of a removed node in place, and a
 * writer that did not see an edge cannot remove it. In both histories the
 * materialized graph hides the edge, so a bounded read must not list it. When the
 * node comes back as tail, the same graph shows the edge, so a bounded read must
 * not miss it.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { nodeLifecycleShardPath } from '../../../src/domain/services/index/NodeLifecycleShardReader.ts';
import type { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import { rebuildCheckpoint } from '../../helpers/GitCheckpointRebuildFixture.ts';
import { inGitRepo, JOURNAL_GRAPH, withGitStorageHost } from '../../helpers/GitStorageJournalFixture.ts';

const REFUSAL = {
  code: 'E_OPTIC_NO_BOUNDED_BASIS',
  context: { cause: 'tail-node-remove-needs-raw-liveness-witnesses' },
};
const WALK = { direction: 'out', maxDepth: 3, maxNodes: 10, maxEdges: 10 } as const;

async function write(cwd: string, writer: string, change: (patch: PatchBuilder) => void): Promise<void> {
  await withGitStorageHost(cwd, writer, async (host) => {
    await host.materialize();
    const patch = await host.createPatch();
    change(patch);
    await patch.commit();
  });
}

async function checkpoint(cwd: string): Promise<void> {
  await withGitStorageHost(cwd, 'reader', async (host) => {
    await host.materialize();
    await host.createCheckpoint();
  });
}

/** Makes the checkpoint of alice's patches as the bounded-basis repair does. */
async function rebuild(cwd: string): Promise<void> {
  const tip = execFileSync('git', ['-C', cwd, 'rev-parse', `refs/warp/${JOURNAL_GRAPH}/writers/alice`], { encoding: 'utf8' }).trim();
  await rebuildCheckpoint(cwd, new Map([['alice', tip]]));
}

async function expectRefusedAndHidden(cwd: string): Promise<void> {
  await withGitStorageHost(cwd, 'reader', async (host) => {
    await expect(host.worldline().optic().neighborhood('a').read({ direction: 'out' })).rejects.toMatchObject(REFUSAL);
    await expect(host.worldline().optic().traversal('a').read(WALK)).rejects.toMatchObject(REFUSAL);
    await host.materialize();
    expect(await host.getEdges()).toEqual([]);
  });
}

describe('a bounded neighborhood read after the tail removes an endpoint, on Git storage (#1663)', () => {
  it('refuses when one writer removes the node and leaves its edge', { timeout: 120_000 }, async () => {
    await inGitRepo('endpoint-remove-one-writer', async (cwd) => {
      await write(cwd, 'alice', (patch) => { patch.addNode('a').addNode('b').addNode('c').addEdge('a', 'b', 'rel'); });
      await checkpoint(cwd);
      await write(cwd, 'alice', (patch) => { patch.addNode('d'); });
      await write(cwd, 'bob', (patch) => { patch.removeNode('c'); });
      await withGitStorageHost(cwd, 'reader', async (host) => {
        // The answer depends on the remove and on the lifecycle records of both endpoints. The add of `d` could show an edge that waits for it.
        const page = await host.worldline().optic().neighborhood('a').read({ direction: 'out' });
        expect(page).toMatchObject({ edges: [{ neighborId: 'b' }], readIdentity: { tailWitnesses: [{ writerId: 'alice' }, { writerId: 'bob' }] } });
        expect(page.readIdentity.checkpointIndexShards.map(({ path }) => path))
          .toEqual(expect.arrayContaining([nodeLifecycleShardPath('a'), nodeLifecycleShardPath('b')]));
        const empty = await host.worldline().optic().neighborhood('b').read({ direction: 'out' });
        expect(empty).toMatchObject({ edges: [], readIdentity: { tailWitnesses: [{ writerId: 'alice' }, { writerId: 'bob' }] } });
      });
      await write(cwd, 'alice', (patch) => { patch.removeNode('b'); });
      await expectRefusedAndHidden(cwd);
    });
  });

  it('refuses when a writer that did not see the edge removes the node', { timeout: 120_000 }, async () => {
    const ref = (writer: string): string => `refs/warp/${JOURNAL_GRAPH}/writers/${writer}`;
    const fetch = (to: string, from: string, writer: string): void => {
      execFileSync('git', ['-C', to, 'fetch', from, `${ref(writer)}:${ref(writer)}`], { stdio: 'pipe' });
    };
    await inGitRepo('endpoint-remove-origin', async (origin) => await inGitRepo('endpoint-remove-other', async (other) => {
      await write(origin, 'alice', (patch) => { patch.addNode('a').addNode('b'); });
      await withGitStorageHost(other, 'init', async () => { /* writes the substrate marker */ });
      fetch(other, origin, 'alice');
      await write(origin, 'bob', (patch) => { patch.addEdge('a', 'b', 'rel'); });
      await checkpoint(origin);
      await write(other, 'carol', (patch) => { patch.removeNode('b'); });
      fetch(origin, other, 'carol');
      await expectRefusedAndHidden(origin);
    }));
  });

  it.each(['checkpoint', 'rebuild'] as const)('refuses when the tail adds the removed node again, after a %s', { timeout: 120_000 }, async (producer) => {
    await inGitRepo('hidden-edge-shown', async (cwd) => {
      await write(cwd, 'alice', (patch) => { patch.addNode('a').addNode('b').addNode('c').addEdge('a', 'b', 'rel').addEdge('c', 'a', 'rel'); });
      await write(cwd, 'alice', (patch) => { patch.removeNode('b'); });
      if (producer === 'rebuild') {
        await rebuild(cwd);
      } else {
        await checkpoint(cwd);
      }
      await write(cwd, 'bob', (patch) => { patch.addNode('b'); });
      await withGitStorageHost(cwd, 'reader', async (host) => {
        const cause = 'tail-neighborhood-needs-adjacency-witnesses';
        await expect(host.worldline().optic().neighborhood('a').read({ direction: 'out' }))
          .rejects.toMatchObject({ code: 'E_OPTIC_NO_BOUNDED_BASIS', context: { cause } });
        expect(await host.worldline().optic().neighborhood('a').read({ direction: 'in' })).toMatchObject({ edges: [{ neighborId: 'c' }] });
        await host.materialize();
        expect(await host.getEdges()).toHaveLength(2);
      });
    });
  });

  it.each(['checkpoint', 'rebuild'] as const)('refuses only the hub and its neighbors when a hub over the limit comes back, after a %s (#1682)', { timeout: 120_000 }, async (producer) => {
    await inGitRepo('hidden-edge-hub', async (cwd) => {
      await write(cwd, 'alice', (patch) => {
        patch.addNode('hub').addNode('a').addNode('b').addEdge('a', 'b', 'rel');
        for (let far = 0; far < 5; far += 1) {
          patch.addNode(`far${String(far)}`);
          for (let label = 0; label < 205; label += 1) { patch.addEdge('hub', `far${String(far)}`, `rel${String(label)}`); }
        }
      });
      await write(cwd, 'alice', (patch) => { patch.removeNode('hub'); });
      await (producer === 'rebuild' ? rebuild(cwd) : checkpoint(cwd));
      await write(cwd, 'bob', (patch) => { patch.addNode('far4'); });
      await withGitStorageHost(cwd, 'reader', async (host) => {
        for (const direction of ['in', 'out', 'both'] as const) {
          expect(await host.worldline().optic().neighborhood('far4').read({ direction })).toMatchObject({ edges: [] });
        }
      });
      await write(cwd, 'bob', (patch) => { patch.addNode('hub'); });
      await withGitStorageHost(cwd, 'reader', async (host) => {
        const read = async (node: string) => await host.worldline().optic().neighborhood(node).read({ direction: 'both' });
        expect(await read('a')).toMatchObject({ edges: [{ neighborId: 'b' }] });
        expect(await read('b')).toMatchObject({ edges: [{ neighborId: 'a' }] });
        for (const node of ['hub', 'far0', 'far4']) {
          await expect(read(node)).rejects.toMatchObject({
            code: 'E_OPTIC_NO_BOUNDED_BASIS',
            message: expect.stringMatching(/"hub".*limit of 1024.*git warp repair --lane \S+ --action materialization/u),
          });
        }
      });
      await checkpoint(cwd);
      await withGitStorageHost(cwd, 'reader', async (host) => {
        expect((await host.worldline().optic().neighborhood('far0').read({ direction: 'in', labels: ['rel0'] })).edges).toMatchObject([{ neighborId: 'hub' }]);
      });
    });
  });
});
