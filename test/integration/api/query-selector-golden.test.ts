import { expect, it } from 'vitest';
import { createTestRepo } from './helpers/setup.ts';
import type { WorldlineSource } from '../../../src/domain/capabilities/QueryCapability.ts';

it('pins node, edge and property readings to the selected two-writer history', async () => {
  const repo = await createTestRepo('query-selector');
  try {
    const alice = await repo.openGraph('work', 'alice');
    const first = await alice.patch(patch => {
      patch.addNode('story').addNode('task').setProperty('story', 'title', 'before')
        .addEdge('story', 'task', 'has').setEdgeProperty('story', 'task', 'has', 'rank', 1);
    });
    const bob = await repo.openGraph('work', 'bob');
    await bob.materialize();
    const second = await bob.patch(patch => {
      patch.addNode('later').setProperty('story', 'title', 'after')
        .setEdgeProperty('story', 'task', 'has', 'rank', 2);
    });
    const strand = await alice.createStrand({ strandId: 'review', owner: 'alice', lamportCeiling: 1 });
    const read = async (source: WorldlineSource) => {
      const observer = await alice.observer('reviewer', { match: '*' }, { source });
      return {
        nodes: (await observer.getNodes()).sort(),
        story: await observer.getNodeProps('story'),
        edges: await observer.getEdges(),
      };
    };
    const earlier = {
      nodes: ['story', 'task'], story: { title: 'before' },
      edges: [{ from: 'story', to: 'task', label: 'has', props: { rank: 1 } }],
    };
    expect(await read({ kind: 'live', ceiling: 1 })).toEqual(earlier);
    expect(await read({ kind: 'coordinate', frontier: { alice: first } })).toEqual(earlier);
    const bothWriters = { alice: first, bob: second };
    expect(await read({ kind: 'coordinate', frontier: bothWriters, ceiling: 1 })).toEqual(earlier);
    expect(await read({ kind: 'coordinate', frontier: bothWriters, ceiling: 0 })).toEqual({
      nodes: [], story: null, edges: [],
    });
    expect(await read({ kind: 'strand', strandId: strand.strandId })).toEqual(earlier);
    expect(await read({ kind: 'live', ceiling: 0 })).toEqual({ nodes: [], story: null, edges: [] });
    expect(await read({ kind: 'live' })).toEqual({
      nodes: ['later', 'story', 'task'], story: { title: 'after' },
      edges: [{ from: 'story', to: 'task', label: 'has', props: { rank: 2 } }],
    });
  } finally {
    await repo.cleanup();
  }
});
