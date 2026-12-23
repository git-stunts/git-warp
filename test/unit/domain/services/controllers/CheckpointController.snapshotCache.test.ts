import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { describe, it, expect, vi } from 'vitest';
import CheckpointController from '../../../../../src/domain/services/controllers/CheckpointController.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import defaultCrypto from '../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import GCPolicy from '../../../../../src/domain/services/GCPolicy.ts';
import type Patch from '../../../../../src/domain/types/Patch.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const { createCheckpointCommitMock } = vi.hoisted(() => ({
  createCheckpointCommitMock: vi.fn(),
}));

vi.mock('../../../../../src/domain/services/state/checkpointCreate.ts', () => ({
  create: createCheckpointCommitMock,
}));

type Coordinate = {
  frontier: Map<string, string>;
  ceiling: number | null;
};

type SnapshotRecord = {
  snapshotId: string;
  basisAdmissionEpoch?: string;
  coordinate: Coordinate;
  state: WarpState;
  retention: 'evictable' | 'pinned';
  provenancePosture: 'full' | 'degraded';
  stateHash: string;
  payloadRef: string;
  createdAt: string;
};

type SnapshotCacheFixture = {
  getExact: (_coordinate: Coordinate) => Promise<SnapshotRecord | null>;
  getBestCompatiblePredecessor: (_coordinate: Coordinate) => Promise<SnapshotRecord | null>;
  put: (_record: SnapshotRecord) => Promise<SnapshotRecord>;
  pin: (_snapshotId: string) => Promise<SnapshotRecord>;
  publishCheckpointHead: (_graphName: string, _snapshotId: string) => Promise<void>;
  resolveCheckpointHead: (_graphName: string) => Promise<SnapshotRecord | null>;
  pruneEvictable: () => Promise<void>;
};

type HostNodeInfo = {
  message: string;
};

type HostFixture = {
  _graphName: string;
  _persistence: {
    readRef: (_ref: string) => Promise<string | null>;
    updateRef: (_ref: string, _oid: string) => Promise<void>;
    commitNode: (_options: { message: string; parents: string[] }) => Promise<string>;
    getNodeInfo: (_sha: string) => Promise<HostNodeInfo>;
    readRefTargets: (_prefix: string) => Promise<ReadonlyMap<string, string>>;
    getNodeInfos: (_shas: readonly string[]) => Promise<ReadonlyMap<string, HostNodeInfo>>;
  };
  _cachedState: WarpState | null;
  _stateDirty: boolean;
  _checkpointing: boolean;
  _viewService: null;
  _cachedIndexTree: null;
  _provenanceIndex: null;
  _crypto: typeof defaultCrypto;
  _codec: typeof defaultCodec;
  _commitMessageCodec: typeof DEFAULT_COMMIT_MESSAGE_CODEC;
  _checkpointStore: InMemoryCheckpointStore;
  _stateHashService: null;
  _logger: {
    warn: (_message: string, _context?: object) => void;
    info: (_message: string, _context?: object) => void;
    error: (_message: string, _context?: object) => void;
    debug: (_message: string, _context?: object) => void;
    child: (_context: object) => HostFixture['_logger'];
  };
  _gcPolicy: GCPolicy;
  _patchesSinceGC: number;
  _lastGCLamport: number;
  _maxObservedLamport: number;
  _lastFrontier: null;
  _cachedViewHash: null;
  _stateCache: SnapshotCacheFixture;
  _readPatch: (_patchMeta: ReturnType<typeof DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch>) => Promise<Patch>;
  discoverWriters: () => Promise<string[]>;
};

function snapshotRecord(snapshotId: string, retention: 'evictable' | 'pinned'): SnapshotRecord {
  return {
    snapshotId,
    basisAdmissionEpoch: DERIVED_BASIS_ADMISSION_EPOCH,
    coordinate: {
      frontier: new Map([['alice', 'sha-alice']]),
      ceiling: null,
    },
    state: WarpState.empty(),
    retention,
    provenancePosture: 'full',
    stateHash: `${snapshotId}-hash`,
    payloadRef: `${snapshotId}-payload`,
    createdAt: `${snapshotId}-created-at`,
  };
}

