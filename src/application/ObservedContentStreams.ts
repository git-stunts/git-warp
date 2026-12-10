import WarpAccessDenied from '../domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../domain/api/WarpReadGrant.ts';
import WarpReadRequest from '../domain/api/WarpReadRequest.ts';
import OpticError from '../domain/errors/OpticError.ts';
import AssetHandle from '../domain/storage/AssetHandle.ts';
import type AssetStoragePort from '../ports/AssetStoragePort.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';
import RuntimeActivity from './RuntimeActivity.ts';

/** Holds the storage lease across authorization and consumption of the captured asset. */
export default class ObservedContentStreams {
  readonly #activity = new RuntimeActivity();
  readonly #storage: AssetStoragePort;
  readonly #access: WarpAccessPort;

  constructor(storage: AssetStoragePort, access: WarpAccessPort) {
    this.#storage = storage;
    this.#access = access;
  }

  async *open(metadata: WarpReadRequest, handle: string): AsyncGenerator<Uint8Array, void, undefined> {
    const lease = this.#activity.acquire();
    try {
      const request = new WarpReadRequest({ ...metadata, question: 'content.open/v1', contentId: handle });
      const grant = await this.#grant(request);
      let remaining = Math.min(grant.budget.bytes, metadata.budget?.bytes ?? grant.budget.bytes);
      for await (const chunk of this.#storage.open(new AssetHandle(handle))) {
        if (chunk.byteLength > remaining) { throw new OpticError('Content stream byte budget exhausted'); }
        remaining -= chunk.byteLength;
        yield chunk;
      }
    } finally {
      lease.release();
    }
  }

  async #grant(request: WarpReadRequest): Promise<WarpReadGrant> {
    const grant = await this.#access.authorizeRead(request);
    if (!(grant instanceof WarpReadGrant)) {
      throw new OpticError(grant instanceof WarpAccessDenied ? grant.cause : 'Content stream access refused');
    }
    return grant;
  }

  close(): Promise<void> { return this.#activity.close(() => Promise.resolve()); }
}
