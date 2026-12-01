/**
 * GC retention witnesses through the public API (#1031, v16.0.2).
 *
 * v16.0.1 let GC delete three kinds of causal evidence at the applied
 * frontier: tombstoned membership dots, property registers of dead elements,
 * and birth events of dead edges. Each deletion lets a replica that ran GC
 * disagree with one that did not, once later data arrives. These witnesses
 * drive both replicas through public calls only (patch builders, syncWith,
 * join, runGC, createCheckpoint, reopen) and compare what the public read
 * methods report.
 *
 * Every expectation is the unswept answer. A witness fails when GC (or the
 * compaction inside checkpoint creation) changes what a replica reports.
 */

import { describe, it, expect } from 'vitest';
import WarpRuntime from '../../../src/domain/WarpRuntime.js';
import InMemoryGraphAdapter from '../../../src/infrastructure/adapters/InMemoryGraphAdapter.js';

const GRAPH = 'gc-retention';

/**
 * Opens a writer on its own in-memory repository, or on a given one, and
 * materializes it. A materialized writer applies its own commits to its
 * cached state, so removals observe the dots they remove, and the next read
 * sees exactly that cached state (after GC, if GC ran).
 * @param {string} writerId
 * @param {InMemoryGraphAdapter} [persistence]
 * @returns {Promise<WarpRuntime>}
 */
async function openWriter(writerId, persistence = new InMemoryGraphAdapter()) {
  const graph = await WarpRuntime.open({ persistence, graphName: GRAPH, writerId });
  await graph.materialize();
  return graph;
}

/**
 * Opens an empty replica and pulls everything a peer has.
 * @param {string} writerId
 * @param {WarpRuntime} peer
 * @returns {Promise<WarpRuntime>}
 */
async function replicaOf(writerId, peer) {
  const replica = await openWriter(writerId);
  await replica.syncWith(peer);
  return replica;
}

/**
 * The node rows of a non-aggregate query result.
 * @param {import('../../../src/domain/services/QueryBuilder.js').QueryResult | import('../../../src/domain/services/QueryBuilder.js').AggregateResult} result
 * @returns {import('../../../src/domain/services/QueryBuilder.js').QueryResult['nodes']}
 */
function nodesOf(result) {
  if (!('nodes' in result)) {
    throw new TypeError('expected a node query result, got an aggregate');
  }
  return result.nodes;
}

/**
 * Node ids the public query method returns for a match pattern.
 * @param {WarpRuntime} graph
 * @param {string} pattern
 * @returns {Promise<string[]>}
 */
async function queryIds(graph, pattern) {
  const result = await graph.query().match(pattern).select(['id']).run();
  return nodesOf(result).map((node) => String(node.id)).sort();
}

/**
 * Properties the public query method returns for one node id.
 * @param {WarpRuntime} graph
 * @param {string} nodeId
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function queryProps(graph, nodeId) {
  const result = await graph.query().match(nodeId).select(['props']).run();
  const [node] = nodesOf(result);
  return node ? { ...node.props } : null;
}

/**
 * Targets the public query method reaches over one outgoing label.
 * @param {WarpRuntime} graph
 * @param {string} from
 * @param {string} label
 * @returns {Promise<string[]>}
 */
async function queryOutgoing(graph, from, label) {
  const result = await graph.query().match(from).outgoing(label).select(['id']).run();
  return nodesOf(result).map((node) => String(node.id)).sort();
}

/**
 * Visible edge properties as a plain object, or null when the edge is hidden.
 * @param {WarpRuntime} graph
 * @returns {Promise<Record<string, unknown> | null>}
 */
async function visibleEdgeProps(graph) {
  const props = await graph.getEdgeProps('x', 'y', 'rel');
  return props === null ? null : { ...props };
}

/**
 * Commits one patch through the public builder.
 * @param {WarpRuntime} graph
 * @param {(patch: import('../../../src/domain/services/PatchBuilderV2.js').PatchBuilderV2) => unknown} build
 * @returns {Promise<void>}
 */
async function commit(graph, build) {
  const patch = await graph.createPatch();
  build(patch);
  await patch.commit();
}

