/**
 * #819, Baker Street F-8: the owned-reference gate holds on sync ingress,
 * session replay, checkpoint reconstruction and the cone fold. Each path
 * refuses a patch or state that carries an owned graph reference with the
 * same typed obstruction, applies nothing of it, and keeps the evidence it
 * was given. An injected open policy admits the same history.
 */

import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import StateSession from '../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../src/domain/orset/trie/TrieGeometry.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeOwnedReferenceObstruction from '../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import { reduceSessionBackedState, type MaterializeSessionOpen } from '../../../../src/domain/services/controllers/MaterializeSessionBridge.ts';
import { applyLivenessInSession } from '../../../../src/domain/services/JoinReducerSession.ts';
import type ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import StateHashService from '../../../../src/domain/services/state/StateHashService.ts';
import { createCheckpointEnvelope } from '../../../../src/domain/services/state/checkpointCreate.ts';
import { loadCheckpoint, materializeIncremental } from '../../../../src/domain/services/state/checkpointLoad.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { applySyncResponse, type SyncResponse } from '../../../../src/domain/services/sync/syncRequestResponse.ts';
import type MaterializationWorkspacePort from '../../../../src/ports/MaterializationWorkspacePort.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import cborCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryCheckpointStore from '../../../helpers/InMemoryCheckpointStore.ts';
import InMemoryConeRecordStore from '../../../helpers/InMemoryConeRecordStore.ts';
import InMemoryMaterializationStore from '../../../helpers/InMemoryMaterializationStore.ts';
import MemoryConeFeed from '../../../helpers/MemoryConeFeed.ts';
import { InMemoryTrieStore } from '../../../helpers/trieHelpers.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, summary, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');
const GEOMETRY = TrieGeometry.default16way();
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const LANE = 'events';

function seedEntry(): Written {
  return written(writer('seed', WarpState.empty()).addNode('user:alice').addNode('user:bob'));
}

function ownedAttach(base: WarpState): Written {
  return written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
}

function liveAttach(base: WarpState): Written {
  return written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')));
}

async function inSession(order: readonly Written[], admission?: ReferenceAdmissionPolicy) {
  const store = new InMemoryTrieStore();
  return await reduceSessionBackedState({
    openStateSession: async (roots: MaterializeSessionOpen, options: { readonly workspace: MaterializationWorkspacePort }) =>
      await StateSession.open({ ...roots, store, codec: cborCodec, geometry: GEOMETRY, workspace: options.workspace }),
    materializations: new InMemoryMaterializationStore(),
    coordinate: new MaterializationCoordinate({ frontier: new Map([['seed', 'f'.repeat(40)]]), ceiling: null }),
    patches: order.map((entry) => new PatchEntry(entry)),
    receipts: false,
    wantDiff: false,
    ...(admission === undefined ? {} : { admission }),
  });
}

function syncResponse(entries: readonly Written[]): SyncResponse {
  return {
    type: 'sync-response',
    frontier: Object.fromEntries(entries.map((entry) => [entry.patch.writer, entry.sha])),
    patches: entries.map((entry) => ({ writerId: entry.patch.writer, sha: entry.sha, patch: entry.patch })),
  };
}

