import OpticObservation from '../domain/api/OpticObservation.ts';
import WarpReadRequest from '../domain/api/WarpReadRequest.ts';
import type AssetStoragePort from '../ports/AssetStoragePort.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';
import CapturedContentExecution from './CapturedContentExecution.ts';

/** Owns active captured-content reads until their iterators release storage. */
export default class ObservedContentStreams {
  readonly #active = new Set<OpticObservation<Uint8Array>>();
  readonly #storage: AssetStoragePort;
  readonly #access: WarpAccessPort;
  #closed = false;

  constructor(storage: AssetStoragePort, access: WarpAccessPort) {
    this.#storage = storage;
    this.#access = access;
  }

  open(metadata: WarpReadRequest, handle: string): OpticObservation<Uint8Array> {
    const request = new WarpReadRequest({ ...metadata, question: 'content.open/v1', contentId: handle });
    const start = (): boolean => {
      if (this.#closed) { return false; }
      this.#active.add(stream);
      return true;
    };
    const execution = new CapturedContentExecution({ request, handle, start }, this.#access, this.#storage);
    const stream = new OpticObservation<Uint8Array>(execution, () => this.#active.delete(stream));
    return stream;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#active].map(stream => stream.cancel()));
  }
}