function createHost(snapshotCache: SnapshotCacheFixture): HostFixture {
  const logger = {
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn<(_context: object) => HostFixture['_logger']>(),
  };
  logger.child.mockReturnValue(logger);

  return {
    _graphName: 'test-graph',
    _persistence: {
      readRef: vi.fn().mockResolvedValue('sha-alice'),
      updateRef: vi.fn().mockResolvedValue(undefined),
      commitNode: vi.fn().mockResolvedValue('coverage-anchor'),
      getNodeInfo: vi.fn().mockResolvedValue({ message: '' }),
      readRefTargets: vi.fn(),
      getNodeInfos: vi.fn(),
    },
    _cachedState: WarpState.empty(),
    _stateDirty: false,
    _checkpointing: false,
    _viewService: null,
    _cachedIndexTree: null,
    _provenanceIndex: null,
    _crypto: defaultCrypto,
    _codec: defaultCodec,
    _commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    _checkpointStore: new InMemoryCheckpointStore(),
    _stateHashService: null,
    _logger: logger,
    _gcPolicy: new GCPolicy({ ...GCPolicy.DEFAULT }),
    _patchesSinceGC: 0,
    _lastGCLamport: 0,
    _maxObservedLamport: 0,
    _lastFrontier: null,
    _cachedViewHash: null,
    _stateCache: snapshotCache,
    _readPatch: vi.fn(async () => {
      throw new Error('unused patch read');
    }),
    discoverWriters: vi.fn().mockResolvedValue(['alice']),
  };
}

