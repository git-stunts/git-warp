import { describe, it, expect } from 'vitest';
import HttpSyncServer from '../../../../src/domain/services/sync/HttpSyncServer.ts';
import { signSyncRequest } from '../../../../src/domain/services/sync/SyncAuthService.ts';
import SyncSecret from '../../../../src/domain/services/sync/SyncSecret.ts';
import type { SyncRequest, SyncResponse } from '../../../../src/domain/services/sync/SyncProtocol.ts';
import type {
  SyncReplayReservation,
  SyncReplayReservationRequest,
} from '../../../../src/ports/SyncReplayProtectionPort.ts';
import type { HttpResponse } from '../../../../src/ports/HttpServerPort.ts';
import defaultCrypto from '../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import InMemorySyncReplayProtection from '../../../helpers/InMemorySyncReplayProtection.ts';
import ManualClock from '../../../helpers/ManualClock.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';
import { MemoryHttpPort, SyncInbox } from '../../../helpers/SyncHttpFixture.ts';

const SECRET = SyncSecret.fromString('nonce-admission-secret');
const BODY = new TextEncoder().encode('{"type":"sync-request","frontier":{}}');
const CAPACITY = 8;

/** The replay store, with a record of every reservation and its verdict. */
class RecordingReplayProtection extends InMemorySyncReplayProtection {
  readonly reservations: { readonly nonce: string; readonly admitted: boolean }[] = [];

  override async reserve(request: SyncReplayReservationRequest): Promise<SyncReplayReservation> {
    const reservation = await super.reserve(request);
    this.reservations.push({ nonce: request.nonce, admitted: reservation.admitted });
    return reservation;
  }
}

/** Holds the first response, so its client can give up while the server still works. */
class HeldFirstInbox extends SyncInbox {
  private _release: () => void = () => {};
  private _enter: () => void = () => {};
  private readonly _held = new Promise<void>((resolve) => { this._release = resolve; });
  /** Resolves when the first request reaches graph sync, after its nonce is reserved. */
  readonly entered = new Promise<void>((resolve) => { this._enter = resolve; });

  override async processSyncRequest(request: SyncRequest): Promise<SyncResponse> {
    const response = await super.processSyncRequest(request);
    if (this.requests.length === 1) {
      this._enter();
      await this._held;
    }
    return response;
  }

  release(): void {
    this._release();
  }
}

async function boot(graph: SyncInbox, capacity: number) {
  const clock = new ManualClock();
  const random = new SequenceRandomPort();
  const http = new MemoryHttpPort();
  const replay = new RecordingReplayProtection(clock.read);
  const server = new HttpSyncServer({ httpPort: http, graph, clock,
    auth: { keys: { default: SECRET }, crypto: defaultCrypto, clock, replayProtection: replay,
      rateLimit: { capacity, refillTokensPerSecond: 1, clock: clock.read } } });
  await server.listen(9999);
  const sign = async () => await signSyncRequest(
    { method: 'POST', path: '/sync', contentType: 'application/json', body: BODY, secret: SECRET, keyId: 'default' },
    { crypto: defaultCrypto, random, clock },
  );
  return { http, replay, sign };
}

function outcome(response: HttpResponse): string {
  return response.status === 200 ? '200' : `${response.status} ${String(response.body)}`;
}

describe('HttpSyncServer nonce admission', () => {
  it('interrupted request: refuses the same signed headers and admits a re-signed retry', async () => {
    const graph = new HeldFirstInbox();
    const { http, replay, sign } = await boot(graph, CAPACITY);
    const headers = await sign();
    const abandoned = http.request(headers);
    await graph.entered;

    expect(outcome(await http.request(headers))).toBe('403 {"error":"REPLAY"}');

    const resigned = await sign();
    expect(resigned['x-warp-nonce']).not.toBe(headers['x-warp-nonce']);
    expect(outcome(await http.request(resigned))).toBe('200');
    expect(graph.requests).toHaveLength(2);
    expect(replay.reservations).toEqual([
      { nonce: headers['x-warp-nonce'], admitted: true },
      { nonce: headers['x-warp-nonce'], admitted: false },
      { nonce: resigned['x-warp-nonce'], admitted: true },
    ]);

    graph.release();
    await abandoned;
  });

  it.each([
    { requests: CAPACITY, admitted: CAPACITY, limited: 0 },
    { requests: CAPACITY + 1, admitted: CAPACITY, limited: 1 },
  ])(
    'bounded concurrent requests: $requests distinct nonces admit $admitted and rate-limit $limited',
    async ({ requests, admitted, limited }) => {
      const graph = new SyncInbox();
      const { http, replay, sign } = await boot(graph, CAPACITY);
      const signedHeaders: Record<string, string>[] = [];
      for (let index = 0; index < requests; index += 1) {
        signedHeaders.push(await sign());
      }

      const outcomes = (await Promise.all(signedHeaders.map((headers) => http.request(headers)))).map(outcome);

      expect(outcomes.filter((seen) => seen === '200')).toHaveLength(admitted);
      expect(outcomes.filter((seen) => seen === '429 {"error":"RATE_LIMITED"}')).toHaveLength(limited);
      expect(graph.requests).toHaveLength(admitted);
      const nonces = signedHeaders.map((headers) => headers['x-warp-nonce']);
      expect(new Set(nonces).size).toBe(requests);
      expect(replay.reservations.map((reservation) => reservation.nonce).sort()).toEqual(nonces.sort());
      expect(replay.reservations.every((reservation) => reservation.admitted)).toBe(true);
    },
  );
});
