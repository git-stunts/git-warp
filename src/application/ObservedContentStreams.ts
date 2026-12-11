import type LoggerPort from '../ports/LoggerPort.ts';
import { completeConcurrentCleanup } from '../domain/utils/OperationCleanup.ts';
import nullLogger from '../domain/utils/nullLogger.ts';
import OpticObservation from '../domain/api/OpticObservation.ts';
import WarpReadRequest from '../domain/api/WarpReadRequest.ts';
import type AssetStoragePort from '../ports/AssetStoragePort.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';
import CapturedContentExecution from '../domain/services/read/CapturedContentExecution.ts';

/** Owns active captured-content reads until their iterators release storage. */
export default class ObservedContentStreams {
  readonly #active = new Set<OpticObservation<Uint8Array>>();
  readonly #logger: LoggerPort;
  readonly #storage: AssetStoragePort;
  readonly #access: WarpAccessPort;
  #closed = false;

  constructor(storage: AssetStoragePort, access: WarpAccessPort, logger: LoggerPort = nullLogger) {
    this.#logger = logger;
    this.#storage = storage;
    this.#access = access;
  }

  open(metadata: WarpReadRequest, handle: string): OpticObservation<Uint8Array> {
    const request = new WarpReadRequest({ ...metadata, retention: null, question: 'content.open/v1', contentId: handle });
    const execution = new CapturedContentExecution({
      request, handle, start: start.bind(this), logger: this.#logger,
    }, this.#access, this.#storage);
    const stream = new OpticObservation<Uint8Array>(execution, () => this.#active.delete(stream));
    function start(this: ObservedContentStreams): boolean {
      if (this.#closed) { return false; }
      this.#active.add(stream);
      return true;
    }
    return stream;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await completeConcurrentCleanup([...this.#active].map(stream => async () => { await stream.cancel(); }), 'Captured content streams failed to close');
  }
}