describe('CheckpointController — unified snapshot cache', () => {
  it('refuses a pre-admission snapshot on exact lookup without pinning or publishing', async () => {
    const { basisAdmissionEpoch: _currentEpoch, ...prior } = snapshotRecord('snapshot-prior', 'evictable');
    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(prior),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn(),
      publishCheckpointHead: vi.fn(),
      resolveCheckpointHead: vi.fn().mockResolvedValue(null),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    const controller = new CheckpointController(host);

    await expect(controller.createCheckpoint()).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
    expect(snapshotCache.pin).not.toHaveBeenCalled();
    expect(snapshotCache.publishCheckpointHead).not.toHaveBeenCalled();
  });

  it('refuses a pre-admission snapshot head without loading saved state', async () => {
    const { basisAdmissionEpoch: _currentEpoch, ...prior } = snapshotRecord('snapshot-head-prior', 'pinned');
    const snapshotCache = {
      getExact: vi.fn(),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn(),
      publishCheckpointHead: vi.fn(),
      resolveCheckpointHead: vi.fn().mockResolvedValue(prior),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    const controller = new CheckpointController(host);

    await expect(controller._loadLatestCheckpoint()).rejects.toMatchObject({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' });
  });

  it('pins an exact existing snapshot instead of creating a second checkpoint artifact', async () => {
    createCheckpointCommitMock.mockResolvedValue('checkpoint-commit-sha');

    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(snapshotRecord('snapshot-exact', 'evictable')),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn().mockResolvedValue(snapshotRecord('snapshot-exact', 'pinned')),
      publishCheckpointHead: vi.fn().mockResolvedValue(undefined),
      resolveCheckpointHead: vi.fn().mockResolvedValue(null),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    const controller = new CheckpointController(host);

    await controller.createCheckpoint();

    expect(snapshotCache.getExact).toHaveBeenCalledTimes(1);
    expect(snapshotCache.pin).toHaveBeenCalledWith('snapshot-exact');
    expect(snapshotCache.publishCheckpointHead).toHaveBeenCalledWith('test-graph', 'snapshot-exact');
    expect(createCheckpointCommitMock).not.toHaveBeenCalled();
  });

  it('stores a clean cached reading basis, then pins it when no exact snapshot exists', async () => {
    createCheckpointCommitMock.mockResolvedValue('checkpoint-commit-sha');

    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(null),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn().mockResolvedValue(snapshotRecord('snapshot-new', 'evictable')),
      pin: vi.fn().mockResolvedValue(snapshotRecord('snapshot-new', 'pinned')),
      publishCheckpointHead: vi.fn().mockResolvedValue(undefined),
      resolveCheckpointHead: vi.fn().mockResolvedValue(null),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    const controller = new CheckpointController(host);

    await controller.createCheckpoint();

    expect(snapshotCache.put).toHaveBeenCalledTimes(1);
    expect(snapshotCache.put).toHaveBeenCalledWith(
      expect.objectContaining({
        provenancePosture: 'degraded',
        state: host._cachedState,
      }),
    );
    expect(snapshotCache.pin).toHaveBeenCalledWith('snapshot-new');
    expect(snapshotCache.publishCheckpointHead).toHaveBeenCalledWith('test-graph', 'snapshot-new');
    expect(createCheckpointCommitMock).not.toHaveBeenCalled();
  });

  it('fails closed when no exact snapshot and no clean cached reading basis exists', async () => {
    createCheckpointCommitMock.mockResolvedValue('checkpoint-commit-sha');

    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(null),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn(),
      publishCheckpointHead: vi.fn().mockResolvedValue(undefined),
      resolveCheckpointHead: vi.fn().mockResolvedValue(null),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    host._cachedState = null;
    host._stateDirty = true;
    const materializeGraphTrap = vi.fn(async () => {
      throw new Error('checkpoint controller must not materialize graph');
    });
    const hostWithTrap = {
      ...host,
      _materializeGraph: materializeGraphTrap,
    };
    const controller = new CheckpointController(hostWithTrap);

    await expect(controller.createCheckpoint()).rejects.toThrow(/reading basis/i);

    expect(materializeGraphTrap).not.toHaveBeenCalled();
    expect(snapshotCache.put).not.toHaveBeenCalled();
    expect(snapshotCache.pin).not.toHaveBeenCalled();
    expect(createCheckpointCommitMock).not.toHaveBeenCalled();
  });

  it('loads the published checkpoint head from the unified state cache before legacy git checkpoint refs', async () => {
    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(null),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn(),
      publishCheckpointHead: vi.fn().mockResolvedValue(undefined),
      resolveCheckpointHead: vi.fn().mockResolvedValue({
        ...snapshotRecord('snapshot-head', 'pinned'),
        coordinate: {
          frontier: new Map([['alice', 'sha-alice']]),
          ceiling: null,
        },
      }),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);
    host._persistence.readRef = vi.fn().mockResolvedValue('legacy-checkpoint-sha');
    const controller = new CheckpointController(host);

    const loaded = await controller._loadLatestCheckpoint();

    expect(snapshotCache.resolveCheckpointHead).toHaveBeenCalledWith('test-graph');
    expect(host._persistence.readRef).not.toHaveBeenCalled();
    expect(loaded?.stateHash).toBe('snapshot-head-hash');
    expect(loaded?.frontier).toEqual(new Map([['alice', 'sha-alice']]));
  });

  it('refuses a published checkpoint head whose state holds an owned graph reference while the gate is closed (#819, F-14)', async () => {
    const seed = seeded(['user:alice']);
    const ownedState = apply(seed, written(writer('bob', seed).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))));
    const snapshotCache = {
      getExact: vi.fn().mockResolvedValue(null),
      getBestCompatiblePredecessor: vi.fn(),
      put: vi.fn(),
      pin: vi.fn(),
      publishCheckpointHead: vi.fn().mockResolvedValue(undefined),
      resolveCheckpointHead: vi.fn().mockResolvedValue({ ...snapshotRecord('snapshot-owned', 'pinned'), state: ownedState }),
      pruneEvictable: vi.fn(),
    };
    const host = createHost(snapshotCache);

    await expect(new CheckpointController(host)._loadLatestCheckpoint())
      .rejects.toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' });

    const opened = await new CheckpointController({ ...host, _referenceAdmission: OPEN_ADMISSION })._loadLatestCheckpoint();
    expect(opened?.state.references.facts().size).toBe(1);
  });
});