describe('sync ingress refuses owned admission while the gate is closed', () => {
  it('refuses the response, applies none of it and leaves state and frontier unchanged', () => {
    const base = apply(WarpState.empty(), seedEntry());
    const response = syncResponse([liveAttach(base), ownedAttach(base)]);
    const frontier = new Map([['seed', 'a'.repeat(40)]]);
    const before = summary(base, [ALICE]);
    expect(() => applySyncResponse(response, base, frontier)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(summary(base, [ALICE])).toEqual(before);
    expect([...frontier]).toEqual([['seed', 'a'.repeat(40)]]);
    // The refused patch is still in the response for a later, opened admission: nothing is dropped.
    expect(response.patches).toHaveLength(2);
  });

  it('admits the same response under an injected open policy, and live-only responses with the gate closed', () => {
    const base = apply(WarpState.empty(), seedEntry());
    const opened = applySyncResponse(syncResponse([ownedAttach(base)]), base, new Map(), OPEN_ADMISSION);
    expect(opened.state.references.facts().facts()).toHaveLength(1);
    expect(opened.applied).toBe(1);
    const liveOnly = applySyncResponse(syncResponse([liveAttach(base)]), base, new Map());
    expect(summary(liveOnly.state, [ALICE])).toContain('slot live team/live');
  });
});

describe('session replay refuses owned admission while the gate is closed', () => {
  it('refuses the materialization instead of reporting it complete', async () => {
    const seed = seedEntry();
    const base = apply(WarpState.empty(), seed);
    await expect(inSession([seed, ownedAttach(base)])).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('refuses a patch with a live and an owned attach, so the live attach is not applied either', async () => {
    const seed = seedEntry();
    const base = apply(WarpState.empty(), seed);
    const mixed = written(writer('dave', base)
      .attachReference(node('user:bob'), SLOT_NAME, live('team/live'))
      .attachReference(ALICE, 'other', owned('team/child')));
    await expect(inSession([seed, mixed])).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('refuses the liveness-only cold read of an owned attach before it adds any dot', async () => {
    const seed = seedEntry();
    const base = apply(WarpState.empty(), seed);
    const entry = ownedAttach(base);
    const session = await StateSession.open({ nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(), codec: cborCodec, geometry: GEOMETRY });
    await expect(applyLivenessInSession(session, entry.patch, { sha: entry.sha }))
      .rejects.toMatchObject({ ...ADMISSION_CLOSED, context: { patchSha: entry.sha, opIndex: 0 } });
    expect(await session.nodeContains('user:alice')).toBe(false);
    await applyLivenessInSession(session, entry.patch, { sha: entry.sha, admission: OPEN_ADMISSION });
    expect(await session.nodeContains('user:alice')).toBe(true);
  });

  it('replays the same history under an injected open policy, and live references with the gate closed', async () => {
    const seed = seedEntry();
    const base = apply(WarpState.empty(), seed);
    const opened = await inSession([seed, ownedAttach(base)], OPEN_ADMISSION);
    expect(opened.state.references.facts().facts()).toHaveLength(1);
    const liveOnly = await inSession([seed, liveAttach(base)]);
    expect(summary(liveOnly.state, [ALICE])).toContain('slot live team/live');
  });
});

describe('checkpoint reconstruction refuses owned facts while the gate is closed', () => {
  async function checkpointOf(state: WarpState): Promise<{ readonly store: InMemoryCheckpointStore; readonly sha: string }> {
    const store = new InMemoryCheckpointStore();
    const stateHashService = new StateHashService({ codec: cborCodec, crypto: new NodeCryptoAdapter() });
    const sha = await createCheckpointEnvelope({
      checkpointStore: store, graphName: LANE, state, frontier: new Map([['seed', 'a'.repeat(40)]]), compact: false, stateHashService,
    });
    return { store, sha };
  }

  it('refuses to load a checkpoint whose state holds an owned fact, and keeps the checkpoint', async () => {
    const seed = seeded(['user:alice']);
    const { store, sha } = await checkpointOf(apply(seed, ownedAttach(seed)));
    await expect(loadCheckpoint(store, sha)).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(materializeIncremental({
      checkpointStore: store, graphName: LANE, checkpointSha: sha, targetFrontier: new Map(), patchLoader: () => Promise.resolve([]),
    })).rejects.toMatchObject(ADMISSION_CLOSED);
    const reopened = await loadCheckpoint(store, sha, LANE, OPEN_ADMISSION);
    expect(reopened.state.references.facts().facts()).toHaveLength(1);
  });

  it('loads a checkpoint whose state holds only live references with the gate closed', async () => {
    const seed = seeded(['user:alice']);
    const { store, sha } = await checkpointOf(apply(seed, liveAttach(seed)));
    expect(summary((await loadCheckpoint(store, sha)).state, [ALICE])).toContain('slot live team/live');
  });
});

describe('the cone fold refuses owned admission while the gate is closed', () => {
  function feedWith(attach: (base: WarpState) => Written): MemoryConeFeed {
    const feed = new MemoryConeFeed(LANE);
    const seed = writer('seed', WarpState.empty()).addNode('user:alice');
    feed.append('seed', [...seed.build().ops]);
    const base = apply(WarpState.empty(), written(seed));
    const { patch } = attach(base);
    feed.append(patch.writer, [...patch.ops]);
    return feed;
  }

  it('returns a typed obstruction and publishes nothing', async () => {
    const store = new InMemoryConeRecordStore();
    const cone = ConeLaneBasis.ofLane({ store, feed: feedWith(ownedAttach), lane: LANE });
    const obstruction = await cone.advance();
    expect(obstruction).toBeInstanceOf(ConeOwnedReferenceObstruction);
    expect(obstruction).toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
    expect(await cone.advance()).toBeInstanceOf(ConeOwnedReferenceObstruction);
  });

  it('folds the same lane under an injected open policy, and a live attach with the gate closed', async () => {
    const opened = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed: feedWith(ownedAttach), lane: LANE, admission: OPEN_ADMISSION });
    const openedBasis = await opened.advance();
    expect(openedBasis).toBeInstanceOf(ConeBasis);
    const liveCone = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed: feedWith(liveAttach), lane: LANE });
    expect(await liveCone.advance()).toBeInstanceOf(ConeBasis);
  });
});
