/**
 * #1120: the session bridge gives a session every tombstone of the decoded
 * base state it starts from, not only the tombstones that no entry holds.
 * A session trie keeps the tombstone of a cross-owner remove under the
 * element that the remove named. The add of that dot then arrives under
 * another element, and must arrive tombstoned. The bridge also settles the
 * session before it bounds the flush admission.
 *
 * Oracle: the in-memory reducer (`reducePatches`) over the same patches,
 * which tombstones by dot. Each case also states the answer as a literal.
 */

import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import MaterializationCoordinate from '../../../../../src/domain/materialization/MaterializationCoordinate.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import {
  materializationSessionOpen,
  reduceSessionBackedState,
  type MaterializeSessionOpen,
} from '../../../../../src/domain/services/controllers/MaterializeSessionBridge.ts';
import { encodeEdgeKey, reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import type WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type MaterializationWorkspacePort from '../../../../../src/ports/MaterializationWorkspacePort.ts';
import InMemoryMaterializationStore, {
  InMemoryMaterializationWorkspace,
} from '../../../../helpers/InMemoryMaterializationStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';

const GEOMETRY = TrieGeometry.default16way();
const ZED_2 = encodeDot(new Dot('zed', 2));
const ZED_3 = encodeDot(new Dot('zed', 3));
const ZED_9 = encodeDot(new Dot('zed', 9));
const HELD_EDGE = encodeEdgeKey('n1', 'n2', 'rel');

/** abe names n1 and the edge n1 -> n1, and lists the dots that n2 and the edge n1 -> n2 hold. */
const abeRemovesByForeignDots = new Patch({
  writer: 'abe', lamport: 2, context: { zed: 3 },
  ops: [
    new NodeRemove('n1', [ZED_2]),
    new EdgeRemove({ from: 'n1', to: 'n1', label: 'rel', observedDots: [ZED_3] }),
  ],
});
const zedAdds = new Patch({
  writer: 'zed', lamport: 1, context: {},
  ops: [
    new NodeAdd('n1', new Dot('zed', 1)),
    new NodeAdd('n2', new Dot('zed', 2)),
    new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('zed', 3) }),
  ],
});
/** A remove that the in-memory reducer applies before its add: no entry of that state holds its tombstone. */
const abeRemovesEarly = new Patch({
  writer: 'abe', lamport: 3, context: {},
  ops: [new NodeRemove('n9', [ZED_9])],
});
const zedAddsN9 = new Patch({
  writer: 'zed', lamport: 4, context: {},
  ops: [new NodeAdd('n9', new Dot('zed', 9))],
});
const zedSetsProperty = new Patch({
  writer: 'zed', lamport: 5, context: {},
  ops: [new NodePropSet('n1', 'status', 'ready')],
});

function entries(patches: readonly Patch[]): PatchEntry[] {
  return patches.map((patch, index) => new PatchEntry({ patch, sha: String(index + 1).repeat(40) }));
}

type Membership = { readonly n1: boolean; readonly n2: boolean; readonly edge: boolean };

function membershipOf(state: WarpState): Membership {
  return { n1: state.nodeAlive.contains('n1'), n2: state.nodeAlive.contains('n2'), edge: state.edgeAlive.contains(HELD_EDGE) };
}

const HOLDERS_REMOVED: Membership = { n1: true, n2: false, edge: false };

type Run = {
  readonly store: InMemoryTrieStore;
  readonly base?: WarpState;
  readonly roots?: MaterializeSessionOpen;
  readonly patches: readonly Patch[];
  readonly propertyStore?: MockIndexStorage;
  readonly wantDiff?: boolean;
};

