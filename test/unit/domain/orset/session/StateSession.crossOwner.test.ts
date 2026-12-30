/**
 * #1120: a session applies a remove by dot. A remove that names one element
 * and lists a dot that another element holds deletes the element that holds
 * the dot. The session settles such a tombstone inside `close` and
 * `prepareClose`, before it bounds the flush, so the retained roots answer
 * point reads by dot too.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import StateSessionError from '../../../../../src/domain/errors/StateSessionError.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import type StateSessionCloseResult from '../../../../../src/domain/orset/session/StateSessionCloseResult.ts';
import { TRIE_FLUSH_MAX_OPERATIONS_PER_DIRTY_PAGE }
  from '../../../../../src/domain/orset/trie/TrieFlushAdmissionPolicy.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type MaterializationWorkspacePort from '../../../../../src/ports/MaterializationWorkspacePort.ts';
import { InMemoryMaterializationWorkspace } from '../../../../helpers/InMemoryMaterializationStore.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

const GEOMETRY = TrieGeometry.default16way();
const NODE_DOT = new Dot('zed', 1);
const EDGE_DOT = new Dot('zed', 2);
const NODE = encodeDot(NODE_DOT);
const EDGE = encodeDot(EDGE_DOT);
const HOLDER_COUNT = 40;

type Roots = Pick<StateSessionCloseResult, 'nodeAliveRootOid' | 'edgeAliveRootOid'>;

const EMPTY: Roots = { nodeAliveRootOid: null, edgeAliveRootOid: null };

async function open(
  store: InMemoryTrieStore,
  roots: Roots = EMPTY,
  workspace?: MaterializationWorkspacePort,
): Promise<StateSession> {
  return await StateSession.open({
    nodeAliveRootOid: roots.nodeAliveRootOid,
    edgeAliveRootOid: roots.edgeAliveRootOid,
    store, codec: cborCodec, geometry: GEOMETRY,
    ...(workspace === undefined ? {} : { workspace }),
  });
}

async function collect(source: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const item of source) { out.push(item); }
  return out.sort();
}

/** Holders are alive; `named` and `named-edge` are removed with the holders' dots. */
async function crossOwnerRemoves(session: StateSession): Promise<void> {
  await session.addNode('holder', NODE_DOT);
  await session.addEdge('holder-edge', EDGE_DOT);
  await session.removeNode('named', new Set([NODE]));
  await session.removeEdge('named-edge', new Set([EDGE]));
}

async function pointReads(store: InMemoryTrieStore, roots: Roots): Promise<{ node: boolean; edge: boolean }> {
  const reader = await open(store, roots);
  return { node: await reader.nodeContains('holder'), edge: await reader.edgeContains('holder-edge') };
}

function workspace(): InMemoryMaterializationWorkspace {
  return new InMemoryMaterializationWorkspace(() => Promise.reject(new Error('these tests do not promote')));
}

function holderDots(): Set<string> {
  return new Set(Array.from({ length: HOLDER_COUNT }, (_, index) => encodeDot(new Dot('zed', index + 1))));
}

/** Roots that hold many live nodes, in many leaves. */
async function rootsWithHolders(store: InMemoryTrieStore): Promise<Roots> {
  const session = await open(store);
  for (let index = 0; index < HOLDER_COUNT; index += 1) {
    await session.addNode(`holder:${String(index)}`, new Dot('zed', index + 1));
  }
  return await session.close();
}

