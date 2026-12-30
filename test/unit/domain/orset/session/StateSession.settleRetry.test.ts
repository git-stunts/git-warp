/**
 * #1664: a session operation that failed on one read or one checkpoint can
 * run again on the same session. It then finishes every removal, reports
 * each one, and never takes a stored trie for an empty one.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import type StateSessionCloseResult from '../../../../../src/domain/orset/session/StateSessionCloseResult.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { InMemoryMaterializationWorkspace } from '../../../../helpers/InMemoryMaterializationStore.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

const GEOMETRY = new TrieGeometry({ fanout: 16, nibbleBits: 4, leafCapacity: 2, leafFloor: 1 });
const SIZE = 40;
const MAX_DIRTY_PAGES = 4;

/** Fails one read: the next branch read, or the next leaf read of one of the given pages. */
class OneFailureStore extends InMemoryTrieStore {
  failNextBranch = false;
  failLeaves: ReadonlySet<string> = new Set();

  override async readBranch(oid: string): ReturnType<InMemoryTrieStore['readBranch']> {
    if (this.failNextBranch) {
      this.failNextBranch = false;
      throw new Error('branch unavailable');
    }
    return await super.readBranch(oid);
  }

  override async readLeaf(oid: string): Promise<Uint8Array> {
    if (this.failLeaves.has(oid)) {
      this.failLeaves = new Set();
      throw new Error('leaf unavailable');
    }
    return await super.readLeaf(oid);
  }
}

/** Runs `afterCheckpoint` once, after the next checkpoint. */
class ObservedWorkspace extends InMemoryMaterializationWorkspace {
  afterCheckpoint: (() => void) | null = null;

  constructor() {
    super(() => Promise.reject(new Error('these tests do not promote')));
  }

  override async checkpoint(...args: Parameters<InMemoryMaterializationWorkspace['checkpoint']>): ReturnType<InMemoryMaterializationWorkspace['checkpoint']> {
    const witness = await super.checkpoint(...args);
    this.afterCheckpoint?.();
    this.afterCheckpoint = null;
    return witness;
  }
}

const nodeDot = (index: number): Dot => new Dot('zed', index + 1);
const edgeDot = (index: number): Dot => new Dot('yan', index + 1);
const indexes = Array.from({ length: SIZE }, (_, index) => index);
const names = (prefix: string): string[] => indexes.map((index) => `${prefix}:${String(index)}`).sort();
const allDots = (dotOf: (index: number) => Dot): Set<string> => new Set(indexes.map((index) => encodeDot(dotOf(index))));

async function open(store: InMemoryTrieStore, roots: StateSessionCloseResult | null, workspace?: InMemoryMaterializationWorkspace): Promise<StateSession> {
  return await StateSession.open({
    nodeAliveRootOid: roots?.nodeAliveRootOid ?? null,
    edgeAliveRootOid: roots?.edgeAliveRootOid ?? null,
    store, codec: cborCodec, geometry: GEOMETRY,
    ...(workspace === undefined ? {} : { workspace, maxDirtyPages: MAX_DIRTY_PAGES }),
  });
}

async function stored(): Promise<{ store: OneFailureStore; roots: StateSessionCloseResult }> {
  const store = new OneFailureStore();
  const session = await open(store, null);
  for (const index of indexes) {
    await session.addNode(`node:${String(index)}`, nodeDot(index));
    await session.addEdge(`edge:${String(index)}`, edgeDot(index));
  }
  return { store, roots: await session.close() };
}

/** The leaf pages below a branch. The store keeps leaves and branches apart, so a page that is no branch is a leaf. */
async function leavesBelow(store: InMemoryTrieStore, oid: string | null): Promise<string[]> {
  if (oid === null) {
    return [];
  }
  const children = await store.readBranch(oid).catch(() => null);
  if (children === null) {
    return [oid];
  }
  return (await Promise.all([...children.values()].map(async (child) => await leavesBelow(store, child)))).flat();
}

async function liveNodes(session: StateSession): Promise<string[]> {
  const live: string[] = [];
  for await (const node of session.scanNodes()) {
    live.push(node);
  }
  return live.sort();
}

describe('a session operation that runs again after a failure (#1664)', () => {
  it('ends every listed dot when the root could not be read after a checkpoint', async () => {
    const { store, roots } = await stored();
    const workspace = new ObservedWorkspace();
    const session = await open(store, roots, workspace);
    await session.removeNode('named', allDots(nodeDot));
    workspace.afterCheckpoint = () => { store.failNextBranch = true; };

    await expect(session.settle()).rejects.toThrow();
    const { nodes } = await session.settle();
    const reopened = await open(store, await session.close());

    expect([...nodes].sort()).toEqual(names('node'));
    expect(await liveNodes(reopened)).toEqual([]);
  });

  it('adds to the stored trie when the first read of its root failed', async () => {
    const { store, roots } = await stored();
    const session = await open(store, roots);
    session.adoptTombstones({ nodeDots: [], edgeDots: [] });
    store.failNextBranch = true;
    await expect(session.addNode('late', new Dot('abe', 1))).rejects.toThrow();

    await session.addNode('late', new Dot('abe', 1));
    const reopened = await open(store, await session.close());

    expect(await liveNodes(reopened)).toEqual(['late', ...names('node')].sort());
  });

  it('reports the nodes that settled before the edges failed, and reports them once', async () => {
    const { store, roots } = await stored();
    const session = await open(store, roots);
    await session.removeNode('named', allDots(nodeDot));
    await session.removeEdge('named', allDots(edgeDot));
    store.failLeaves = new Set(await leavesBelow(store, roots.edgeAliveRootOid));

    await expect(session.settle()).rejects.toThrow();
    const { nodes, edges } = await session.settle();

    expect({ nodes: [...nodes].sort(), edges: [...edges].sort() }).toEqual({ nodes: names('node'), edges: names('edge') });
    expect(await session.settle()).toEqual({ nodes: [], edges: [] });
  });
});