async function reduceInSession(run: Run) {
  const sessions: StateSession[] = [];
  const materializations = new InMemoryMaterializationStore();
  const reduced = await reduceSessionBackedState({
    openStateSession: async (roots: MaterializeSessionOpen, options: { readonly workspace: MaterializationWorkspacePort }) => {
      const session = await StateSession.open({ ...roots, store: run.store, codec: cborCodec, geometry: GEOMETRY, workspace: options.workspace });
      sessions.push(session);
      return session;
    },
    materializations,
    coordinate: new MaterializationCoordinate({ frontier: new Map([['zed', 'f'.repeat(40)]]), ceiling: null }),
    patches: entries(run.patches),
    ...(run.base === undefined ? {} : { baseState: run.base }),
    ...(run.roots === undefined ? {} : { roots: run.roots }),
    ...(run.propertyStore === undefined ? {} : { propertyStore: run.propertyStore }),
    receipts: false,
    wantDiff: run.wantDiff ?? false,
  });
  const roots = materializationSessionOpen(reduced.roots);
  const [session] = sessions;
  if (roots === null || session === undefined) { throw new Error('the session left no reopenable roots'); }
  return { state: reduced.state, roots, session, materializations, diff: reduced.diff };
}

/** What point reads such as `hasNode` see: the retained trie, reopened. */
async function pointReads(store: InMemoryTrieStore, roots: MaterializeSessionOpen): Promise<Membership> {
  const session = await StateSession.open({ ...roots, store, codec: cborCodec, geometry: GEOMETRY });
  return { n1: await session.nodeContains('n1'), n2: await session.nodeContains('n2'), edge: await session.edgeContains(HELD_EDGE) };
}

