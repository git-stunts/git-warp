import Strand from './Strand.ts';
import { bindStrandIssuer } from './WarpStrandRuntime.ts';
import { assertWriterIdentity } from '../domain/api/assertIdentity.ts';
import type { ContentMetadataInput } from '../domain/api/ContentMetadataInput.ts';
import type { WriteIntentInput } from '../domain/api/IntentSequence.ts';
import ObserverIdentity from '../domain/api/ObserverIdentity.ts';
import type OpticObservation from '../domain/api/OpticObservation.ts';
import { OPEN_WARP_IDENTITY_FAILURE } from '../domain/api/OpenWarpIdentityFailure.ts';
import ReplicaIdentity from '../domain/api/ReplicaIdentity.ts';
import type StagedContent from '../domain/api/StagedContent.ts';
import type WarpAccessDenied from '../domain/api/WarpAccessDenied.ts';
import WarpError from '../domain/errors/WarpError.ts';
import type { default as ConeReadExecutor, ConeReadRequest } from '../domain/services/read/ConeReadExecutor.ts';
import { completeConcurrentCleanup, completeWithCleanup } from '../domain/utils/OperationCleanup.ts';
import { textEncode } from '../domain/utils/bytes.ts';
import WarpAccessPort from '../ports/WarpAccessPort.ts';
import AuthoredWarp from './AuthoredWarp.ts';
import ObservedWarp from './ObservedWarp.ts';
import { bindObservedRead } from './ObservedReadRuntime.ts';
import WarpAddress from './WarpAddress.ts';
import type { WarpLocalOptions } from './WarpLocalOptions.ts';
import { openLocalWarp } from './openLocalWarp.ts';
import { readWarpOpenOptions, type WarpOpenOptions } from './WarpOpenOptions.ts';
import { composeWarpWrites, type WarpWrites } from './WarpWriteComposition.ts';

/**
 * One opened graph (#1051, #1052). Opening grants nothing: the injected access boundary
 * decides each operation. Writes on one Warp run one at a time, so a writer's
 * predecessor cannot move under a write this handle itself queued; reads run
 * concurrently and are tracked so `close()` stops and waits for both.
 */
export default class Warp {
  readonly #writes: WarpWrites;
  readonly #strands = new Map<string, ConeReadExecutor>();
  #tail: Promise<void> = Promise.resolve();
  #closing: Promise<void> | null = null;
  readonly #observations = new Set<OpticObservation>();
  readonly #starting = new Set<Promise<OpticObservation>>();