describe('StateSession cross-owner remove (#1120)', () => {
  it('reads by dot before it closes, without a leaf scan', async () => {
    const session = await open(new InMemoryTrieStore());
    await crossOwnerRemoves(session);

    expect({
      node: await session.nodeContains('holder'),
      edge: await session.edgeContains('holder-edge'),
      nodes: await collect(session.scanNodes()),
      edges: await collect(session.scanEdges()),
      leafScans: session.leafScanCount(),
    }).toEqual({ node: false, edge: false, nodes: [], edges: [], leafScans: 0 });
  });

  it('close settles: the retained roots answer point reads by dot', async () => {
    const store = new InMemoryTrieStore();
    const session = await open(store);
    await crossOwnerRemoves(session);

    const roots = await session.close();

    expect({ points: await pointReads(store, roots), leafScans: session.leafScanCount() })
      .toEqual({ points: { node: false, edge: false }, leafScans: 2 });
  });

  it('prepareClose settles: the prepared roots answer point reads by dot', async () => {
    const store = new InMemoryTrieStore();
    const session = await open(store);
    await crossOwnerRemoves(session);

    const prepared = await session.prepareClose();

    expect({ points: await pointReads(store, prepared.roots), leafScans: session.leafScanCount() })
      .toEqual({ points: { node: false, edge: false }, leafScans: 2 });
  });

  it('settle stores the tombstones and leaves the session open', async () => {
    const store = new InMemoryTrieStore();
    const session = await open(store);
    await crossOwnerRemoves(session);

    await session.settle();
    await session.addNode('later', new Dot('zed', 9));
    const roots = await session.close();

    expect({ points: await pointReads(store, roots), leafScans: session.leafScanCount() })
      .toEqual({ points: { node: false, edge: false }, leafScans: 2 });
  });

  it('close settles before it bounds the flush admission', async () => {
    const store = new InMemoryTrieStore();
    const roots = await rootsWithHolders(store);

    // The twin shows the dirty pages before and after the settle.
    const twin = await open(store, roots);
    await twin.removeNode('named', holderDots());
    const dirtyBeforeSettle = twin.dirtyPageCount();
    await twin.settle();
    const dirtyAfterSettle = twin.dirtyPageCount();

    const recording = workspace();
    const session = await open(store, roots, recording);
    await session.removeNode('named', holderDots());
    await session.close();

    expect(dirtyAfterSettle).toBeGreaterThan(dirtyBeforeSettle);
    expect(recording.dependentArtifactAdmissions)
      .toEqual([dirtyAfterSettle * TRIE_FLUSH_MAX_OPERATIONS_PER_DIRTY_PAGE]);
  });

  it('prepareClose settles before it bounds the flush admission', async () => {
    const store = new InMemoryTrieStore();
    const roots = await rootsWithHolders(store);
    const twin = await open(store, roots);
    await twin.removeNode('named', holderDots());
    await twin.settle();

    const recording = workspace();
    const session = await open(store, roots, recording);
    await session.removeNode('named', holderDots());
    await session.prepareClose();

    expect(recording.dependentArtifactAdmissions)
      .toEqual([twin.dirtyPageCount() * TRIE_FLUSH_MAX_OPERATIONS_PER_DIRTY_PAGE]);
  });

  it('a session given the tombstones of its base state tombstones an add without a leaf scan', async () => {
    const store = new InMemoryTrieStore();
    const first = await open(store);
    await first.removeNode('named', new Set([NODE]));
    await first.removeEdge('named-edge', new Set([EDGE]));
    const roots = await first.close();

    const resumed = await open(store, roots);
    resumed.adoptTombstones({ nodeDots: [NODE], edgeDots: [EDGE] });
    await resumed.addNode('holder', NODE_DOT);
    await resumed.addEdge('holder-edge', EDGE_DOT);

    expect({
      node: await resumed.nodeContains('holder'),
      edge: await resumed.edgeContains('holder-edge'),
      leafScans: resumed.leafScanCount(),
    }).toEqual({ node: false, edge: false, leafScans: 0 });
  });

  it('a session on retained roots without its base state pays one counted leaf scan per trie when it adds', async () => {
    const store = new InMemoryTrieStore();
    const first = await open(store);
    await first.removeNode('named', new Set([NODE]));
    await first.removeEdge('named-edge', new Set([EDGE]));
    const roots = await first.close();

    const resumed = await open(store, roots);
    await resumed.addNode('holder', NODE_DOT);
    const afterNodeAdd = resumed.leafScanCount();
    await resumed.addNode('later', new Dot('zed', 9));
    const afterSecondNodeAdd = resumed.leafScanCount();
    await resumed.addEdge('holder-edge', EDGE_DOT);

    expect({
      node: await resumed.nodeContains('holder'),
      edge: await resumed.edgeContains('holder-edge'),
      afterNodeAdd,
      afterSecondNodeAdd,
      afterEdgeAdd: resumed.leafScanCount(),
    }).toEqual({ node: false, edge: false, afterNodeAdd: 1, afterSecondNodeAdd: 1, afterEdgeAdd: 2 });
  });

  it('refuses settle and adoptTombstones after close', async () => {
    const session = await open(new InMemoryTrieStore());
    await session.close();

    await expect(session.settle()).rejects.toBeInstanceOf(StateSessionError);
    expect(() => { session.adoptTombstones({ nodeDots: [], edgeDots: [] }); }).toThrow(StateSessionError);
  });

  it('a failed settle leaves prepareClose retryable', async () => {
    const store = new FailingReadStore();
    const roots = await rootsWithHolders(store);
    const session = await open(store, roots);
    await session.removeNode('named', holderDots());

    store.failReads = true;
    await expect(session.prepareClose()).rejects.toThrow();
    store.failReads = false;
    const prepared = await session.prepareClose();

    const reader = await open(store, prepared.roots);
    expect(await collect(reader.scanNodes())).toEqual([]);
  });
});

class FailingReadStore extends InMemoryTrieStore {
  failReads = false;

  override async readLeaf(oid: string): Promise<Uint8Array> {
    if (this.failReads) {
      throw new Error('leaf read unavailable');
    }
    return await super.readLeaf(oid);
  }
}
