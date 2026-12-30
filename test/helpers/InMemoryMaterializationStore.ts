import MaterializationHandle from '../../src/domain/materialization/MaterializationHandle.ts';
import MaterializationOwnedReferenceMark from '../../src/domain/materialization/MaterializationOwnedReferenceMark.ts';
import type MaterializationCoordinate from '../../src/domain/materialization/MaterializationCoordinate.ts';
import BundleHandle from '../../src/domain/storage/BundleHandle.ts';
import StorageRetentionWitness, {
  StorageRetentionRoot,
} from '../../src/domain/storage/StorageRetentionWitness.ts';
import MaterializationStorePort, {
  type MaterializationAcquisition,
  type RetainMaterializationRequest,
} from '../../src/ports/MaterializationStorePort.ts';
import ArtifactStagingPort, {
  type DependentArtifactAdmissionOptions,
  type DependentArtifactOperation,
  type StageOrderedBundleOptions,
  type StagePageOptions,
} from '../../src/ports/ArtifactStagingPort.ts';
import MaterializationWorkspacePort, {
  type MaterializationWorkspaceRoots,
  type PromoteMaterializationRequest,
} from '../../src/ports/MaterializationWorkspacePort.ts';
import type WarpState from '../../src/domain/services/state/WarpState.ts';
import {
  decodeCanonicalWarpFullState,
  encodeWarpFullState,
} from '../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import defaultCodec from '../../src/infrastructure/codecs/CborCodec.ts';

export class InMemoryMaterializationWorkspace extends MaterializationWorkspacePort {
  readonly checkpoints: MaterializationWorkspaceRoots[] = [];
  readonly dependentArtifactAdmissions: number[] = [];
  readonly dependentArtifactRetentions: string[][] = [];
  readonly #promoteMaterialization: (
    request: PromoteMaterializationRequest,
  ) => Promise<MaterializationHandle>;
  #nextArtifact = 1;
  released = false;

  constructor(
    promoteMaterialization: (
      request: PromoteMaterializationRequest,
    ) => Promise<MaterializationHandle>,
  ) {
    super();
    this.#promoteMaterialization = promoteMaterialization;
  }

  override checkpoint(roots: MaterializationWorkspaceRoots): Promise<StorageRetentionWitness> {
    this.#assertMutable();
    this.checkpoints.push(roots);
    const bundle = new BundleHandle(`test:workspace:${String(this.checkpoints.length)}`);
    return Promise.resolve(workspaceRetentionWitness(bundle));
  }

  override async admitDependentArtifacts<T>(
    operation: DependentArtifactOperation<T>,
    options: DependentArtifactAdmissionOptions<T>,
  ): Promise<T> {
    this.#assertMutable();
    this.dependentArtifactAdmissions.push(options.maxOperations);
    const value = await operation(new InMemoryCompoundArtifactStaging(this));
    if (options.retain !== undefined) {
      this.dependentArtifactRetentions.push([...options.retain(value)]);
    }
    return value;
  }

  override stagePage(
    _source?: Uint8Array,
    _options?: StagePageOptions,
  ): Promise<string> {
    this.#assertMutable();
    const handle = `test:workspace-page:${String(this.#nextArtifact)}`;
    this.#nextArtifact += 1;
    return Promise.resolve(handle);
  }

  override stageOrderedBundle(
    _members: Iterable<[path: string, handle: string]> = [],
    _options: StageOrderedBundleOptions = {},
  ): Promise<BundleHandle> {
    this.#assertMutable();
    const handle = new BundleHandle(`test:workspace-bundle:${String(this.#nextArtifact)}`);
    this.#nextArtifact += 1;
    return Promise.resolve(handle);
  }

  override release(): Promise<void> {
    this.released = true;
    return Promise.resolve();
  }

  override promote(request: PromoteMaterializationRequest): Promise<MaterializationHandle> {
    this.#assertMutable();
    return this.#promoteMaterialization(request);
  }

  #assertMutable(): void {
    if (this.released) {
      throw new Error('In-memory materialization workspace is released');
    }
  }
}

class InMemoryCompoundArtifactStaging extends ArtifactStagingPort {
  readonly #workspace: InMemoryMaterializationWorkspace;

  constructor(workspace: InMemoryMaterializationWorkspace) {
    super();
    this.#workspace = workspace;
  }

  override stagePage(source: Uint8Array, options: StagePageOptions): Promise<string> {
    return this.#workspace.stagePage(source, options);
  }

