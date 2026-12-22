import SyncHttpClientPort, {
  type SyncHttpClientRequest,
  type SyncHttpClientResult,
} from '../../src/ports/SyncHttpClientPort.ts';

const EMPTY_SUCCESS: SyncHttpClientResult = Object.freeze({
  kind: 'success',
  status: 200,
  response: { type: 'sync-response', frontier: {}, patches: [] },
});

/** Answers every exchange with an empty sync response and records each request. */
export default class RecordingSyncHttpClient extends SyncHttpClientPort {
  readonly requests: SyncHttpClientRequest[] = [];

  override exchange(request: SyncHttpClientRequest): Promise<SyncHttpClientResult> {
    this.requests.push(request);
    return Promise.resolve(EMPTY_SUCCESS);
  }
}