/**
 * Raises a writer's Lamport clock by committing unrelated patches.
 * @param {WarpRuntime} graph
 * @param {number} count
 * @returns {Promise<void>}
 */
async function advanceLamport(graph, count) {
  for (let i = 0; i < count; i++) {
    await commit(graph, (p) => p.addNode(`pad:${String(i)}`));
  }
}

/**
 * Bob adds the x→y edge early (low Lamport) and then sets a property on it.
 * Bob never sees alice's later incarnation of the edge.
 * @returns {Promise<WarpRuntime>}
 */
async function bobWithEarlyEdgeProperty() {
  const bob = await openWriter('bob');
  await commit(bob, (p) => p.addNode('x').addNode('y').addEdge('x', 'y', 'rel'));
  await commit(bob, (p) => p.setEdgeProperty('x', 'y', 'rel', 'weight', 1));
  return bob;
}

/**
 * Alice adds x, y, and the x→y edge at a higher Lamport than bob's
 * property, then removes the edge.
 * @param {WarpRuntime} alice
 * @returns {Promise<void>}
 */
async function aliceAddsLateEdgeThenRemovesIt(alice) {
  await advanceLamport(alice, 4);
  await commit(alice, (p) => p.addNode('x').addNode('y').addEdge('x', 'y', 'rel'));
  await commit(alice, (p) => p.removeEdge('x', 'y', 'rel'));
}

describe('GC retention through the public query method (#1031)', () => {
  it('keeps a node property written after removal visible after re-add', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    await commit(alice, (p) => p.removeNode('n'));
    await commit(alice, (p) => p.setProperty('n', 'color', 'red'));

    const unswept = await replicaOf('unswept', alice);
    const swept = await replicaOf('swept', alice);
    swept.runGC();

    // Each replica re-adds the node with its own new dot.
    await commit(unswept, (p) => p.addNode('n'));
    await commit(swept, (p) => p.addNode('n'));

    expect(await queryProps(unswept, 'n')).toEqual({ color: 'red' });
    expect(await queryProps(swept, 'n')).toEqual({ color: 'red' });
  });

  it('keeps an edge birth event that hides a delayed older property', async () => {
    const alice = await openWriter('alice');
    await aliceAddsLateEdgeThenRemovesIt(alice);
    const bob = await bobWithEarlyEdgeProperty();

    const unswept = await replicaOf('unswept', alice);
    const swept = await replicaOf('swept', alice);
    swept.runGC();

    await unswept.syncWith(bob);
    await swept.syncWith(bob);

    // Endpoints are live and bob's addition keeps the edge alive on both.
    for (const replica of [unswept, swept]) {
      expect(await queryIds(replica, '*')).toEqual(expect.arrayContaining(['x', 'y']));
      expect(await queryOutgoing(replica, 'x', 'rel')).toEqual(['y']);
    }
    // Bob's property predates alice's later birth, so it stays hidden.
    expect(await visibleEdgeProps(unswept)).toEqual({});
    expect(await visibleEdgeProps(swept)).toEqual({});
  });

  it('keeps a removed node removed after joining a stale addition', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    const stale = await alice.getStateSnapshot();
    await commit(alice, (p) => p.removeNode('n'));

    const unswept = await replicaOf('unswept', alice);
    const swept = await replicaOf('swept', alice);
    swept.runGC();

    unswept.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));
    swept.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));

    expect(await queryIds(unswept, 'n')).toEqual([]);
    expect(await queryIds(swept, 'n')).toEqual([]);
  });

  it('keeps a removed edge removed after joining a stale addition', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('x').addNode('y').addEdge('x', 'y', 'rel'));
    const stale = await alice.getStateSnapshot();
    await commit(alice, (p) => p.removeEdge('x', 'y', 'rel'));

    const unswept = await replicaOf('unswept', alice);
    const swept = await replicaOf('swept', alice);
    swept.runGC();

    unswept.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));
    swept.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));

    for (const replica of [unswept, swept]) {
      expect(await queryIds(replica, '*')).toEqual(['x', 'y']);
      expect(await queryOutgoing(replica, 'x', 'rel')).toEqual([]);
    }
  });

  it('control: keeps a genuinely unobserved concurrent addition', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    await commit(alice, (p) => p.removeNode('n'));
    const bob = await openWriter('bob');
    await commit(bob, (p) => p.addNode('n'));

    const unswept = await replicaOf('unswept', alice);
    const swept = await replicaOf('swept', alice);
    swept.runGC();

    await unswept.syncWith(bob);
    await swept.syncWith(bob);

    expect(await queryIds(unswept, 'n')).toEqual(['n']);
    expect(await queryIds(swept, 'n')).toEqual(['n']);
  });

  it('reports zero reclamation and keeps the published result shape', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n').setProperty('n', 'color', 'red'));
    await commit(alice, (p) => p.removeNode('n'));
    await alice.materialize();

    const result = alice.runGC();

    expect(result).toEqual({
      nodesCompacted: 0,
      edgesCompacted: 0,
      tombstonesRemoved: 0,
      propertiesPruned: 0,
      durationMs: expect.any(Number),
    });
  });
});

