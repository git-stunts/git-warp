import SyncHttpClientPort, {
  type SyncHttpClientRequest,
  type SyncHttpClientResult,
  type SyncHttpClientTelemetry,
} from '../ports/SyncHttpClientPort.ts';

/** Sync HTTP client that loads its implementation on the first exchange, and only once (#1270). */
export default class LazySyncHttpClient extends SyncHttpClientPort {
  readonly #load: () => Promise<SyncHttpClientPort>;
  #client: Promise<SyncHttpClientPort> | null = null;

  constructor(load: () => Promise<SyncHttpClientPort>) {
    super();
    this.#load = load;
  }

  override async exchange(
    request: SyncHttpClientRequest,
    telemetry: SyncHttpClientTelemetry,
  ): Promise<SyncHttpClientResult> {
    this.#client ??= this.#load();
    const client = await this.#client;
    return await client.exchange(request, telemetry);
  }
}
