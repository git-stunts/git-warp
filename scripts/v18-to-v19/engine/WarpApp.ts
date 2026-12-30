import WarpCore from './WarpCore.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';

import type { Aperture } from '../../../src/domain/types/Aperture.ts';
import type {
  ObserverOptions,
  WorldlineOptions,
  TranslationCostResult,
} from '../../../src/domain/capabilities/QueryCapability.ts';
import type {
  SyncWithOptions,
  SyncWithResult,
} from '../../../src/domain/capabilities/SyncCapability.ts';
import type {
  SubscribeOptions,
  SubscriptionHandle,
  WatchOptions,
} from '../../../src/domain/capabilities/SubscriptionCapability.ts';
import type Observer from '../../../src/domain/services/query/Observer.ts';
import type ProjectionHandle from '../../../src/domain/services/ProjectionHandle.ts';
import type { Writer } from '../../../src/domain/warp/Writer.ts';
import type { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';

type ContentMeta = Awaited<ReturnType<WarpCore['getContentMeta']>>;
type PatchBuild = (patch: PatchBuilder) => void | Promise<void>;
type AppSurface = {
  graphName: string;
  writerId: string;
  writer(writerId?: string): Promise<Writer>;
  createPatch(): Promise<PatchBuilder>;
  patch(build: PatchBuild): Promise<string>;
  patchMany(...builds: PatchBuild[]): Promise<string[]>;
  syncWith(remote: string | AppSurface, options?: SyncWithOptions): Promise<SyncWithResult>;
  worldline(options?: WorldlineOptions): ProjectionHandle;
  observer(
    nameOrConfig: string | Aperture,
    configOrOptions?: Aperture | ObserverOptions,
    options?: ObserverOptions,
  ): Promise<Observer>;
  translationCost(configA: Aperture, configB: Aperture): Promise<TranslationCostResult>;
  subscribe(options: SubscribeOptions): SubscriptionHandle;
  watch(pattern: string | string[], options: WatchOptions): SubscriptionHandle;
  getContentStream(nodeId: string): Promise<AsyncIterable<Uint8Array> | null>;
  getContentHandle(nodeId: string): Promise<string | null>;
  getContentMeta(nodeId: string): Promise<ContentMeta>;
  getEdgeContentStream(from: string, to: string, label: string): Promise<AsyncIterable<Uint8Array> | null>;
  getEdgeContentHandle(from: string, to: string, label: string): Promise<string | null>;
  getEdgeContentMeta(from: string, to: string, label: string): Promise<ContentMeta>;
};

type UnwrappedSyncRemote = string | AppSurface;

const APP_SURFACE_METHOD_NAMES = Object.freeze([
  'writer',
  'createPatch',
  'patch',
  'patchMany',
  'syncWith',
  'worldline',
  'observer',
  'translationCost',
  'subscribe',
  'watch',
]);

function hasFunction(value: object, name: string): boolean {
  return typeof Reflect.get(value, name) === 'function';
}

function hasString(value: object, name: string): boolean {
  return typeof Reflect.get(value, name) === 'string';
}

function isAppSurface(value: object): value is AppSurface {
  return (
    hasString(value, 'graphName') &&
    hasString(value, 'writerId') &&
    APP_SURFACE_METHOD_NAMES.every((name) => hasFunction(value, name))
  );
}

function requireAppSurface(core: WarpCore, code: string): AppSurface {
  if (isAppSurface(core)) {
    return core;
  }

  throw new WarpError('WarpApp requires a capability-backed WarpCore surface', code);
}

/**
 * Legacy curated WARP application surface.
 *
 * `WarpApp` remains only for compatibility with existing application builders
 * and agentic CLI usage.
 *
 * @deprecated Use the root intent/timeline/reading/receipt API for new
 * application workflows. `WarpApp` is a migration-only compatibility facade.
 */
export default class WarpApp {
  private readonly _core: WarpCore;

  constructor(core: WarpCore) {
    this._core = core;
  }

  static async open(options: Parameters<typeof WarpCore.open>[0]): Promise<WarpApp> {
    return new WarpApp(await WarpCore.open(options));
  }

  get graphName(): string {
    return this._surface().graphName;
  }

  get writerId(): string {
    return this._surface().writerId;
  }

  core(): WarpCore {
    return this._core;
  }

  _surface(): AppSurface {
    return requireAppSurface(this._core, 'E_WARP_APP_SURFACE');
  }

  async writer(writerId?: string): Promise<Writer> {
    return await this._surface().writer(writerId);
  }

  async createPatch(): Promise<PatchBuilder> {
    return await this._surface().createPatch();
  }

  async patch(
    build: PatchBuild,
  ): Promise<string> {
    return await this._surface().patch(build);
  }

  async patchMany(
    ...builds: PatchBuild[]
  ): Promise<string[]> {
    return await this._surface().patchMany(...builds);
  }

  async syncWith(
    remote: string | WarpApp | WarpCore,
    options?: SyncWithOptions,
  ): Promise<SyncWithResult> {
    return await this._surface().syncWith(unwrapSyncRemote(remote), options);
  }

  worldline(options?: WorldlineOptions): ProjectionHandle {
    return this._surface().worldline(options);
  }

  async observer(config: Aperture, options?: ObserverOptions): Promise<Observer>;
  async observer(name: string, config: Aperture, options?: ObserverOptions): Promise<Observer>;
  async observer(
    nameOrConfig: string | Aperture,
    configOrOptions?: Aperture | ObserverOptions,
    maybeOptions?: ObserverOptions,
  ): Promise<Observer> {
    if (typeof nameOrConfig === 'string') {
      return await this._surface().observer(nameOrConfig, configOrOptions, maybeOptions);
    }

    return await this._surface().observer(nameOrConfig, configOrOptions);
  }

  async translationCost(
    configA: Aperture,
    configB: Aperture,
  ): Promise<TranslationCostResult> {
    return await this._surface().translationCost(configA, configB);
  }

  subscribe(options: SubscribeOptions): SubscriptionHandle {
    return this._surface().subscribe(options);
  }

  watch(pattern: string | string[], options: WatchOptions): SubscriptionHandle {
    return this._surface().watch(pattern, options);
  }

  async getContentStream(nodeId: string): Promise<AsyncIterable<Uint8Array> | null> {
    return await this._surface().getContentStream(nodeId);
  }

  async getContentHandle(nodeId: string): Promise<string | null> {
    return await this._surface().getContentHandle(nodeId);
  }

  async getContentMeta(nodeId: string): Promise<ContentMeta> {
    return await this._surface().getContentMeta(nodeId);
  }

  async getEdgeContentStream(from: string, to: string, label: string): Promise<AsyncIterable<Uint8Array> | null> {
    return await this._surface().getEdgeContentStream(from, to, label);
  }

  async getEdgeContentHandle(from: string, to: string, label: string): Promise<string | null> {
    return await this._surface().getEdgeContentHandle(from, to, label);
  }

  async getEdgeContentMeta(from: string, to: string, label: string): Promise<ContentMeta> {
    return await this._surface().getEdgeContentMeta(from, to, label);
  }

  async createStrand(options?: Parameters<WarpCore['createStrand']>[0]): Promise<Awaited<ReturnType<WarpCore['createStrand']>>> {
    return await this.core().createStrand(options);
  }

  async getStrand(strandId: string): Promise<Awaited<ReturnType<WarpCore['getStrand']>>> {
    return await this.core().getStrand(strandId);
  }

  async listStrands(): Promise<Awaited<ReturnType<WarpCore['listStrands']>>> {
    return await this.core().listStrands();
  }

  async braidStrand(
    strandId: string,
    options?: Parameters<WarpCore['braidStrand']>[1],
  ): Promise<Awaited<ReturnType<WarpCore['braidStrand']>>> {
    return await this.core().braidStrand(strandId, options);
  }

  async renameStrand(strandId: string, name: string): Promise<Awaited<ReturnType<WarpCore['renameStrand']>>> {
    return await this.core().renameStrand(strandId, name);
  }

  async dropStrand(strandId: string): Promise<Awaited<ReturnType<WarpCore['dropStrand']>>> {
    return await this.core().dropStrand(strandId);
  }

  async createStrandPatch(strandId: string): Promise<Awaited<ReturnType<WarpCore['createStrandPatch']>>> {
    return await this.core().createStrandPatch(strandId);
  }

  async patchStrand(
    strandId: string,
    build: Parameters<WarpCore['patchStrand']>[1],
  ): Promise<Awaited<ReturnType<WarpCore['patchStrand']>>> {
    return await this.core().patchStrand(strandId, build);
  }

  async queueStrandIntent(
    strandId: string,
    build: Parameters<WarpCore['queueStrandIntent']>[1],
  ): Promise<Awaited<ReturnType<WarpCore['queueStrandIntent']>>> {
    return await this.core().queueStrandIntent(strandId, build);
  }

  async listStrandIntents(
    strandId: string,
  ): Promise<Awaited<ReturnType<WarpCore['listStrandIntents']>>> {
    return await this.core().listStrandIntents(strandId);
  }

  async tickStrand(strandId: string): Promise<Awaited<ReturnType<WarpCore['tickStrand']>>> {
    return await this.core().tickStrand(strandId);
  }
}

function unwrapSyncRemote(remote: string | WarpApp | WarpCore): UnwrappedSyncRemote {
  if (typeof remote === 'string') {
    return remote;
  }

  if (remote instanceof WarpApp) {
    return remote._surface();
  }

  if (isAppSurface(remote)) {
    return remote;
  }

  throw new WarpError('WarpApp sync requires a capability-backed WarpCore peer', 'E_WARP_APP_SYNC_REMOTE');
}