describe('GC retention through checkpoint create and load (#1031)', () => {
  /**
   * Checkpoints a writer's current state, then reopens its repository as a
   * fresh instance so the next materialize loads that checkpoint.
   * @param {WarpRuntime} graph
   * @returns {Promise<WarpRuntime>}
   */
  async function checkpointAndReopen(graph) {
    await graph.createCheckpoint();
    const reopened = await openWriter(graph.writerId, /** @type {InMemoryGraphAdapter} */ (graph.persistence));
    await reopened.materialize();
    return reopened;
  }

  it('keeps a node property written after removal visible after re-add', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    await commit(alice, (p) => p.removeNode('n'));
    await commit(alice, (p) => p.setProperty('n', 'color', 'red'));
    await alice.materialize();
    alice.runGC();

    const reopened = await checkpointAndReopen(alice);
    await commit(reopened, (p) => p.addNode('n'));

    expect(await queryProps(reopened, 'n')).toEqual({ color: 'red' });
  });

  it('keeps an edge birth event that hides a delayed older property', async () => {
    const alice = await openWriter('alice');
    await aliceAddsLateEdgeThenRemovesIt(alice);
    await alice.materialize();
    alice.runGC();
    const bob = await bobWithEarlyEdgeProperty();

    const reopened = await checkpointAndReopen(alice);
    await reopened.syncWith(bob);

    expect(await queryOutgoing(reopened, 'x', 'rel')).toEqual(['y']);
    expect(await visibleEdgeProps(reopened)).toEqual({});
  });

  it('keeps a removed node removed after joining a stale addition, without explicit GC', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    const stale = await alice.getStateSnapshot();
    await commit(alice, (p) => p.removeNode('n'));

    // Checkpoint creation alone used to retire the removed dot.
    const reopened = await checkpointAndReopen(alice);
    reopened.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));

    expect(await queryIds(reopened, 'n')).toEqual([]);
  });

  it('keeps a removed edge removed after joining a stale addition, without explicit GC', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('x').addNode('y').addEdge('x', 'y', 'rel'));
    const stale = await alice.getStateSnapshot();
    await commit(alice, (p) => p.removeEdge('x', 'y', 'rel'));

    const reopened = await checkpointAndReopen(alice);
    reopened.join(/** @type {import('../../../src/domain/services/JoinReducer.js').WarpStateV5} */ (stale));

    expect(await queryIds(reopened, '*')).toEqual(['x', 'y']);
    expect(await queryOutgoing(reopened, 'x', 'rel')).toEqual([]);
  });

  it('control: keeps a genuinely unobserved concurrent addition', async () => {
    const alice = await openWriter('alice');
    await commit(alice, (p) => p.addNode('n'));
    await commit(alice, (p) => p.removeNode('n'));
    await alice.materialize();
    alice.runGC();
    const bob = await openWriter('bob');
    await commit(bob, (p) => p.addNode('n'));

    const reopened = await checkpointAndReopen(alice);
    await reopened.syncWith(bob);

    expect(await queryIds(reopened, 'n')).toEqual(['n']);
  });
});