  override stageOrderedBundle(
    members: Iterable<[path: string, handle: string]>,
    options: StageOrderedBundleOptions = {},
  ): Promise<BundleHandle> {
    return this.#workspace.stageOrderedBundle(members, options);
  }
}

export class InMemoryMaterializationAcquisition implements MaterializationAcquisition {
  readonly materialization: MaterializationHandle;
  readonly acquiredAt = '1970-01-01T00:00:00.000Z';
  releaseCalls = 0;
  released = false;

  constructor(materialization: MaterializationHandle) {
    this.materialization = materialization;
  }

  release(): Promise<void> {
    this.releaseCalls += 1;
    this.released = true;
    return Promise.resolve();
  }
}

/** Behavioral retained-materialization store for controller tests. */
export default class InMemoryMaterializationStore extends MaterializationStorePort {
  readonly acquisitions: InMemoryMaterializationAcquisition[] = [];
  readonly exactLookups: MaterializationCoordinate[] = [];
  readonly retainedRequests: RetainMaterializationRequest[] = [];
  readonly workspaces: InMemoryMaterializationWorkspace[] = [];
  readonly #handles = new Map<string, MaterializationHandle>();
  readonly #replayBases = new Map<string, Uint8Array>();
  #nextHandle = 1;

  override openWorkspace(
    coordinate: MaterializationCoordinate,
  ): Promise<MaterializationWorkspacePort> {
    const workspace = new InMemoryMaterializationWorkspace(async (request) => {
      if (!request.coordinate.equals(coordinate)) {
        throw new Error('Workspace promotion coordinate mismatch');
      }
      return await this.retain(request);
    });
    this.workspaces.push(workspace);
    return Promise.resolve(workspace);
  }

  override retain(request: RetainMaterializationRequest): Promise<MaterializationHandle> {
    this.retainedRequests.push(request);
    const bundle = new BundleHandle(`test:materialization:${this.#nextHandle}`);
    this.#nextHandle += 1;
    const handle = new MaterializationHandle({
      laneName: 'test-lane',
      bundle,
      coordinate: request.coordinate,
      roots: request.roots,
      stateHash: request.stateHash,
      holdsOwnedFacts: MaterializationOwnedReferenceMark.forRetention(request).holdsOwnedFacts,
      retention: retentionWitness(bundle),
    });
    this.#handles.set(coordinateKey(request.coordinate), handle);
    if (request.replayBasis !== undefined) {
      this.#replayBases.set(
        bundle.toString(),
        encodeWarpFullState(request.replayBasis, defaultCodec),
      );
    }
    return Promise.resolve(handle);
  }

  override acquireExact(
    coordinate: MaterializationCoordinate,
  ): Promise<MaterializationAcquisition | null> {
    this.exactLookups.push(coordinate);
    const handle = this.#handles.get(coordinateKey(coordinate));
    if (handle === undefined) {
      return Promise.resolve(null);
    }
    const acquisition = new InMemoryMaterializationAcquisition(handle);
    this.acquisitions.push(acquisition);
    return Promise.resolve(acquisition);
  }

  override loadReplayBasis(materialization: MaterializationHandle): Promise<WarpState | null> {
    const bytes = this.#replayBases.get(materialization.bundle.toString());
    return Promise.resolve(bytes === undefined
      ? null
      : decodeCanonicalWarpFullState(bytes, defaultCodec));
  }
}

function coordinateKey(coordinate: MaterializationCoordinate): string {
  return JSON.stringify({
    ceiling: coordinate.ceiling,
    frontier: coordinate.frontierEntries,
  });
}

function retentionWitness(handle: BundleHandle): StorageRetentionWitness {
  return new StorageRetentionWitness({
    handle,
    policy: 'evictable',
    reachability: 'anchored',
    root: new StorageRetentionRoot({
      kind: 'cache-set',
      namespace: 'test/materializations',
      locator: 'test/materializations',
      generation: 'test-generation',
      path: handle.toString(),
    }),
    observedAt: '1970-01-01T00:00:00.000Z',
  });
}

export function workspaceRetentionWitness(
  handle: BundleHandle,
  options: {
    readonly namespace?: string;
    readonly generation?: string;
  } = {},
): StorageRetentionWitness {
  const namespace = options.namespace ?? 'test/materializations';
  return new StorageRetentionWitness({
    handle,
    policy: 'evictable',
    reachability: 'anchored',
    root: new StorageRetentionRoot({
      kind: 'root-set',
      namespace,
      locator: namespace,
      generation: options.generation ?? 'test-workspace-generation',
      path: handle.toString(),
    }),
    observedAt: '1970-01-01T00:00:00.000Z',
  });
}
