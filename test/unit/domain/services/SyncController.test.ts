import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import SyncController from '../../../../src/domain/services/controllers/SyncController.ts';
import SyncError from '../../../../src/domain/errors/SyncError.ts';
import OperationAbortedError from '../../../../src/domain/errors/OperationAbortedError.ts';
import SyncSecret from '../../../../src/domain/services/sync/SyncSecret.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';
import ManualClock from '../../../helpers/ManualClock.ts';
import ORSet from '../../../../src/domain/crdt/ORSet.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import AlfredOperationPolicyAdapter from '../../../../src/infrastructure/adapters/AlfredOperationPolicyAdapter.ts';
import FetchSyncHttpClientAdapter from '../../../../src/infrastructure/adapters/FetchSyncHttpClientAdapter.ts';

const { timeoutMock, retryMock, httpSyncServerMock } = vi.hoisted(() => {
  const timeoutMock = vi.fn(async (/** @type {number} */ _ms, /** @type {Function} */ fn) => {
    const ac = new AbortController();
    return await fn(ac.signal);
  });
  const retryMock = vi.fn(async (/** @type {Function} */ fn) => await fn());
  const httpSyncServerMock = vi.fn().mockImplementation(function () {
    return {
      listen: vi.fn().mockResolvedValue({ close: vi.fn(), url: 'http://127.0.0.1:3000/sync' }),
    };
  });
  return { timeoutMock, retryMock, httpSyncServerMock };
});

vi.mock('../../../../src/domain/services/sync/SyncProtocol.ts', async (importOriginal) => {
  const original = (await importOriginal() as Record<string, unknown>);
  return {
    ...original,
    applySyncResponse: vi.fn(),
    syncNeeded: vi.fn(),
    processSyncRequest: vi.fn(),
  };
});

vi.mock('@git-stunts/alfred', async (importOriginal) => {
  const original = (await importOriginal() as Record<string, unknown>);
  return {
    ...original,
    timeout: timeoutMock,
    retry: retryMock,
  };
});

vi.mock('../../../../src/domain/services/sync/HttpSyncServer.ts', () => ({
  default: httpSyncServerMock,
}));

// Import after mock setup so we get the mocked versions
const { applySyncResponse: applySyncResponseMock, syncNeeded: syncNeededMock, processSyncRequest: processSyncRequestMock } =
  (await import('../../../../src/domain/services/sync/SyncProtocol.ts')) as any;

/** The production sync adapters, as the application defaults construct them. */
function syncAdapters(): { httpClient: FetchSyncHttpClientAdapter; operationPolicy: AlfredOperationPolicyAdapter } {
  return { httpClient: new FetchSyncHttpClientAdapter(), operationPolicy: new AlfredOperationPolicyAdapter() };
}

/** A platform Response carrying a JSON body, as a sync server sends it. */
function syncResponseOf(jsonBody: string): Response {
  return new Response(jsonBody, { status: 200 });
}

/**
 * Creates a mock WarpCore host for SyncController tests.
 *
 * @param {Record<string, unknown>} [overrides]
 * @returns {Record<string, unknown>}
 */
function createMockHost(overrides: Record<string, unknown> = {}): any {
  const host: any = {
    _cachedState: null,
    _lastFrontier: null,
    _stateDirty: false,
    _patchesSinceGC: 0,
    _graphName: 'test-graph',
    _persistence: {
      readRef: vi.fn().mockResolvedValue(null),
      listRefs: vi.fn().mockResolvedValue([]),
    },
    _clock: new ManualClock(),
    _codec: {},
    _crypto: {},
    _random: new SequenceRandomPort(),
    _logger: null,
    _patchesSinceCheckpoint: 0,
    _logTiming: vi.fn(),
    materialize: vi.fn(),
    _materializeGraph: vi.fn().mockRejectedValue(new Error('hidden sync materialization trap')),
    discoverWriters: vi.fn().mockResolvedValue([]),
    _materializedGraph: null,
    _logicalIndex: null,
    _propertyReader: null,
    _cachedViewHash: null,
    _cachedIndexTree: null,
    ...overrides,
  };
  // Wire default _setMaterializedState after spread so it can reference `host`
  if (!host['_setMaterializedState']) {
    host['_setMaterializedState'] = vi.fn(async (state: unknown) => {
      host['_cachedState'] = state;
      host['_stateDirty'] = false;
      host['_materializedGraph'] = { state, stateHash: 'mock-hash', adjacency: {} };
    });
  }
  return host;
}

