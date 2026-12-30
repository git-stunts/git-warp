/**
 * #1655: a tombstone scan of a session trie keeps a bounded number of pages
 * in memory. It releases each clean page when it leaves it, and a settle
 * checkpoints the dirty pages at `maxDirtyPages`. The store samples the live
 * pages at each read and each write, at two trie sizes.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import TrieCursorError from '../../../../../src/domain/errors/TrieCursorError.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import type StateSessionCloseResult from '../../../../../src/domain/orset/session/StateSessionCloseResult.ts';
import TrieCursor from '../../../../../src/domain/orset/trie/TrieCursor.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { InMemoryMaterializationWorkspace } from '../../../../helpers/InMemoryMaterializationStore.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

/** Small leaves, so that a trie of a few hundred entries has many of them. */
const GEOMETRY = new TrieGeometry({ fanout: 16, nibbleBits: 4, leafCapacity: 2, leafFloor: 1 });
const SMALL = 200;
const LARGE = 2000;
const MAX_DIRTY_PAGES = 8;
/** More than the deepest path, root and leaf included, at the large size. */
const PATH_PAGES = 9;

type Roots = Pick<StateSessionCloseResult, 'nodeAliveRootOid' | 'edgeAliveRootOid'>;

class SamplingStore extends InMemoryTrieStore {
  sample: () => void = () => { /* no session is under test yet */ };

  override async readLeaf(oid: string): Promise<Uint8Array> {
    this.sample();
    return await super.readLeaf(oid);
  }

  override async writeLeaf(data: Uint8Array): Promise<string> {
    this.sample();
    return await super.writeLeaf(data);
  }
}

function dotOf(index: number): Dot {
  return new Dot('zed', index + 1);
}

function dots(size: number): Set<string> {
  return new Set(Array.from({ length: size }, (_, index) => encodeDot(dotOf(index))));
}

function names(size: number): string[] {
  return Array.from({ length: size }, (_, index) => `node:${String(index)}`).sort();
}

function workspace(): InMemoryMaterializationWorkspace {
  return new InMemoryMaterializationWorkspace(() => Promise.reject(new Error('these tests do not promote')));
}

async function open(store: InMemoryTrieStore, roots: Roots | null, bounded?: InMemoryMaterializationWorkspace): Promise<StateSession> {
  return await StateSession.open({
    nodeAliveRootOid: roots?.nodeAliveRootOid ?? null,
    edgeAliveRootOid: roots?.edgeAliveRootOid ?? null,
    store, codec: cborCodec, geometry: GEOMETRY,
    ...(bounded === undefined ? {} : { workspace: bounded, maxDirtyPages: MAX_DIRTY_PAGES }),
  });
}

async function liveNodes(size: number): Promise<{ store: SamplingStore; roots: Roots }> {
  const store = new SamplingStore();
  const session = await open(store, null);
  for (let index = 0; index < size; index += 1) {
    await session.addNode(`node:${String(index)}`, dotOf(index));
  }
  return { store, roots: await session.close() };
}

function samplePeak(store: SamplingStore, session: StateSession): { pages: number } {
  const peak = { pages: 0 };
  store.sample = () => { peak.pages = Math.max(peak.pages, session.residentPageCount()); };
  return peak;
}

async function leavesRead(store: SamplingStore, work: () => Promise<void>): Promise<number> {
  const before = store.readCounts().leaf;
  await work();
  return store.readCounts().leaf - before;
}

