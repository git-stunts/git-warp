import type LoggerPort from '../ports/LoggerPort.ts';
import reportUnseenReadDefect from '../domain/services/read/reportUnseenReadDefect.ts';
import PersistenceError from '../domain/errors/PersistenceError.ts';
import type { OpticExecution } from '../domain/api/OpticObservation.ts';
import type OpticReceipt from '../domain/api/OpticReceipt.ts';
import WarpAccessDenied from '../domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../domain/api/WarpReadRequest.ts';
import EncryptionError from '../domain/errors/EncryptionError.ts';
import ObservationReceipts from '../domain/services/read/ObservationReceipts.ts';
import AssetHandle from '../domain/storage/AssetHandle.ts';
import type AssetStoragePort from '../ports/AssetStoragePort.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';

/** Authorizes one captured identity and accounts for the chunks emitted by this open. */
export default class CapturedContentExecution implements OpticExecution<Uint8Array> {
  readonly #request: WarpReadRequest;
  readonly #receipts: ObservationReceipts;
  readonly #handle: AssetHandle;
  readonly #logger: LoggerPort;
  readonly #access: WarpAccessPort;
  readonly #storage: AssetStoragePort;
  readonly #start: () => boolean;
  #bytes = 0;

  constructor({ request, handle, start, logger }: { request: WarpReadRequest; handle: string; start: () => boolean; logger: LoggerPort }, access: WarpAccessPort, storage: AssetStoragePort) {
    this.#logger = logger;
    this.#start = start;
    this.#request = request;
    this.#receipts = new ObservationReceipts(request);
    this.#handle = new AssetHandle(handle);
    this.#access = access;
    this.#storage = storage;
  }

  async *readings(cancelled: () => boolean): AsyncGenerator<Uint8Array, OpticReceipt, undefined> {
    if (!this.#start()) { return this.#receipts.refused('warp-closed'); }
    const grant = await this.#access.authorizeRead(this.#request);
    if (!(grant instanceof WarpReadGrant)) {
      const cause = grant instanceof WarpAccessDenied ? grant.cause : 'the access boundary gave no grant';
      return this.#receipts.refused(`access-denied: ${cause}`);
    }
    if (cancelled()) { return this.cancelled(); }
    return yield* this.#consume(this.#limit(grant), cancelled);
  }

  async *#consume(limit: number, cancelled: () => boolean): AsyncGenerator<Uint8Array, OpticReceipt, undefined> {
    try {
      return yield* this.#chunks(limit, cancelled);
    } catch (error) {
      if (error instanceof PersistenceError || error instanceof EncryptionError) { return this.failed('content-unavailable'); }
      throw error;
    }
  }

  async *#chunks(limit: number, cancelled: () => boolean): AsyncGenerator<Uint8Array, OpticReceipt, undefined> {
    for await (const chunk of this.#storage.open(this.#handle)) {
      if (cancelled()) { return this.cancelled(); }
      if (chunk.byteLength > limit - this.#bytes) { return this.#receipts.exhausted(0, undefined, this.#bytes); }
      yield chunk;
    }
    return this.#receipts.completed(0, { bytes: this.#bytes });
  }

  #limit(grant: WarpReadGrant): number {
    return Math.min(grant.budget.bytes, this.#request.budget?.bytes ?? grant.budget.bytes);
  }

  reportDefect(error: Error): void { reportUnseenReadDefect(this.#logger, this.#request, error); }

  delivered(chunk: Uint8Array): void { this.#bytes += chunk.byteLength; }

  cancelled(): OpticReceipt { return this.#receipts.cancelled(0, { bytes: this.#bytes }); }
  failed(cause: string): OpticReceipt { return this.#receipts.failed(cause, { bytes: this.#bytes }); }
}

