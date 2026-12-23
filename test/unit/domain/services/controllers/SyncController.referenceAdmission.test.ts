/**
 * #819, Baker Street F-15: a sync with no cached state and `materialize:
 * false` accepts a response without reducing it. It must still run the
 * owned-reference admission on every received patch first. While the gate
 * is closed, a response that holds an owned attach is refused whole with
 * `E_GRAPH_REFERENCE_ADMISSION_CLOSED`: `syncWith` rejects, the status
 * events never report `applied` or `complete`, and nothing is stored
 * locally (the refused bytes stay at the peer). Coordinator ruling RQ-2: one
 * owned patch refuses the whole response.
 */

import { describe, expect, it } from 'vitest';
import SyncController from '../../../../../src/domain/services/controllers/SyncController.ts';
import type { SyncHost, SyncStatusEvent } from '../../../../../src/domain/services/controllers/SyncControllerTypes.ts';
import type ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import type SnapshotWarpState from '../../../../../src/domain/services/snapshot/SnapshotWarpState.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import type { SyncRequest, SyncResponse } from '../../../../../src/domain/services/sync/SyncProtocol.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryGraphAdapter from '../../../../helpers/InMemoryGraphAdapter.ts';
import ManualClock from '../../../../helpers/ManualClock.ts';
import RecordingOperationPolicy from '../../../../helpers/RecordingOperationPolicy.ts';
import SequenceRandomPort from '../../../../helpers/SequenceRandomPort.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written, type Written } from '../../graph/reference/referenceAttachHarness.ts';

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

/** A sync host over an empty in-memory repository; it has no cached state unless one is given. */
class ColdSyncHost implements SyncHost {
  _cachedState: WarpState | null = null;
  _lastFrontier: Map<string, string> | null = null;
  _stateDirty = false;
  _patchesSinceGC = 0;
  _graphName = 'sync-reference-admission';
  _persistence = new InMemoryGraphAdapter();
  _codec = defaultCodec;
  _crypto = new NodeCryptoAdapter();
  _random = new SequenceRandomPort();
  _clock = new ManualClock();
  _logger = null;
  _syncReplayProtection = null;
  _patchesSinceCheckpoint = 0;
  _maxObservedLamport = 0;
  materializeCalls = 0;
  _referenceAdmission?: ReferenceAdmissionPolicy;

  constructor(admission?: ReferenceAdmissionPolicy, state: WarpState | null = null) {
    this._cachedState = state;
    if (admission !== undefined) { this._referenceAdmission = admission; }
  }

  materialize(): Promise<SnapshotWarpState> {
    this.materializeCalls += 1;
    return Promise.reject(new Error('a cold sync without materialize never asks the host to materialize'));
  }

  _setMaterializedState(state: WarpState): Promise<object> {
    this._cachedState = state;
    return Promise.resolve({});
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

function peerServing(entries: readonly Written[]): { processSyncRequest(request: SyncRequest): Promise<SyncResponse> } {
  const response: SyncResponse = {
    type: 'sync-response',
    frontier: Object.fromEntries(entries.map((entry) => [entry.patch.writer, entry.sha])),
    patches: entries.map((entry) => ({ writerId: entry.patch.writer, sha: entry.sha, patch: entry.patch })),
  };
  return { processSyncRequest: () => Promise.resolve(response) };
}

function history(): { readonly seed: Written; readonly ownedAttach: Written; readonly liveAttach: Written } {
  const seed = written(writer('seed', WarpState.empty()).addNode('user:alice'));
  const base = apply(WarpState.empty(), seed);
  return {
    seed,
    ownedAttach: written(writer('bob', base).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))),
    liveAttach: written(writer('carol', base).attachReference(node('user:alice'), SLOT_NAME, live('team/live'))),
  };
}

/** A controller whose injected policy runs each sync once. */
function syncing(host: SyncHost): SyncController {
  return new SyncController(host, { operationPolicy: new RecordingOperationPolicy() });
}

describe('a cold sync without materialize runs owned-reference admission (#819, F-15)', () => {
  it('refuses a response with an owned attach whole, and never reports it applied or complete', async () => {
    const { seed, ownedAttach, liveAttach } = history();
    const host = new ColdSyncHost();
    const events: string[] = [];

    await expect(syncing(host).syncWith(peerServing([seed, liveAttach, ownedAttach]), {
      onStatus: (event: SyncStatusEvent) => { events.push(event.type); },
    })).rejects.toMatchObject(ADMISSION_CLOSED);

    expect(events).not.toContain('applied');
    expect(events).not.toContain('complete');
    expect(events.at(-1)).toBe('failed');
    expect(host.materializeCalls).toBe(0);
    expect(host._cachedState).toBeNull();
    expect(host._lastFrontier).toBeNull();
  });

  it('accepts a live-only response with the gate closed, and the owned response under an injected open policy', async () => {
    const { seed, ownedAttach, liveAttach } = history();

    const liveOnly = await syncing(new ColdSyncHost()).syncWith(peerServing([seed, liveAttach]));
    expect(liveOnly.applied).toBe(2);

    const opened = await syncing(new ColdSyncHost(OPEN_ADMISSION)).syncWith(peerServing([seed, ownedAttach]));
    expect(opened.applied).toBe(2);
  });
});

describe('a refused sync keeps the refused history eligible for a later sync (#819, RQ-1)', () => {
  it('cold: leaves the frontier unchanged, and a later sync with the gate opened admits the same response', async () => {
    const { seed, ownedAttach, liveAttach } = history();
    const peer = peerServing([seed, liveAttach, ownedAttach]);
    const host = new ColdSyncHost();

    await expect(syncing(host).syncWith(peer)).rejects.toMatchObject(ADMISSION_CLOSED);
    expect(host._lastFrontier).toBeNull();

    host._referenceAdmission = OPEN_ADMISSION;
    const later = await syncing(host).syncWith(peer);
    expect(later.applied).toBe(3);
  });

  it('warm: leaves state and frontier unchanged, and a later sync with the gate opened admits the same history', async () => {
    const { seed, ownedAttach, liveAttach } = history();
    const peer = peerServing([liveAttach, ownedAttach]);
    const host = new ColdSyncHost(undefined, apply(WarpState.empty(), seed));
    const frontier = new Map([['seed', seed.sha]]);
    host._lastFrontier = new Map(frontier);
    const before = host._cachedState;
    const events: string[] = [];

    await expect(syncing(host).syncWith(peer, { onStatus: (event: SyncStatusEvent) => { events.push(event.type); } }))
      .rejects.toMatchObject(ADMISSION_CLOSED);
    expect(events).not.toContain('complete');
    expect(host._cachedState).toBe(before);
    expect(host._cachedState?.references.facts().size).toBe(0);
    expect(host._cachedState?.references.liveRegisters()).toHaveLength(0);
    expect([...(host._lastFrontier ?? new Map())]).toEqual([...frontier]);

    host._referenceAdmission = OPEN_ADMISSION;
    const later = await syncing(host).syncWith(peer);
    expect(later.applied).toBe(2);
    expect(host._cachedState?.references.facts().size).toBe(1);
    expect(host._lastFrontier?.get(ownedAttach.patch.writer)).toBe(ownedAttach.sha);
    expect(host._lastFrontier?.get('seed')).toBe(seed.sha);
  });
});