describe('SyncController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    it('stores host reference', () => {
      const host = createMockHost();
      const ctrl = new SyncController((host as any));

      expect(ctrl._host).toBe(host);
    });
  });

  describe('getFrontier', () => {
    it('returns empty frontier when no writers exist', async () => {
      const host = createMockHost();
      const ctrl = new SyncController((host as any));

      const frontier = await ctrl.getFrontier();

      expect(frontier).toBeInstanceOf(Map);
      expect(frontier.size).toBe(0);
      expect(host['discoverWriters']).toHaveBeenCalledOnce();
    });

    it('calls readRef for each discovered writer', async () => {
      const host = createMockHost({
        discoverWriters: vi.fn().mockResolvedValue(['alice', 'bob']),
        _persistence: {
          readRef: vi.fn()
            .mockResolvedValueOnce('sha-alice')
            .mockResolvedValueOnce('sha-bob'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const frontier = await ctrl.getFrontier();

      expect(frontier.size).toBe(2);
      expect(frontier.get('alice')).toBe('sha-alice');
      expect(frontier.get('bob')).toBe('sha-bob');
      expect((host['_persistence'] as any).readRef).toHaveBeenCalledTimes(2);
    });

    it('skips writers with null tip SHA', async () => {
      const host = createMockHost({
        discoverWriters: vi.fn().mockResolvedValue(['alice', 'bob']),
        _persistence: {
          readRef: vi.fn()
            .mockResolvedValueOnce('sha-alice')
            .mockResolvedValueOnce(null),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const frontier = await ctrl.getFrontier();

      expect(frontier.size).toBe(1);
      expect(frontier.get('alice')).toBe('sha-alice');
    });
  });

  describe('hasFrontierChanged', () => {
    it('returns true when _lastFrontier is null', async () => {
      const host = createMockHost({ _lastFrontier: null });
      const ctrl = new SyncController((host as any));

      const changed = await ctrl.hasFrontierChanged();

      expect(changed).toBe(true);
    });

    it('returns false when frontier matches _lastFrontier', async () => {
      const lastFrontier = new Map([['alice', 'sha-a']]);
      const host = createMockHost({
        _lastFrontier: lastFrontier,
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-a'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const changed = await ctrl.hasFrontierChanged();

      expect(changed).toBe(false);
    });

    it('returns true when frontier size differs', async () => {
      const lastFrontier = new Map([['alice', 'sha-a']]);
      const host = createMockHost({
        _lastFrontier: lastFrontier,
        discoverWriters: vi.fn().mockResolvedValue(['alice', 'bob']),
        _persistence: {
          readRef: vi.fn()
            .mockResolvedValueOnce('sha-a')
            .mockResolvedValueOnce('sha-b'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const changed = await ctrl.hasFrontierChanged();

      expect(changed).toBe(true);
    });

    it('returns true when a writer tip SHA differs', async () => {
      const lastFrontier = new Map([['alice', 'sha-old']]);
      const host = createMockHost({
        _lastFrontier: lastFrontier,
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-new'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const changed = await ctrl.hasFrontierChanged();

      expect(changed).toBe(true);
    });
  });

  describe('status', () => {
    it('returns correct shape with no cached state', async () => {
      const host = createMockHost({
        _cachedState: null,
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any));

      const result = await ctrl.status();

      expect(result).toEqual({
        cachedState: 'none',
        patchesSinceCheckpoint: 0,
        tombstoneRatio: 0,
        writers: 0,
        frontier: {},
      });
    });

    it('reports stale when _stateDirty is true', async () => {
      const host = createMockHost({
        _cachedState: {
          observedFrontier: new Map(),
          nodeAlive: ORSet.empty(),
          edgeAlive: ORSet.empty(),
        },
        _stateDirty: true,
        _lastFrontier: new Map(),
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any));

      const result = await ctrl.status();

      expect(result.cachedState).toBe('stale');
    });

    it('reports fresh when frontier matches and not dirty', async () => {
      const host = createMockHost({
        _cachedState: {
          observedFrontier: new Map(),
          nodeAlive: ORSet.empty(),
          edgeAlive: ORSet.empty(),
        },
        _stateDirty: false,
        _lastFrontier: new Map(),
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any));

      const result = await ctrl.status();

      expect(result.cachedState).toBe('fresh');
    });
  });

  describe('applySyncResponse', () => {
    it('throws QueryError when no cached state', async () => {
      const host = createMockHost({ _cachedState: null });
      const ctrl = new SyncController((host as any));

      await expect(ctrl.applySyncResponse({ type: 'sync-response', frontier: {}, patches: [] as any[] }))
        .rejects.toMatchObject({ code: 'E_NO_STATE' });
    });

    it('updates host state from applySyncResponseImpl result', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newState = { observedFrontier: new Map(), nodeAlive: { dots: new Map() }, edgeAlive: { dots: new Map() } };
      const newFrontier = new Map([['alice', 'sha-2']]);
      applySyncResponseMock.mockReturnValue({ state: newState, frontier: newFrontier, applied: 3 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map([['alice', 'sha-1']]),
        _patchesSinceGC: 2,
      });
      const ctrl = new SyncController((host as any));
      /** @type {{type: 'sync-response', frontier: Record<string, string>, patches: *[]}} */
      const response = { type: 'sync-response', frontier: {}, patches: [] as any[] } as any;

      const result = await ctrl.applySyncResponse(response);

      expect(result.applied).toBe(3);
      expect(host['_cachedState']).toBe(newState);
      expect(host['_lastFrontier']).toBe(newFrontier);
      expect(host['_patchesSinceGC']).toBe(5);
      expect(host['_stateDirty']).toBe(false);
      expect(applySyncResponseMock).toHaveBeenCalledWith(
        response,
        fakeState,
        expect.any(Map),
        ReferenceAdmissionPolicy.CURRENT,
      );
    });

    it('uses empty frontier when _lastFrontier is null', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['bob', 'sha-b']]);
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 1 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: null,
        _patchesSinceGC: 0,
      });
      const ctrl = new SyncController((host as any));

      await ctrl.applySyncResponse({ type: 'sync-response', frontier: {}, patches: [] as any[] });

      // Should have passed an empty Map (from createFrontier()) as the frontier arg
      const call = applySyncResponseMock.mock.calls[0];
      if (call == null) { throw new Error('expected at least one call'); }
      const calledFrontier = call[2];
      expect(calledFrontier).toBeInstanceOf(Map);
      expect(calledFrontier.size).toBe(0);
      expect(host['_lastFrontier']).toBe(newFrontier);
    });

    it('passes _lastFrontier (not observedFrontier) to applySyncResponseImpl', async () => {
      const observedFrontier = new Map([['alice', 99]]);
      const lastFrontier = new Map([['alice', 'sha-tip-1']]);
      const fakeState = {
        observedFrontier,
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-tip-2']]);
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 1 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: lastFrontier,
      });
      const ctrl = new SyncController((host as any));

      await ctrl.applySyncResponse({ type: 'sync-response', frontier: {}, patches: [] as any[] });

      const call2 = applySyncResponseMock.mock.calls[0];
      if (call2 == null) { throw new Error('expected at least one call'); }
      const calledFrontier = call2[2];
      // Must be the SHA frontier map, not the VersionVector
      expect(calledFrontier).toBe(lastFrontier);
      expect(calledFrontier.get('alice')).toBe('sha-tip-1');
    });

    it('calls _setMaterializedState to rebuild derived caches (B105)', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newState = { observedFrontier: new Map(), nodeAlive: { dots: new Map() }, edgeAlive: { dots: new Map() } };
      const newFrontier = new Map([['alice', 'sha-2']]);
      applySyncResponseMock.mockReturnValue({ state: newState, frontier: newFrontier, applied: 1 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map([['alice', 'sha-1']]),
      });
      const ctrl = new SyncController((host as any));

      await ctrl.applySyncResponse({ type: 'sync-response', frontier: {}, patches: [] as any[] });

      expect((host['_setMaterializedState'] as any)).toHaveBeenCalledOnce();
      expect((host['_setMaterializedState'] as any)).toHaveBeenCalledWith(newState, {
        coordinate: { frontier: newFrontier, ceiling: null },
      });
      // _materializedGraph should be rebuilt (not null)
      expect(host['_materializedGraph']).not.toBeNull();
    });

    it('does not advance frontier/counters when _setMaterializedState rejects', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newState = { observedFrontier: new Map(), nodeAlive: { dots: new Map() }, edgeAlive: { dots: new Map() } };
      const previousFrontier = new Map([['alice', 'sha-1']]);
      const newFrontier = new Map([['alice', 'sha-2']]);
      applySyncResponseMock.mockReturnValue({ state: newState, frontier: newFrontier, applied: 2 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: previousFrontier,
        _patchesSinceGC: 5,
        _setMaterializedState: vi.fn().mockRejectedValue(new Error('install failed')),
      });
      const ctrl = new SyncController((host as any));

      await expect(ctrl.applySyncResponse({ type: 'sync-response', frontier: {}, patches: [] as any[] }))
        .rejects.toThrow('install failed');
      expect(host['_lastFrontier']).toBe(previousFrontier);
      expect(host['_patchesSinceGC']).toBe(5);
    });

    it('surfaces skippedWriters from response (B105)', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-2']]);
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 0 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map(),
      });
      const ctrl = new SyncController((host as any));

      const skippedWriters = [{ writerId: 'bob', reason: 'E_SYNC_DIVERGENCE', localSha: 'sha-b1', remoteSha: 'sha-b0' }];
      const result = await ctrl.applySyncResponse({
        type: 'sync-response',
        frontier: {},
        patches: [] as any[],
        skippedWriters,
      });

      expect(result.skippedWriters).toEqual(skippedWriters);
    });

    it('returns empty skippedWriters when response has none', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map();
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 0 });

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map(),
      });
      const ctrl = new SyncController((host as any));

      const result = await ctrl.applySyncResponse({
        type: 'sync-response',
        frontier: {},
        patches: [] as any[],
      });

      expect(result.skippedWriters).toEqual([]);
    });
  });

  describe('syncNeeded', () => {
    it('delegates to SyncProtocol.syncNeeded with local and remote frontiers', async () => {
      syncNeededMock.mockReturnValue(true);
      const host = createMockHost({
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-alice'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));
      const remoteFrontier = new Map([['bob', 'sha-bob']]);

      const result = await ctrl.syncNeeded(remoteFrontier);

      expect(result).toBe(true);
      expect(syncNeededMock).toHaveBeenCalledWith(
        expect.any(Map),
        remoteFrontier,
      );
      // Verify local frontier was built correctly
      const syncCall = syncNeededMock.mock.calls[0];
      if (syncCall == null) { throw new Error('expected at least one call'); }
      const calledLocalFrontier = syncCall[0];
      expect(calledLocalFrontier.get('alice')).toBe('sha-alice');
    });
  });

  describe('processSyncRequest', () => {
    it('delegates to SyncProtocol.processSyncRequest with correct args', async () => {
      const mockResponse = { type: 'sync-response', frontier: {}, patches: [] as any[] };
      processSyncRequestMock.mockResolvedValue(mockResponse);
      const mockPatchJournal = { writePatch: vi.fn(), readPatch: vi.fn() };
      const host = createMockHost({
        _patchJournal: mockPatchJournal,
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-alice'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));
      const request = { type: 'sync-request', frontier: {} };

      const result = await ctrl.processSyncRequest((request as any));

      expect(result).toBe(mockResponse);
      expect(processSyncRequestMock).toHaveBeenCalledWith(
        request,
        expect.any(Map),
        host['_persistence'],
        'test-graph',
        expect.objectContaining({ patchJournal: mockPatchJournal }),
      );
    });
  });

  describe('syncWith', () => {
    it('syncs with a direct peer using direct method calls', async () => {
      const newState = { observedFrontier: new Map(), nodeAlive: { dots: new Map() }, edgeAlive: { dots: new Map() } };
      const newFrontier = new Map([['alice', 'sha-a2'], ['bob', 'sha-b1']]);
      applySyncResponseMock.mockReturnValue({ state: newState, frontier: newFrontier, applied: 2 });

      const peerResponse = {
        type: 'sync-response',
        frontier: { bob: 'sha-b1' },
        patches: [
          { writerId: 'bob', sha: 'sha-b1', patch: { ops: [] } },
        ],
      };

      const remotePeer = {
        processSyncRequest: vi.fn().mockResolvedValue(peerResponse),
        getFrontier: vi.fn().mockResolvedValue(new Map([['bob', 'sha-b1']])),
      };

      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map([['alice', 'sha-a1']]),
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-a1'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any), syncAdapters());

      const result = await ctrl.syncWith((remotePeer as any));

      expect(result.applied).toBe(2);
      expect(result.attempts).toBe(1);
      expect(remotePeer.processSyncRequest).toHaveBeenCalledOnce();
      expect(host['_cachedState']).toBe(newState);
    });

    it('returns metadata without materializing when _cachedState is null by default', async () => {
      const materializedState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-a2']]);
      applySyncResponseMock.mockReturnValue({ state: materializedState, frontier: newFrontier, applied: 1 });

      const peerResponse = {
        type: 'sync-response',
        frontier: {},
        patches: [{ writerId: 'bob', sha: 'sha-b1', patch: { schema: 2, writer: 'bob', lamport: 1, context: {}, ops: [] } }],
      };
      const remotePeer = {
        processSyncRequest: vi.fn().mockResolvedValue(peerResponse),
        getFrontier: vi.fn().mockResolvedValue(new Map()),
      };

      const host = createMockHost({
        _cachedState: null,
        _lastFrontier: null,
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any), syncAdapters());

      const result = await ctrl.syncWith((remotePeer as any));

      expect(result.applied).toBe(1);
      expect(result).not.toHaveProperty('state');
      expect(applySyncResponseMock).not.toHaveBeenCalled();
      expect(host['materialize']).not.toHaveBeenCalled();
      expect(host['_materializeGraph']).not.toHaveBeenCalled();
    });

    it('calls host.materialize() explicitly before apply when materialize option is true', async () => {
      const materializedState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-a2']]);
      applySyncResponseMock.mockReturnValue({ state: materializedState, frontier: newFrontier, applied: 0 });

      const peerResponse = {
        type: 'sync-response',
        frontier: {},
        patches: [] as any[],
      };
      const remotePeer = {
        processSyncRequest: vi.fn().mockResolvedValue(peerResponse),
        getFrontier: vi.fn().mockResolvedValue(new Map()),
      };

      const host = createMockHost({
        _cachedState: null,
        _lastFrontier: null,
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      host['materialize'] = vi.fn().mockImplementation(async () => {
        host['_cachedState'] = materializedState;
      });
      const ctrl = new SyncController((host as any), syncAdapters());

      const result = await ctrl.syncWith((remotePeer as any), { materialize: true });

      expect(result.state).toBe(materializedState);
      expect(host['materialize']).toHaveBeenCalledOnce();
      expect(host['_materializeGraph']).not.toHaveBeenCalled();
    });

    it('returns state when materialize option is true', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-a2']]);
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 1 });

      const peerResponse = {
        type: 'sync-response',
        frontier: {},
        patches: [] as any[],
      };
      const remotePeer = {
        processSyncRequest: vi.fn().mockResolvedValue(peerResponse),
        getFrontier: vi.fn().mockResolvedValue(new Map()),
      };

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map(),
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any), syncAdapters());

      const result = await ctrl.syncWith((remotePeer as any), { materialize: true });

      expect(result.state).toBe(fakeState);
      expect(result.applied).toBe(1);
    });

    it('surfaces skippedWriters from applySyncResponse in syncWith return', async () => {
      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      const newFrontier = new Map([['alice', 'sha-a2']]);
      applySyncResponseMock.mockReturnValue({ state: fakeState, frontier: newFrontier, applied: 0 });

      const skippedWriters = [{ writerId: 'bob', reason: 'E_SYNC_DIVERGENCE', localSha: 'sha-b', remoteSha: 'sha-b0' }];
      const peerResponse = {
        type: 'sync-response',
        frontier: { alice: 'sha-a2' },
        patches: [] as any[],
        skippedWriters,
      };
      const remotePeer = {
        processSyncRequest: vi.fn().mockResolvedValue(peerResponse),
        getFrontier: vi.fn().mockResolvedValue(new Map()),
      };

      const host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map(),
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      const ctrl = new SyncController((host as any), syncAdapters());

      const result = await ctrl.syncWith((remotePeer as any));

      expect(result.skippedWriters).toEqual(skippedWriters);
    });
  });

  describe('createSyncRequest', () => {
    it('returns a sync request with the local frontier', async () => {
      const host = createMockHost({
        discoverWriters: vi.fn().mockResolvedValue(['alice']),
        _persistence: {
          readRef: vi.fn().mockResolvedValue('sha-alice'),
          listRefs: vi.fn().mockResolvedValue([]),
        },
      });
      const ctrl = new SyncController((host as any));

      const request = await ctrl.createSyncRequest();

      expect(request).toHaveProperty('type', 'sync-request');
      expect(request).toHaveProperty('frontier');
      expect(request.frontier).toMatchObject({ alice: 'sha-alice' });
    });
  });

  describe('serve', () => {
    it('throws when port is not a number', async () => {
      const host = createMockHost();
      const ctrl = new SyncController((host as any));

      await expect(ctrl.serve(({ port: 'bad', httpPort: {} } as any)))
        .rejects.toThrow('serve() requires a numeric port');
    });

    it('throws when httpPort is missing', async () => {
      const host = createMockHost();
      const ctrl = new SyncController((host as any));

      await expect(ctrl.serve(({ port: 3000 } as any)))
        .rejects.toThrow('serve() requires an httpPort adapter');
    });

    it('instantiates HttpSyncServer with correct args', async () => {
      httpSyncServerMock.mockClear();
      const host = createMockHost();
      const ctrl = new SyncController((host as any));
      const httpPort = { listen: vi.fn() };

      await ctrl.serve(({
        port: 3000,
        httpPort,
        path: '/custom',
        maxRequestBytes: 1024,
      } as any));

      expect(httpSyncServerMock).toHaveBeenCalledOnce();
      const httpCall = httpSyncServerMock.mock.calls[0];
      if (httpCall == null) { throw new Error('expected at least one call'); }
      const args = httpCall[0];
      expect(args.httpPort).toBe(httpPort);
      expect(args.path).toBe('/custom');
      expect(args.maxRequestBytes).toBe(1024);
      expect(args.host).toBe('127.0.0.1');
    });

    it('enhances auth config with crypto and logger from host', async () => {
      httpSyncServerMock.mockClear();
      const mockCrypto = { subtle: {} };
      const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
      const host = createMockHost({
        _crypto: mockCrypto,
        _logger: mockLogger,
      });
      const ctrl = new SyncController((host as any));

      await ctrl.serve(({
        port: 3000,
        httpPort: { listen: vi.fn() },
        auth: { keys: { k: SyncSecret.fromString('s') } },
      } as any));

      const httpCall = httpSyncServerMock.mock.calls[0];
      if (httpCall == null) { throw new Error('expected at least one call'); }
      const args = httpCall[0];
      expect(args.auth.crypto).toBe(mockCrypto);
      expect(args.auth.logger).toBe(mockLogger);
      expect(args.auth.keys.k).toBeInstanceOf(SyncSecret);
      expect(String(args.auth.keys.k)).toBe('[REDACTED]');
    });

    it('passes graph host as graph argument to HttpSyncServer', async () => {
      httpSyncServerMock.mockClear();
      const host = createMockHost();
      const ctrl = new SyncController((host as any));

      await ctrl.serve(({
        port: 3000,
        httpPort: { listen: vi.fn() },
      } as any));

      const httpCall = httpSyncServerMock.mock.calls[0];
      if (httpCall == null) { throw new Error('expected at least one call'); }
      const args = httpCall[0];
      expect(args.graph).toBe(host);
    });
  });

  describe('syncWith HTTP path', () => {
        let fetchMock;
        let host;
        let ctrl;

    beforeEach(() => {
      fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const fakeState = {
        observedFrontier: new Map(),
        nodeAlive: { dots: new Map() },
        edgeAlive: { dots: new Map() },
      };
      host = createMockHost({
        _cachedState: fakeState,
        _lastFrontier: new Map(),
        discoverWriters: vi.fn().mockResolvedValue([]),
      });
      ctrl = new SyncController((host as any), syncAdapters());

      // Default: retry calls fn once, timeout passes through
      retryMock.mockImplementation(async (fn) => await fn());
      timeoutMock.mockImplementation(async (_ms, fn) => {
        const ac = new AbortController();
        return await fn(ac.signal);
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('successful HTTP sync returns applied count', async () => {
      const validResponse = '{"type":"sync-response","frontier":{"alice":"sha-a"},"patches":[]}';
      fetchMock.mockImplementation(() => Promise.resolve(syncResponseOf(validResponse)));
      const newFrontier = new Map([['alice', 'sha-a']]);
      applySyncResponseMock.mockReturnValue({
        state: host['_cachedState'],
        frontier: newFrontier,
        applied: 5,
      });

      const result = await ctrl.syncWith('http://peer:3000/sync');

      expect(result.applied).toBe(5);
      expect(applySyncResponseMock).toHaveBeenCalled();
    });

    it('5xx status throws SyncError with E_SYNC_REMOTE', async () => {
      fetchMock.mockResolvedValue({ status: 502 });

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toMatchObject({
          code: 'E_SYNC_REMOTE',
        });
    });

    it('4xx status throws SyncError with E_SYNC_PROTOCOL', async () => {
      fetchMock.mockResolvedValue({ status: 400 });

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toMatchObject({
          code: 'E_SYNC_PROTOCOL',
        });
    });

    it('invalid JSON response throws SyncError with E_SYNC_PROTOCOL', async () => {
      fetchMock.mockImplementation(() => Promise.resolve(new Response('not json', { status: 200 })));

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toMatchObject({
          code: 'E_SYNC_PROTOCOL',
        });
    });

    it('AbortError throws OperationAbortedError', async () => {
      const abortErr = new Error('aborted');
      abortErr.name = 'AbortError';
      timeoutMock.mockRejectedValue(abortErr);

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toBeInstanceOf(OperationAbortedError);
    });

    it('TimeoutError throws SyncError with E_SYNC_TIMEOUT', async () => {
      const { TimeoutError } = await import('@git-stunts/alfred');
      timeoutMock.mockRejectedValue(new TimeoutError(10000, 10001));

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toMatchObject({
          code: 'E_SYNC_TIMEOUT',
        });
    });

    it('network error throws SyncError with E_SYNC_NETWORK', async () => {
      timeoutMock.mockImplementation(async (_ms, fn) => {
        const ac = new AbortController();
        return await fn(ac.signal);
      });
      fetchMock.mockRejectedValue(new TypeError('fetch failed'));

      await expect(ctrl.syncWith('http://peer:3000/sync'))
        .rejects.toMatchObject({
          code: 'E_SYNC_NETWORK',
        });
    });

    it('shouldRetry: retries on E_SYNC_REMOTE but not E_SYNC_PROTOCOL', async () => {
      fetchMock.mockResolvedValue({ status: 502 });

      // Capture shouldRetry from retry mock
            let capturedShouldRetry;
      (retryMock as any).mockImplementation(async (/** @type {Function} */ fn, /** @type {*} */ opts) => {
        capturedShouldRetry = opts.shouldRetry;
        return await fn();
      });

      try {
        await ctrl.syncWith('http://peer:3000/sync');
      } catch {
        // Expected to throw
      }

      expect(capturedShouldRetry).toBeDefined();
      const shouldRetry = (capturedShouldRetry);

      expect(shouldRetry(new SyncError('remote', { code: 'E_SYNC_REMOTE' }))).toBe(true);
      expect(shouldRetry(new SyncError('timeout', { code: 'E_SYNC_TIMEOUT' }))).toBe(true);
      expect(shouldRetry(new SyncError('network', { code: 'E_SYNC_NETWORK' }))).toBe(true);
      expect(shouldRetry(new SyncError('protocol', { code: 'E_SYNC_PROTOCOL' }))).toBe(false);
    });

    it('passes auth headers to fetch when auth option provided', async () => {
      // Provide a crypto mock that supports hash + hmac
      const mockCrypto = {
        hash: vi.fn().mockResolvedValue('abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890'),
        hmac: vi.fn().mockResolvedValue('hmac-signature-hex'),
      };
      host['_crypto'] = mockCrypto;

      const validResponse = '{"type":"sync-response","frontier":{},"patches":[]}';
      fetchMock.mockImplementation(() => Promise.resolve(syncResponseOf(validResponse)));
      applySyncResponseMock.mockReturnValue({
        state: host['_cachedState'],
        frontier: new Map(),
        applied: 0,
      });

      await ctrl.syncWith('http://peer:3000/sync', {
        auth: { secret: SyncSecret.fromString('test-secret'), keyId: 'k1' },
      });

      expect(fetchMock).toHaveBeenCalledOnce();
      const fetchCall = fetchMock.mock.calls[0];
      if (fetchCall == null) { throw new Error('expected at least one call'); }
      const fetchHeaders = fetchCall[1].headers;
      // Auth headers should contain x-warp-* prefixed headers
      const authHeaderKeys = Object.keys(fetchHeaders).filter(k => k.startsWith('x-warp-'));
      expect(authHeaderKeys.length).toBeGreaterThan(0);
      // The nonce is minted from the host's injected RandomPort (bytes 0x00..0x0f).
      expect(fetchHeaders['x-warp-nonce']).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
    });
  });
});