describe('the session bridge and a cross-owner remove (#1120)', () => {
  it('oracle: the in-memory reducer deletes the elements that hold the dots, in both orders', () => {
    expect({
      removeFirst: membershipOf(reducePatches(entries([abeRemovesByForeignDots, zedAdds]))),
      addFirst: membershipOf(reducePatches(entries([zedAdds, abeRemovesByForeignDots]))),
    }).toEqual({ removeFirst: HOLDERS_REMOVED, addFirst: HOLDERS_REMOVED });
  });

  it('a session resumed on retained roots receives every tombstone of its base state', async () => {
    const store = new InMemoryTrieStore();
    const removed = await reduceInSession({ store, patches: [abeRemovesByForeignDots] });
    // The session state holds each tombstone under the element the remove named, so none is floating.
    expect([...removed.state.nodeAlive.entryDotsIter()]).toContain(ZED_2);

    const resumed = await reduceInSession({ store, base: removed.state, roots: removed.roots, patches: [zedAdds] });

    expect({ state: membershipOf(resumed.state), points: await pointReads(store, resumed.roots) })
      .toEqual({ state: HOLDERS_REMOVED, points: HOLDERS_REMOVED });
    expect(resumed.session.leafScanCount()).toBe(0);
  });

  it('a session seeded from a decoded base state receives every tombstone of that state', async () => {
    const store = new InMemoryTrieStore();
    const removed = await reduceInSession({ store: new InMemoryTrieStore(), patches: [abeRemovesByForeignDots] });

    const seeded = await reduceInSession({ store, base: removed.state, patches: [zedAdds] });

    expect({ state: membershipOf(seeded.state), points: await pointReads(store, seeded.roots) })
      .toEqual({ state: HOLDERS_REMOVED, points: HOLDERS_REMOVED });
    expect(seeded.session.leafScanCount()).toBe(0);
  });

  it('gives the session the tombstones of an in-memory base state that no entry holds', async () => {
    const store = new InMemoryTrieStore();
    const base = reducePatches(entries([abeRemovesByForeignDots, abeRemovesEarly]));
    expect([...base.nodeAlive.entryDotsIter()]).toEqual([]);

    const seeded = await reduceInSession({ store, base, patches: [zedAdds, zedAddsN9] });

    expect({
      state: membershipOf(seeded.state),
      points: await pointReads(store, seeded.roots),
      n9: seeded.state.nodeAlive.contains('n9'),
    }).toEqual({ state: HOLDERS_REMOVED, points: HOLDERS_REMOVED, n9: false });
    expect(seeded.session.leafScanCount()).toBe(0);
  });

  it('a session without a base state adopts no tombstones', async () => {
    const adopt = vi.spyOn(StateSession.prototype, 'adoptTombstones');
    try {
      await reduceInSession({ store: new InMemoryTrieStore(), patches: [zedAdds] });

      expect(adopt).not.toHaveBeenCalled();
    } finally {
      adopt.mockRestore();
    }
  });

  it('settles a remove that arrives after the add: the state and the retained roots agree', async () => {
    const store = new InMemoryTrieStore();

    const reduced = await reduceInSession({ store, base: reducePatches(entries([zedAdds])), patches: [abeRemovesByForeignDots] });

    expect({ state: membershipOf(reduced.state), points: await pointReads(store, reduced.roots) })
      .toEqual({ state: HOLDERS_REMOVED, points: HOLDERS_REMOVED });
  });

  it('the replay diff lists the elements that a remove of another element ended', async () => {
    const reduced = await reduceInSession({
      store: new InMemoryTrieStore(),
      base: reducePatches(entries([zedAdds])),
      patches: [abeRemovesByForeignDots],
      wantDiff: true,
    });

    expect(reduced.diff).toMatchObject({
      nodesAdded: [],
      nodesRemoved: ['n2'],
      edgesAdded: [],
      edgesRemoved: [{ from: 'n1', to: 'n2', label: 'rel' }],
    });
  });

  it('the replay diff gives an element as removed once when two removes of other elements ended it', async () => {
    const addsN2Again = new Patch({
      writer: 'zed', lamport: 4, context: {},
      ops: [new NodeAdd('n2', new Dot('zed', 4)), new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('zed', 5) })],
    });
    const abeRemovesThemAgain = new Patch({
      writer: 'abe', lamport: 5, context: { zed: 5 },
      ops: [
        new NodeRemove('n1', ['zed:4']),
        new EdgeRemove({ from: 'n1', to: 'n1', label: 'rel', observedDots: ['zed:5'] }),
      ],
    });
    const reduced = await reduceInSession({
      store: new InMemoryTrieStore(),
      base: reducePatches(entries([zedAdds])),
      patches: [abeRemovesByForeignDots, addsN2Again, abeRemovesThemAgain],
      wantDiff: true,
    });

    expect(membershipOf(reduced.state)).toEqual(HOLDERS_REMOVED);
    expect(reduced.diff).toMatchObject({
      nodesAdded: [],
      nodesRemoved: ['n2'],
      edgesAdded: [],
      edgesRemoved: [{ from: 'n1', to: 'n2', label: 'rel' }],
    });
  });

  it('settles the session before it reads the dirty page count for the flush admission bound', async () => {
    const settle = vi.spyOn(StateSession.prototype, 'settle');
    const dirtyPageCount = vi.spyOn(StateSession.prototype, 'dirtyPageCount');
    const admit = vi.spyOn(InMemoryMaterializationWorkspace.prototype, 'admitDependentArtifacts');
    try {
      const reduced = await reduceInSession({
        store: new InMemoryTrieStore(),
        patches: [zedAdds, zedSetsProperty, abeRemovesByForeignDots],
        propertyStore: new MockIndexStorage(),
      });

      // One compound admission: the bridge took its bound from the last dirty page count before it.
      expect(reduced.materializations.workspaces[0]?.dependentArtifactAdmissions).toHaveLength(1);
      const admitted = admit.mock.invocationCallOrder[0] ?? 0;
      const boundRead = Math.max(...dirtyPageCount.mock.invocationCallOrder.filter((order) => order < admitted));
      expect(settle.mock.invocationCallOrder[0]).toBeLessThan(boundRead);
      expect(membershipOf(reduced.state)).toEqual(HOLDERS_REMOVED);
    } finally {
      settle.mockRestore();
      dirtyPageCount.mockRestore();
      admit.mockRestore();
    }
  });
});