  private constructor(writes: WarpWrites) {
    this.#writes = writes;
    bindStrandIssuer(this, strandId => this.#strand(strandId));
  }

  #strand(strandId: string): Strand {
    if (this.#closing !== null) { throw new WarpError('This Warp is closed', 'E_WARP_CLOSED'); }
    return new Strand(strandId, request => {
      let reader = this.#strands.get(request.strandId);
      if (reader === undefined) {
        if (this.#closing !== null) { throw new WarpError('This Warp is closed', 'E_WARP_CLOSED'); }
        reader = this.#writes.strandReads(request.strandId);
        this.#strands.set(request.strandId, reader);
      }
      return this.#tracked(request, reader);
    });
  }

  /**
   * Opens the repository and changes nothing in it (#1078), so a deny-all access port
   * opens. A repository this process cannot write to is not tested. The write path (the cone, custody, the retention policy and the
   * sweep of unfinished attempts) opens on the first granted write or reconcile. While it
   * cannot open, each granted write or reconcile rejects and the next one tries again. A
   * writer's host opens on its first granted write or stage. The sweep is graph-wide
   * housekeeping: under any writer's grant it abandons only attempts older than the grace
   * period. An optional `logger` hears runtime warnings, such as a removal under the `warn`
   * policy; its failures are ignored. Without one, nothing is printed.
   */
  static async open(address: WarpAddress, access: WarpAccessPort, options: WarpOpenOptions = {}): Promise<Warp> {
    if (!(address instanceof WarpAddress)) {
      throw new WarpError('Warp.open requires a WarpAddress', 'E_WARP_OPEN_ADDRESS');
    }
    if (!(access instanceof WarpAccessPort)) {
      throw new WarpError('Warp.open requires a WarpAccessPort; there is no implicit access', 'E_WARP_OPEN_ACCESS');
    }
    const parsed = readWarpOpenOptions(options);
    return new Warp(await composeWarpWrites({ address, access, logger: parsed.logger, replicaIsolation: parsed.replicaIsolation }));
  }

  /**
   * Opens a local Git graph with explicit local OS-process authority (#1454).
   * Never use this as a server-side or multi-tenant trust boundary; use `Warp.open` with
   * an explicit `WarpAccessPort` there.
   */
  static async openLocal(graph: string, options: WarpLocalOptions = {}): Promise<Warp> {
    return new Warp(await openLocalWarp(graph, options));
  }

  /** This Warp as one observer sees it. Each read asks the access boundary, which is what authenticates. */
  forObserver(observer: ObserverIdentity): ObservedWarp {
    if (this.#closing !== null) {
      throw new WarpError('This Warp is closed', 'E_WARP_CLOSED');
    }
    if (!(observer instanceof ObserverIdentity)) {
      throw new WarpError('forObserver requires an ObserverIdentity', 'E_WARP_OBSERVER');
    }
    const view = new ObservedWarp(observer);
    bindObservedRead(view, async (request) => await this.#tracked(request));
    return view;
  }

  as(writer: string): AuthoredWarp {
    if (this.#closing !== null) {
      throw new WarpError('This Warp is closed', 'E_WARP_CLOSED');
    }
    if (this.#writes.replicaIsolation) {
      ReplicaIdentity.validateActor(writer);
    } else {
      assertWriterIdentity(writer, 'writer', OPEN_WARP_IDENTITY_FAILURE);
    }
    return new AuthoredWarp(writer, {
      execute: async (name: string, input: WriteIntentInput) => await this.#queued(async () => await this.#writes.executor.execute(name, input)),
      reconcile: async (name: string, attempt: string) => await this.#queued(async () => await this.#writes.executor.reconcile(name, attempt)),
      attempts: async (name: string) => await this.#queued(async () => await this.#writes.executor.attempts(name)),
      stage: async (name: string, staged: { readonly content: string; readonly metadata: ContentMetadataInput | undefined }) => await this.#queued(async () => await this.#staged(name, staged)),
    });
  }

  /** Mints a unique opaque node identifier from this Warp's injected RandomPort, optionally prefixed as `<prefix>:<token>` (#1450). */
  id(prefix?: string): string {
    if (this.#closing !== null) {
      throw new WarpError('This Warp is closed', 'E_WARP_CLOSED');
    }
    return this.#writes.mintId(prefix);
  }

  /** Stops admitting operations, waits for those underway, and releases local resources. Published history and retained evidence stay. */
  close(): Promise<void> {
    this.#closing ??= this.#stopAll();
    return this.#closing;
  }

  /** Async-disposable alias for `close()`. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  async #stopAll(): Promise<void> {
    const readers = [this.#writes.reads, ...this.#strands.values()];
    for (const reader of readers) { reader.close(); }
    await completeWithCleanup(
      () => completeConcurrentCleanup([
        () => this.#writes.closeStreams(),
        ...[...this.#observations].map(observation => async () => { await observation.cancel(); }),
        async () => { await Promise.allSettled([...this.#starting]); },
        () => this.#tail,
      ], 'Warp operations failed to stop'),
      () => completeWithCleanup(
        () => completeConcurrentCleanup(readers.map(reader => () => reader.releasePins()), 'Inventory pins failed to release'),
        () => this.#writes.close(),
        'Read pins and storage failed to close',
      ),
      'Warp shutdown and storage release both failed',
    );
  }

  /** A read isn't queued behind writes, but `close` stops it and waits for it. */
  async #tracked(request: ConeReadRequest, reader = this.#writes.reads): Promise<OpticObservation> {
    const afterClose = this.#afterClose(request, reader);
    if (afterClose !== null) {
      return await afterClose;
    }
    const starting = this.#startObservation(request, reader);
    this.#starting.add(starting);
    try {
      return await starting;
    } finally {
      this.#starting.delete(starting);
    }
  }

  /** Finish startup cancellation before shutdown releases the remaining pins and storage. */
  async #startObservation(request: ConeReadRequest, reader: ConeReadExecutor): Promise<OpticObservation> {
    let tracked: OpticObservation | null = null;
    let settled = false;
    const observation = await reader.read({
      ...request,
      onSettled: () => {
        settled = true;
        if (tracked !== null) {
          this.#observations.delete(tracked);
        }
      },
    });
    tracked = observation;
    this.#retainUnsettled(observation, settled);
    if (this.#closing !== null) {
      await observation.cancel();
    }
    return observation;
  }

  /**
   * Null while the Warp is open. Once it is closing, a new read throws; a resume reaches the
   * read executor, whose closed sessions refuse it without reading anything.
   */
  #afterClose(request: ConeReadRequest, reader: ConeReadExecutor): Promise<OpticObservation> | null {
    if (this.#closing === null) {
      return null;
    }
    if ((request.continuation ?? null) === null) {
      throw new WarpError('This Warp is closed', 'E_WARP_CLOSED');
    }
    return reader.read(request);
  }

  #retainUnsettled(observation: OpticObservation, settled: boolean): void {
    if (!settled) {
      this.#observations.add(observation);
    }
  }

  async #staged(writer: string, staged: { readonly content: string; readonly metadata: ContentMetadataInput | undefined }): Promise<StagedContent | WarpAccessDenied> {
    const denied = await this.#writes.executor.authorizeStage(writer, textEncode(staged.content).length);
    return denied ?? await this.#writes.stage(writer, staged);
  }

  async #queued<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#closing !== null) {
      throw new WarpError('This Warp is closed', 'E_WARP_CLOSED');
    }
    const run = this.#tail.then(operation);
    this.#tail = run.then(() => undefined, () => undefined);
    return await run;
  }
}