describe.each([SMALL, LARGE])('live pages of a tombstone scan over %i nodes (#1655)', (size) => {
  it('a settle that changes one leaf keeps only the pages of one path', async () => {
    const { store, roots } = await liveNodes(size);
    const session = await open(store, roots, workspace());
    await session.removeNode('named', new Set([encodeDot(dotOf(0))]));
    const peak = samplePeak(store, session);

    const read = await leavesRead(store, async () => { expect((await session.settle()).nodes).toEqual(['node:0']); });

    expect(read).toBeGreaterThan(size / 4);
    // The dirty pages here are those of the named and of the changed leaf.
    expect(peak.pages).toBeLessThanOrEqual(3 * PATH_PAGES);
  });

  it('a settle that changes every leaf checkpoints its dirty pages, and stores what an unbounded one stores', async () => {
    const { store, roots } = await liveNodes(size);
    const unbounded = await open(store, roots);
    await unbounded.removeNode('named', dots(size));
    await unbounded.settle();
    // A changed page stays in memory until a flush, so the count of live pages holds it.
    expect(unbounded.residentPageCount()).toBeGreaterThanOrEqual(unbounded.dirtyPageCount());
    expect(unbounded.dirtyPageCount()).toBeGreaterThan(size / 4);
    const expected = await unbounded.close();

    const bounded = workspace();
    const session = await open(store, roots, bounded);
    await session.removeNode('named', dots(size));
    const peak = samplePeak(store, session);
    const { nodes } = await session.settle();
    const checkpoints = bounded.checkpoints.length;
    const dirty = session.dirtyPageCount();
    const actual = await session.close();

    expect([...nodes].sort()).toEqual(names(size));
    expect(checkpoints).toBeGreaterThan(size / 100);
    expect(dirty).toBeLessThan(MAX_DIRTY_PAGES);
    expect(peak.pages).toBeLessThanOrEqual(MAX_DIRTY_PAGES + 2 * PATH_PAGES);
    expect(actual).toEqual(expected);
  });

  it('a scan that learns the tombstones of a retained trie keeps only the pages of one path', async () => {
    const { store, roots } = await liveNodes(size);
    const session = await open(store, roots, workspace());
    const peak = samplePeak(store, session);

    const read = await leavesRead(store, async () => { await session.addNode('late', new Dot('abe', 1)); });

    expect({ scans: session.leafScanCount(), late: await session.nodeContains('late') }).toEqual({ scans: 1, late: true });
    expect(read).toBeGreaterThan(size / 4);
    expect(peak.pages).toBeLessThanOrEqual(PATH_PAGES);
  });

  it('an ordinary remove reads one leaf, and a second one of the same element reads none', async () => {
    const { store, roots } = await liveNodes(size);
    const session = await open(store, roots, workspace());
    session.adoptTombstones({ nodeDots: [], edgeDots: [] });
    const remove = async (): Promise<void> => { await session.removeNode('node:0', new Set([encodeDot(dotOf(0))])); };

    expect([await leavesRead(store, remove), await leavesRead(store, remove), session.leafScanCount()])
      .toEqual([await pathReads(store, roots), 0, 0]);
  });
});

/** The leaf probes that one point read of the element costs: one for each page below the root. */
async function pathReads(store: SamplingStore, roots: Roots): Promise<number> {
  const reader = await open(store, roots);
  return await leavesRead(store, async () => { await reader.nodeContains('node:0'); });
}

describe('a settle that does not run to its end (#1655)', () => {
  it('returns every ended element when it runs again after a failed checkpoint', async () => {
    const { store, roots } = await liveNodes(SMALL);
    const failing = new FailingCheckpointWorkspace();
    const session = await open(store, roots, failing);
    await session.removeNode('named', dots(SMALL));
    failing.failAt = failing.checkpoints.length + 3;

    await expect(session.settle()).rejects.toThrow('checkpoint unavailable');
    const { nodes } = await session.settle();

    expect([...nodes].sort()).toEqual(names(SMALL));
  });

  it('a prepared close inside a staging scope settles without a checkpoint', async () => {
    const { store, roots } = await liveNodes(SMALL);
    const bounded = workspace();
    const session = await open(store, roots, bounded);
    await session.removeNode('named', dots(SMALL));
    const before = bounded.checkpoints.length;

    const prepared = await bounded.admitDependentArtifacts(
      async (staging) => await session.prepareClose(staging),
      { maxOperations: 10_000 },
    );

    expect(bounded.checkpoints.length).toBe(before);
    expect(await (await open(store, prepared.roots)).nodeContains('node:0')).toBe(false);
  });

  it('walks no leaf of an empty trie', async () => {
    const cursor = new TrieCursor({ rootOid: null, store: new InMemoryTrieStore(), geometry: GEOMETRY, codec: cborCodec });
    const walked: object[] = [];

    for await (const state of cursor.drainElementStates()) { walked.push(state); }
    for await (const emptied of cursor.tombstoneLeaves(dots(SMALL))) { walked.push(emptied); }

    expect(walked).toEqual([]);
  });

  it('refuses a walk whose trie is replaced by another between two steps', async () => {
    const { store, roots } = await liveNodes(SMALL);
    const single = await open(store, null);
    await single.addNode('node:0', dotOf(0));
    const other = await single.close();
    const cursor = new TrieCursor({ rootOid: roots.nodeAliveRootOid, store, geometry: GEOMETRY, codec: cborCodec });

    await expect((async () => {
      for await (const emptied of cursor.tombstoneLeaves(dots(SMALL))) {
        expect(emptied.length).toBeGreaterThan(0);
        cursor.rebase(other.nodeAliveRootOid);
      }
    })()).rejects.toMatchObject({ name: TrieCursorError.name, code: 'E_TRIE_CURSOR_STRUCTURE' });
  });
});

class FailingCheckpointWorkspace extends InMemoryMaterializationWorkspace {
  failAt = Number.POSITIVE_INFINITY;

  constructor() {
    super(() => Promise.reject(new Error('these tests do not promote')));
  }

  override checkpoint(...args: Parameters<InMemoryMaterializationWorkspace['checkpoint']>): ReturnType<InMemoryMaterializationWorkspace['checkpoint']> {
    if (this.checkpoints.length === this.failAt) {
      this.failAt = Number.POSITIVE_INFINITY;
      return Promise.reject(new Error('checkpoint unavailable'));
    }
    return super.checkpoint(...args);
  }
}
