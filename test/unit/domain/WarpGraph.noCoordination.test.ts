import { describe, it, expect, vi } from 'vitest';
import fc from 'fast-check';
import { openMemoryRuntimeHostProduct as openRuntimeHostProduct } from '../../helpers/MemoryRuntimeHost.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { createGitRepo } from '../../helpers/warpGraphTestUtils.ts';

async function assertLinearWriterChain(/** @type {any} */ persistence, /** @type {any} */ graphName, /** @type {any} */ writerId) {
  const writerRef = buildWriterRef(graphName, writerId);
  let current = await persistence.readRef(writerRef);

  while (current) {
    const info = await persistence.getNodeInfo(current);
    expect(info.parents.length).toBeLessThanOrEqual(1);
    current = info.parents[0] || null;
  }
}

describe('No-coordination regression suite', () => {
  it('keeps writer refs linear after sync cycles', { timeout: 20000 }, async () => {
    const repoA = await createGitRepo('nocoord');
    const repoB = await createGitRepo('nocoord');

    try {
      const alice = await openRuntimeHostProduct({
        persistence: repoA.persistence,
        graphName: 'shared',
        writerId: 'alice',
      });
      const bob = await openRuntimeHostProduct({
        persistence: repoB.persistence,
        graphName: 'shared',
        writerId: 'bob',
      });

      await (await alice.createPatch()).addNode('node:alice-1').commit();
      await (await bob.createPatch()).addNode('node:bob-1').commit();

      await alice.syncWith(bob);
      await bob.syncWith(alice);

      const aliceHeadBefore = await repoA.persistence.readRef(
        buildWriterRef('shared', 'alice')
      );
      const bobHeadBefore = await repoB.persistence.readRef(
        buildWriterRef('shared', 'bob')
      );

      await (await alice.createPatch()).addNode('node:alice-2').commit();
      await (await bob.createPatch()).addNode('node:bob-2').commit();

      const aliceHeadAfter = await repoA.persistence.readRef(
        buildWriterRef('shared', 'alice')
      );
      const bobHeadAfter = await repoB.persistence.readRef(
        buildWriterRef('shared', 'bob')
      );

      const aliceInfo = await repoA.persistence.getNodeInfo(aliceHeadAfter!);
      const bobInfo = await repoB.persistence.getNodeInfo(bobHeadAfter!);

      expect(aliceInfo.parents).toEqual(aliceHeadBefore ? [aliceHeadBefore] : []);
      expect(bobInfo.parents).toEqual(bobHeadBefore ? [bobHeadBefore] : []);

      await assertLinearWriterChain(repoA.persistence, 'shared', 'alice');
      await assertLinearWriterChain(repoB.persistence, 'shared', 'bob');
    } finally {
      await repoA.cleanup();
      await repoB.cleanup();
    }
  });

  it('does not enumerate other writer heads during commit', async () => {
    const repo = await createGitRepo('nocoord');
    try {
      const graph = await openRuntimeHostProduct({
        persistence: repo.persistence,
        graphName: 'test',
        writerId: 'writer-1',
      });

      const listRefsSpy = vi.spyOn(repo.persistence, 'listRefs');
      listRefsSpy.mockClear();
      // The frontier is read with one ref-target listing (#1228), so that listing counts as
      // enumeration too.
      const readRefTargetsSpy = vi.spyOn(repo.persistence, 'readRefTargets');
      readRefTargetsSpy.mockClear();

      await (await graph.createPatch()).addNode('node:solo').commit();

      expect(listRefsSpy).not.toHaveBeenCalled();
      expect(readRefTargetsSpy).not.toHaveBeenCalled();
    } finally {
      await repo.cleanup();
    }
  });

  it('survives random sync/commit interleavings without merge commits', { timeout: 30000 }, async () => {
    const opArb = fc.array(
      fc.constantFrom('commitA', 'commitB', 'syncAB', 'syncBA'),
      { minLength: 1, maxLength: 6 }
    );

    await fc.assert(
      fc.asyncProperty(opArb, async (ops) => {
        const repoA = await createGitRepo('nocoord');
        const repoB = await createGitRepo('nocoord');

        try {
          const alice = await openRuntimeHostProduct({
            persistence: repoA.persistence,
            graphName: 'shared',
            writerId: 'alice',
          });
          const bob = await openRuntimeHostProduct({
            persistence: repoB.persistence,
            graphName: 'shared',
            writerId: 'bob',
          });

          let aCounter = 0;
          let bCounter = 0;

          for (const op of ops) {
            if (op === 'commitA') {
              aCounter += 1;
              await (await alice.createPatch()).addNode(`node:alice-${aCounter}`).commit();
            } else if (op === 'commitB') {
              bCounter += 1;
              await (await bob.createPatch()).addNode(`node:bob-${bCounter}`).commit();
            } else if (op === 'syncAB') {
              await alice.syncWith(bob);
            } else if (op === 'syncBA') {
              await bob.syncWith(alice);
            }
          }

          await assertLinearWriterChain(repoA.persistence, 'shared', 'alice');
          await assertLinearWriterChain(repoB.persistence, 'shared', 'bob');
        } finally {
          await repoA.cleanup();
          await repoB.cleanup();
        }
      }),
      { seed: 4242, numRuns: 8 }
    );
  });

  describe('Lamport clock global-max monotonicity', () => {
    it('first-time writer beats existing writer when it materializes first', { timeout: 20000 }, async () => {
      // Regression: when writer B makes its very first commit to a repo where writer A
      // has already committed at tick N, B must commit at tick > N so its operations
      // win the LWW CRDT tiebreaker — not lose to A's tick-1 commit.
      const repo = await createGitRepo('lamport-mono');
      try {
        // Writer A seeds a node
        const graphA = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-zzz', // alphabetically > writer-aaa so A would win ties
          autoMaterialize: true,
        });
        const pA = await graphA.createPatch();
        pA.addNode('node:shared')
          .setProperty('node:shared', 'value', 'from-A');
        await pA.commit();

        // Writer B opens a fresh handle, materializes to observe A, then mutates
        const graphB = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-aaa', // alphabetically < writer-zzz, would LOSE tick ties
          autoMaterialize: true,
        });
        await graphB.syncCoverage();
        await graphB.materialize(); // observes A's tick-1 patch → _maxObservedLamport = 1

        const pB = await graphB.createPatch();
        pB.setProperty('node:shared', 'value', 'from-B'); // must be at tick >= 2 to win
        await pB.commit();

        // B's own state should reflect its own mutation
        const propsB = await graphB.getNodeProps('node:shared');
        expect(propsB?.['value']).toBe('from-B');

        // A fresh reader that sees both writers must also resolve to B's value
        const graphReader = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'reader',
          autoMaterialize: true,
        });
        await graphReader.syncCoverage();
        await graphReader.materialize();
        const propsReader = await graphReader.getNodeProps('node:shared');
        expect(propsReader?.['value']).toBe('from-B');
      } finally {
        await repo.cleanup();
      }
    });

    it('_maxObservedLamport is updated after each commit on the same instance', { timeout: 10000 }, async () => {
      const repo = await createGitRepo('lamport-mono');
      try {
        const graph = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-a',
          autoMaterialize: true,
        });

        expect(graph._maxObservedLamport).toBe(0);

        const p1 = await graph.createPatch();
        p1.addNode('node:x').setProperty('node:x', 'v', '1');
        await p1.commit();

        expect(graph._maxObservedLamport).toBe(1);

        const p2 = await graph.createPatch();
        p2.setProperty('node:x', 'v', '2');
        await p2.commit();

        expect(graph._maxObservedLamport).toBe(2);
      } finally {
        await repo.cleanup();
      }
    });

    it('cross-writer PropSet LWW: later writer override is not silently discarded', { timeout: 20000 }, async () => {
      // Regression for: "Lamport clock doesn't advance past cross-writer ticks
      // during materialize()" — Writer A commits setProperty at tick N, Writer B
      // materializes (observes A), then commits setProperty for the same key.
      // B's tick MUST exceed N so its value wins the LWW tiebreaker.
      // Without the fix, B's lamport stayed within its own sequence and the
      // property silently resolved to A's value.
      const repo = await createGitRepo('lamport-lww');
      try {
        // Writer A: seed a node with many commits to push lamport high
        const graphA = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-a',
          autoMaterialize: true,
        });
        // Build up Writer A's lamport by committing several patches
        for (let i = 0; i < 5; i++) {
          const p = await graphA.createPatch();
          p.addNode(`node:padding-${i}`);
          await p.commit();
        }
        // Writer A sets the property we'll contest
        const pA = await graphA.createPatch();
        pA.addNode('node:1').setProperty('node:1', 'type', 'task');
        await pA.commit();
        // A is now at lamport=6

        // Writer B: observes Writer A's patches via materialize, then overrides
        const graphB = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-b',
          autoMaterialize: true,
        });
        await graphB.syncCoverage();
        await graphB.materialize(); // must absorb A's max lamport (6)

        // B's _maxObservedLamport must be >= A's last tick
        expect(graphB._maxObservedLamport).toBeGreaterThanOrEqual(6);

        const pB = await graphB.createPatch();
        pB.setProperty('node:1', 'type', 'campaign');
        await pB.commit(); // lamport must be >= 7

        // B should see its own mutation
        const propsB = await graphB.getNodeProps('node:1');
        expect(propsB?.['type']).toBe('campaign');

        // A fresh reader materializing both chains must resolve to B's value
        const reader = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'reader',
          autoMaterialize: true,
        });
        await reader.syncCoverage();
        await reader.materialize();
        const propsReader = await reader.getNodeProps('node:1');
        expect(propsReader?.['type']).toBe('campaign');
      } finally {
        await repo.cleanup();
      }
    });

    it('materialize updates _maxObservedLamport from observed patches', { timeout: 10000 }, async () => {
      const repo = await createGitRepo('lamport-mono');
      try {
        // Seed with writer-z at tick 1
        const graphZ = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-z',
          autoMaterialize: true,
        });
        const p = await graphZ.createPatch();
        p.addNode('node:x').setProperty('node:x', 'v', 'z');
        await p.commit();

        // Fresh writer-a: before materialize, max is 0
        const graphA = await openRuntimeHostProduct({
          persistence: repo.persistence,
          graphName: 'test',
          writerId: 'writer-a',
          autoMaterialize: true,
        });
        expect(graphA._maxObservedLamport).toBe(0);

        await graphA.syncCoverage();
        await graphA.materialize();

        // After materialize, should have observed tick 1 from writer-z
        expect(graphA._maxObservedLamport).toBe(1);
      } finally {
        await repo.cleanup();
      }
    });
  });

  describe('graph-first dot uniqueness (#995)', () => {
    const PATCHES = 3;
    const PER_PATCH = 5;
    const ALL = Array.from({ length: PATCHES * PER_PATCH }, (_, i) => `n${i}`);
    const REMOVED = ['n0', 'n1', 'n2'];

    async function openGraph(repo: Awaited<ReturnType<typeof createGitRepo>>) {
      return await openRuntimeHostProduct({ persistence: repo.persistence, graphName: 'dots', writerId: 'w1' });
    }

    function batch(index: number): string[] {
      return ALL.slice(index * PER_PATCH, (index + 1) * PER_PATCH);
    }

    type Graph = Awaited<ReturnType<typeof openGraph>>;
    type Repo = Awaited<ReturnType<typeof createGitRepo>>;

    const writePaths: Array<[string, (graph: Graph, repo: Repo) => Promise<void>]> = [
      ['createPatch without materialize', async (graph) => {
        for (let i = 0; i < PATCHES; i++) {
          const p = await graph.createPatch();
          batch(i).forEach((n) => p.addNode(n));
          await p.commit();
        }
      }],
      ['graph.patch()', async (graph) => {
        for (let i = 0; i < PATCHES; i++) {
          await graph.patch((p) => { batch(i).forEach((n) => p.addNode(n)); });
        }
      }],
      ['patchMany', async (graph) => {
        await graph.patchMany(...Array.from({ length: PATCHES }, (_, i) => (p: { addNode(n: string): unknown }) => {
          batch(i).forEach((n) => p.addNode(n));
        }));
      }],
      ['writer().commitPatch', async (graph) => {
        const writer = await graph.writer('w1');
        for (let i = 0; i < PATCHES; i++) {
          await writer.commitPatch((p) => { batch(i).forEach((n) => p.addNode(n)); });
        }
      }],
      ['a fresh graph instance per patch', async (_graph, repo) => {
        for (let i = 0; i < PATCHES; i++) {
          const fresh = await openGraph(repo);
          const p = await fresh.createPatch();
          batch(i).forEach((n) => p.addNode(n));
          await p.commit();
        }
      }],
    ];

    it.each(writePaths)('removing nodes written through %s keeps unrelated nodes', { timeout: 20000 }, async (_name, write) => {
      const repo = await createGitRepo('dots');
      try {
        const graph = await openGraph(repo);
        await write(graph, repo);
        await graph.materialize();
        const removal = await graph.createPatch();
        REMOVED.forEach((n) => removal.removeNode(n));
        await removal.commit();

        await graph.materialize();
        expect((await graph.getNodes()).sort()).toEqual(ALL.filter((n) => !REMOVED.includes(n)).sort());
      } finally {
        await repo.cleanup();
      }
    });

    it('removing one edge keeps edges written in a later patch', { timeout: 20000 }, async () => {
      const repo = await createGitRepo('dots');
      try {
        const graph = await openGraph(repo);
        const nodes = await graph.createPatch();
        ['a', 'b', 'c'].forEach((n) => nodes.addNode(n));
        await nodes.commit();
        for (const [from, targets] of [['a', ['b', 'c']], ['b', ['c', 'a']]] as const) {
          const p = await graph.createPatch();
          targets.forEach((to) => p.addEdge(from, to, 'link'));
          await p.commit();
        }
        await graph.materialize();
        const removal = await graph.createPatch();
        removal.removeEdge('a', 'c', 'link');
        await removal.commit();

        await graph.materialize();
        expect((await graph.getEdges()).map(({ from, to }) => `${from}->${to}`).sort()).toEqual(['a->b', 'b->a', 'b->c']);
      } finally {
        await repo.cleanup();
      }
    });
  });

});
