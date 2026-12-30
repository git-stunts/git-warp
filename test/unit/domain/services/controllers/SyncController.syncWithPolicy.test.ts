import { TimeoutError } from '@git-stunts/alfred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OperationAbortedError from '../../../../../src/domain/errors/OperationAbortedError.ts';
import OperationPolicyExhaustedError from '../../../../../src/domain/errors/OperationPolicyExhaustedError.ts';
import OperationPolicyTimeoutError from '../../../../../src/domain/errors/OperationPolicyTimeoutError.ts';
import SyncError from '../../../../../src/domain/errors/SyncError.ts';
import DirectPeerSyncClient from '../../../../../src/domain/services/sync/DirectPeerSyncClient.ts';
import SyncController from '../../../../../src/domain/services/controllers/SyncController.ts';
import type { SyncHost } from '../../../../../src/domain/services/controllers/SyncControllerTypes.ts';
import type { SyncStatusEvent } from '../../../../../src/domain/services/controllers/SyncControllerTypes.ts';
import { createEmptyState, type WarpState } from '../../../../../src/domain/services/JoinReducer.ts';
import type SnapshotWarpState from '../../../../../src/domain/services/snapshot/SnapshotWarpState.ts';
import { SHARED_SECRET_HMAC_SYNC_AUTH_SCHEME } from '../../../../../src/domain/services/sync/SyncAuthService.ts';
import type { SyncResponse } from '../../../../../src/domain/services/sync/SyncProtocol.ts';
import SyncSecret from '../../../../../src/domain/services/sync/SyncSecret.ts';
import AlfredOperationPolicyAdapter from '../../../../../src/infrastructure/adapters/AlfredOperationPolicyAdapter.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import OperationPolicyPort, { type OperationPolicyExecuteOptions } from '../../../../../src/ports/OperationPolicyPort.ts';
import SyncHttpClientPort, {
  type SyncHttpClientRequest,
  type SyncHttpClientResult,
} from '../../../../../src/ports/SyncHttpClientPort.ts';
import InMemoryGraphAdapter from '../../../../helpers/InMemoryGraphAdapter.ts';
import ManualClock from '../../../../helpers/ManualClock.ts';
import SequenceRandomPort from '../../../../helpers/SequenceRandomPort.ts';
import { SyncInbox } from '../../../../helpers/SyncHttpFixture.ts';

const REMOTE = 'http://peer.invalid/sync';
const EMPTY: SyncResponse = { type: 'sync-response', frontier: {}, patches: [] };
const SUCCESS: SyncHttpClientResult = { kind: 'success', status: 200, response: EMPTY };
const NETWORK_FAILURE: SyncHttpClientResult = { kind: 'network-failure', message: 'connection reset' };

/** The host surface SyncController reads, over an empty in-memory repository with no writers. */
class SyncHostDouble implements SyncHost {
  _cachedState: WarpState | null;
  _lastFrontier: Map<string, string> | null = null;
  _stateDirty = false;
  _patchesSinceGC = 0;
  _graphName = 'sync-controller-policy';
  _persistence = new InMemoryGraphAdapter();
  _codec = defaultCodec;
  _crypto = new NodeCryptoAdapter();
  _random = new SequenceRandomPort();
  _clock = new ManualClock();
  _logger = null;
  _syncReplayProtection = null;
  _patchesSinceCheckpoint = 0;
  _maxObservedLamport = 0;

  constructor(state: WarpState | null) {
    this._cachedState = state;
  }

  materialize(): Promise<SnapshotWarpState> {
    return Promise.reject(new Error('these syncs never ask the host to materialize'));
  }

  _setMaterializedState(state: WarpState): Promise<object> {
    this._cachedState = state;
    return Promise.resolve({});
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

/** A host whose cached state is gone once the sync has applied, as after a concurrent clear. */
class StateDroppingHost extends SyncHostDouble {
  override _setMaterializedState(): Promise<object> {
    this._cachedState = null;
    return Promise.resolve({});
  }
}

/** Answers each exchange with the next scripted result and records every request. */
class ScriptedHttpClient extends SyncHttpClientPort {
  readonly requests: SyncHttpClientRequest[] = [];

  constructor(private readonly results: readonly SyncHttpClientResult[]) {
    super();
  }

  override exchange(request: SyncHttpClientRequest): Promise<SyncHttpClientResult> {
    this.requests.push(request);
    return Promise.resolve(this.results[this.requests.length - 1] ?? SUCCESS);
  }
}

/**
 * Retries in memory with no delay, with the semantics AlfredOperationPolicyAdapter gives
 * @git-stunts/alfred retry: an error that `shouldRetry` refuses is rethrown as it is, the
 * last failure becomes OperationPolicyExhaustedError, and each scheduled retry is reported
 * to `onRetry`. It records the options of every execution.
 */
class ImmediateRetryPolicy extends OperationPolicyPort {
  readonly executions: OperationPolicyExecuteOptions[] = [];

  override async execute<T>(
    operation: (signal?: AbortSignal) => Promise<T>,
    options: OperationPolicyExecuteOptions = {},
  ): Promise<T> {
    this.executions.push(options);
    const attempts = (options.retries ?? 0) + 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await operation(options.signal);
      } catch (error) {
        if (!(error instanceof Error) || options.shouldRetry?.(error) === false) { throw error; }
        if (attempt >= attempts) { throw new OperationPolicyExhaustedError(attempt, error); }
        options.onRetry?.(error, attempt, 0);
      }
    }
  }

  override async stream<T>(
    operation: (signal?: AbortSignal) => Promise<AsyncIterable<T>>,
    options: OperationPolicyExecuteOptions = {},
  ): Promise<AsyncIterable<T>> {
    return await this.execute(operation, options);
  }
}

/** A policy that reports an abort, as alfred does when its signal fires between attempts. */
class AbortingPolicy extends OperationPolicyPort {
  override execute<T>(): Promise<T> {
    return Promise.reject(new DOMException('Operation aborted', 'AbortError'));
  }

  override stream<T>(): Promise<AsyncIterable<T>> {
    return Promise.reject(new DOMException('Operation aborted', 'AbortError'));
  }
}

describe('SyncController.syncWith transport and policy options', () => {
  it('signs with an unnamed key when the caller names no key id', async () => {
    const client = new ScriptedHttpClient([SUCCESS]);
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: client, operationPolicy: new ImmediateRetryPolicy() });

    await controller.syncWith(REMOTE, { auth: { secret: SyncSecret.fromString('unnamed-key-test-secret') } });

    // Oracle: the transport signs an unnamed key as 'default' (FetchSyncHttpClientAdapter).
    expect(client.requests.map(({ auth }) => [auth?.scheme, auth?.keyId])).toEqual([[SHARED_SECRET_HMAC_SYNC_AUTH_SCHEME, undefined]]);
  });

  it('does not retry an exchange that the transport reports as aborted', async () => {
    const client = new ScriptedHttpClient([{ kind: 'aborted' }, SUCCESS]);
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: client, operationPolicy: new ImmediateRetryPolicy() });

    await expect(controller.syncWith(REMOTE, { retries: 3 })).rejects.toBeInstanceOf(OperationAbortedError);
    expect(client.requests).toHaveLength(1);
  });

  it('refuses a response that the transport reports as too large, without a retry', async () => {
    const client = new ScriptedHttpClient([{ kind: 'response-too-large', status: 200, maxBytes: 64 }, SUCCESS]);
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: client, operationPolicy: new ImmediateRetryPolicy() });

    await expect(controller.syncWith(REMOTE, { retries: 3 })).rejects.toMatchObject({
      name: SyncError.name, code: 'E_SYNC_RESPONSE_TOO_LARGE', context: { status: 200, maxBytes: 64 },
    });
    expect(client.requests).toHaveLength(1);
  });

  it('refuses a response that fails payload validation', async () => {
    const oversizedWriter = 'w'.repeat(257);
    const peer = { processSyncRequest: (): Promise<SyncResponse> => Promise.resolve({ ...EMPTY, frontier: { [oversizedWriter]: 'a'.repeat(40) } }) };
    const controller = new SyncController(new SyncHostDouble(null), { operationPolicy: new ImmediateRetryPolicy() });

    // Oracle: SyncPayloadSchema bounds a frontier writer id to 256 characters.
    await expect(controller.syncWith(peer)).rejects.toMatchObject({ code: 'E_SYNC_PAYLOAD_INVALID' });
  });

  it('hands the caller abort signal to the operation policy', async () => {
    const policy = new ImmediateRetryPolicy();
    const caller = new AbortController();
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: new ScriptedHttpClient([SUCCESS]), operationPolicy: policy });

    await controller.syncWith(REMOTE, { signal: caller.signal });

    expect(policy.executions.map(({ signal }) => signal)).toEqual([caller.signal]);
  });

  it('hands the caller abort signal to the transport', async () => {
    const client = new ScriptedHttpClient([SUCCESS]);
    const caller = new AbortController();
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: client, operationPolicy: new ImmediateRetryPolicy() });

    await controller.syncWith(REMOTE, { signal: caller.signal });

    expect(client.requests.map(({ signal }) => signal)).toEqual([caller.signal]);
  });

  it('reports each scheduled retry to the status listener', async () => {
    const events: SyncStatusEvent[] = [];
    const controller = new SyncController(new SyncHostDouble(null), {
      httpClient: new ScriptedHttpClient([NETWORK_FAILURE, SUCCESS]), operationPolicy: new ImmediateRetryPolicy(),
    });

    await controller.syncWith(REMOTE, { retries: 2, onStatus: (event) => { events.push(event); } });

    expect(events.filter(({ type }) => type === 'retrying')).toEqual([
      { type: 'retrying', attempt: 1, delayMs: 0, error: expect.objectContaining({ code: 'E_SYNC_NETWORK' }) },
    ]);
  });

  it('refuses to report a materialized sync when the host holds no state after it', async () => {
    const controller = new SyncController(new StateDroppingHost(createEmptyState()), { operationPolicy: new ImmediateRetryPolicy() });

    await expect(controller.syncWith(new SyncInbox(), { materialize: true }))
      .rejects.toMatchObject({ name: SyncError.name, code: 'E_SYNC_NO_STATE' });
  });

  it('refuses every sync when no operation policy was injected', async () => {
    const client = new ScriptedHttpClient([SUCCESS]);
    const inbox = new SyncInbox();
    const events: string[] = [];
    const controller = new SyncController(new SyncHostDouble(null), { httpClient: client });

    await expect(controller.syncWith(REMOTE, { onStatus: ({ type }) => { events.push(type); } }))
      .rejects.toMatchObject({ name: SyncError.name, code: 'E_SYNC_OPERATION_POLICY_REQUIRED' });
    await expect(controller.syncWith(inbox)).rejects.toMatchObject({ code: 'E_SYNC_OPERATION_POLICY_REQUIRED' });

    expect(events).toEqual(['failed']);
    expect(client.requests).toEqual([]);
    expect(inbox.requests).toEqual([]);
  });

  it('refuses an HTTP sync without retrying it when no HTTP client was injected, and still syncs with a peer', async () => {
    const policy = new ImmediateRetryPolicy();
    const inbox = new SyncInbox();
    const events: string[] = [];
    const controller = new SyncController(new SyncHostDouble(null), { operationPolicy: policy });

    await expect(controller.syncWith(REMOTE, { onStatus: ({ type }) => { events.push(type); } }))
      .rejects.toMatchObject({ name: SyncError.name, code: 'E_SYNC_HTTP_CLIENT_REQUIRED' });
    expect(events).not.toContain('retrying');

    await controller.syncWith(inbox);
    expect(inbox.requests).toHaveLength(1);
  });

  it('turns a policy abort into OperationAbortedError when no status listener is given', async () => {
    const controller = new SyncController(new SyncHostDouble(null), {
      httpClient: new ScriptedHttpClient([SUCCESS]), operationPolicy: new AbortingPolicy(),
    });

    await expect(controller.syncWith(REMOTE)).rejects.toBeInstanceOf(OperationAbortedError);
  });
});

/** A host that counts the states a sync installs, which is the admission of a response. */
class AdmissionCountingHost extends SyncHostDouble {
  admissions = 0;

  constructor() {
    super(createEmptyState());
  }

  override _setMaterializedState(state: WarpState): Promise<object> {
    this.admissions += 1;
    return super._setMaterializedState(state);
  }
}

/** A direct peer that answers only when the test settles it. */
class DeferredPeer {
  requests = 0;
  // Set by each request; a test settles only a peer that was asked.
  answer!: () => void;
  fail!: (error: Error) => void;

  processSyncRequest(): Promise<SyncResponse> {
    this.requests += 1;
    return new Promise((resolve, reject) => {
      this.answer = (): void => { resolve(EMPTY); };
      this.fail = reject;
    });
  }
}

/** Starts a second attempt, lets the first one fail late, then ends the second at its time limit. */
class OverlappingAttemptsPolicy extends ImmediateRetryPolicy {
  constructor(private readonly peer: DeferredPeer) {
    super();
  }

  override async execute<T>(operation: (signal?: AbortSignal) => Promise<T>): Promise<T> {
    const limit = new AbortController();
    const first = operation(new AbortController().signal);
    const failFirst = this.peer.fail;
    void operation(limit.signal);
    failFirst(new Error('late failure of the first attempt'));
    await first.catch(() => undefined);
    limit.abort();
    throw new OperationPolicyTimeoutError(50, 50);
  }
}

/** Limits each attempt but gives it no signal, which OperationPolicyPort allows. */
class SignallessTimeoutPolicy extends AlfredOperationPolicyAdapter {
  override async execute<T>(
    operation: (signal?: AbortSignal) => Promise<T>,
    options?: OperationPolicyExecuteOptions,
  ): Promise<T> {
    return await super.execute(async () => await operation(), options);
  }
}

/** A policy that ends its attempt with a signal whose reason is not an `Error`, and reports that reason. */
class ReasonPolicy extends ImmediateRetryPolicy {
  override async execute<T>(operation: (signal?: AbortSignal) => Promise<T>): Promise<T> {
    const limit = new AbortController();
    void operation(limit.signal);
    limit.abort('deadline');
    return await Promise.reject<T>(limit.signal.reason);
  }
}

/** The production policy, as an application injects it to retry: three attempts, 10 ms apart. */
const retryingPolicy = (): AlfredOperationPolicyAdapter =>
  new AlfredOperationPolicyAdapter({ retryOptions: { retries: 2, delay: 10, backoff: 'constant' } });

/** One direct sync with every event it reports, over the production operation policy unless the test gives one. */
class DirectSync {
  readonly host = new AdmissionCountingHost();
  readonly peer = new DeferredPeer();
  readonly caller = new AbortController();
  readonly events: string[] = [];
  readonly settled: Promise<object>;

  constructor(
    options: { readonly timeoutMs?: number } = {},
    operationPolicy: OperationPolicyPort = new AlfredOperationPolicyAdapter(),
  ) {
    const controller = new SyncController(this.host, { operationPolicy });
    this.settled = controller.syncWith(this.peer, {
      ...options, signal: this.caller.signal, onStatus: ({ type }) => { this.events.push(type); },
    }).catch((error: Error) => error);
  }

  /** Lets the sync reach the peer, or finish what the last step started. */
  async flush(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
  }
}

const REQUEST_EVENTS = ['connecting', 'requestBuilt', 'requestSent'];

describe('SyncController.syncWith bounds the wait for a direct peer (#1429)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { name: 'the caller timeout', options: { timeoutMs: 50 }, timeoutMs: 50 },
    { name: 'the default timeout of an HTTP sync', options: {}, timeoutMs: 10_000 },
  ])('times out after $name without a retry', async ({ options, timeoutMs }) => {
    const sync = new DirectSync(options);

    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(sync.events).toEqual(REQUEST_EVENTS);
    await vi.advanceTimersByTimeAsync(1);

    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
    await expect(sync.settled).resolves.toMatchObject({ name: SyncError.name, code: 'E_SYNC_TIMEOUT', context: { timeoutMs } });
    expect(sync.peer.requests).toBe(1);
  });

  it('stops waiting when the caller aborts a request in flight', async () => {
    const sync = new DirectSync();
    await sync.flush();

    sync.caller.abort();
    await sync.flush();

    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
    await expect(sync.settled).resolves.toBeInstanceOf(OperationAbortedError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not ask the peer when the caller aborts while the request is built', async () => {
    const host = new SyncHostDouble(null);
    const peer = new DeferredPeer();
    const caller = new AbortController();
    const controller = new SyncController(host, { operationPolicy: new AlfredOperationPolicyAdapter() });

    const settled = controller.syncWith(peer, {
      signal: caller.signal, onStatus: ({ type }) => { if (type === 'requestBuilt') { caller.abort(); } },
    }).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(0);

    expect(peer.requests).toBe(0);
    await expect(settled).resolves.toBeInstanceOf(OperationAbortedError);
  });

  it.each([
    { name: 'response', settle: (peer: DeferredPeer): void => { peer.answer(); } },
    { name: 'failure', settle: (peer: DeferredPeer): void => { peer.fail(new Error('late peer failure')); } },
  ])('discards a $name that arrives after the timeout', async ({ settle }) => {
    const sync = new DirectSync({ timeoutMs: 50 });
    await vi.advanceTimersByTimeAsync(50);

    settle(sync.peer);
    await sync.flush();

    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
    expect(sync.host.admissions).toBe(0);
    await expect(sync.settled).resolves.toMatchObject({ code: 'E_SYNC_TIMEOUT' });
  });

  it('discards a response that arrives after the caller aborts', async () => {
    const sync = new DirectSync();
    await sync.flush();
    sync.caller.abort();
    await sync.flush();

    sync.peer.answer();
    await sync.flush();

    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
    expect(sync.host.admissions).toBe(0);
  });

  it('applies a response that arrives in time, once, and leaves no timer or abort listener', async () => {
    const sync = new DirectSync({ timeoutMs: 50 });
    const removed = vi.spyOn(sync.caller.signal, 'removeEventListener');
    await vi.advanceTimersByTimeAsync(49);

    sync.peer.answer();
    await sync.flush();
    sync.caller.abort();
    await vi.advanceTimersByTimeAsync(50);

    await expect(sync.settled).resolves.toMatchObject({ applied: 0, attempts: 1 });
    expect(sync.events).toEqual([...REQUEST_EVENTS, 'responseReceived', 'applied', 'complete']);
    expect(sync.host.admissions).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('releases the caller signal when a peer that never answers times out', async () => {
    const sync = new DirectSync({ timeoutMs: 50 });
    const removed = vi.spyOn(sync.caller.signal, 'removeEventListener');

    await vi.advanceTimersByTimeAsync(50);

    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('reports the failure of a peer as it is', async () => {
    const sync = new DirectSync();
    await sync.flush();
    const failure = new SyncError('peer refused', { code: 'E_SYNC_REMOTE' });

    sync.peer.fail(failure);

    await expect(sync.settled).resolves.toBe(failure);
    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
  });

  it('reports a timeout inside the peer as the failure of the peer, not as its own deadline', async () => {
    const sync = new DirectSync();
    await sync.flush();
    const failure = new OperationPolicyTimeoutError(5, 6);

    sync.peer.fail(failure);

    await expect(sync.settled).resolves.toBe(failure);
    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
  });

  it('keeps the time limit of a storage timeout that the peer did not translate', async () => {
    const sync = new DirectSync();
    await sync.flush();

    // git-cas limits its Git calls with alfred, so a peer can fail with alfred's own error.
    sync.peer.fail(new TimeoutError(5, 6));

    await expect(sync.settled).resolves.toMatchObject({ name: OperationPolicyTimeoutError.name, timeoutMs: 5 });
  });

  it('reports its own deadline although an earlier attempt of a retrying policy fails late', async () => {
    const peer = new DeferredPeer();
    const client = new DirectPeerSyncClient(peer, new OverlappingAttemptsPolicy(peer));

    await expect(client.exchange({ type: 'sync-request', frontier: {} }, { timeoutMs: 50, signal: undefined }))
      .rejects.toMatchObject({ code: 'E_SYNC_TIMEOUT', context: { timeoutMs: 50 } });
    expect(peer.requests).toBe(2);
  });

  it('keeps the timeout of the policy as the cause of its own deadline', async () => {
    const sync = new DirectSync({ timeoutMs: 50 });

    await vi.advanceTimersByTimeAsync(50);

    await expect(sync.settled).resolves.toMatchObject({
      code: 'E_SYNC_TIMEOUT', context: { timeoutMs: 50 }, cause: { name: OperationPolicyTimeoutError.name, timeoutMs: 50 },
    });
  });

  it('reports its own deadline without a cause when the policy reports a value that is not an error', async () => {
    const client = new DirectPeerSyncClient(new DeferredPeer(), new ReasonPolicy());

    const failure = await client.exchange({ type: 'sync-request', frontier: {} }, { timeoutMs: 50, signal: undefined })
      .catch((error: Error) => error);

    expect(failure).toBeInstanceOf(SyncError);
    expect(failure).toMatchObject({ code: 'E_SYNC_TIMEOUT', context: { timeoutMs: 50 } });
    expect(failure).not.toHaveProperty('cause');
  });

  it('reports the limit of one attempt when every attempt of a retrying policy times out', async () => {
    const sync = new DirectSync({ timeoutMs: 50 }, retryingPolicy());

    await vi.advanceTimersByTimeAsync(169);
    expect(sync.events).toEqual(REQUEST_EVENTS);
    await vi.advanceTimersByTimeAsync(1);

    await expect(sync.settled).resolves.toMatchObject({
      name: SyncError.name,
      code: 'E_SYNC_TIMEOUT',
      context: { timeoutMs: 50 },
      cause: { name: OperationPolicyExhaustedError.name, attempts: 3 },
    });
    expect(sync.peer.requests).toBe(3);
    // The inner policy's retries are not reported: a known limit.
    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
  });

  it('reports a timeout inside the peer as the failure of the peer when a policy retries it', async () => {
    const sync = new DirectSync({ timeoutMs: 50 }, retryingPolicy());
    await sync.flush();
    const failure = new OperationPolicyTimeoutError(5, 6);

    sync.peer.fail(new Error('first failure'));
    await vi.advanceTimersByTimeAsync(10);
    sync.peer.fail(new Error('second failure'));
    await vi.advanceTimersByTimeAsync(10);
    sync.peer.fail(failure);

    await expect(sync.settled).resolves.toBe(failure);
    expect(sync.peer.requests).toBe(3);
  });

  it('reports the failure of the peer in the last attempt after two attempts that timed out', async () => {
    const sync = new DirectSync({ timeoutMs: 50 }, retryingPolicy());
    await vi.advanceTimersByTimeAsync(120);
    const failure = new Error('peer refused the third request');

    sync.peer.fail(failure);

    await expect(sync.settled).resolves.toBe(failure);
    expect(sync.peer.requests).toBe(3);
  });

  it.each([
    { name: 'during the first attempt', abortAt: 20, requests: 1 },
    { name: 'between two attempts, after a timeout', abortAt: 55, requests: 1 },
    { name: 'during the second attempt', abortAt: 80, requests: 2 },
  ])('ends as an abort when the caller cancels a retrying policy ', async ({ abortAt, requests }) => {
    const sync = new DirectSync({ timeoutMs: 50 }, retryingPolicy());
    const byDefault = new DirectSync({ timeoutMs: 50 });
    await byDefault.flush();
    byDefault.caller.abort();
    await vi.advanceTimersByTimeAsync(abortAt);

    sync.caller.abort();
    await sync.flush();
    expect(sync.events).toEqual([...REQUEST_EVENTS, 'failed']);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(sync.settled).resolves.toBeInstanceOf(OperationAbortedError);
    await expect(sync.settled).resolves.toEqual(await byDefault.settled);
    expect(sync.peer.requests).toBe(requests);
  });

  it.each([
    { name: 'in flight', abortAt: 20 },
    { name: 'between two attempts, after a timeout', abortAt: 55 },
  ])('does not take the abort of the caller $name for its own deadline', async ({ abortAt }) => {
    // SyncController reports every abort of the caller itself, so this case asks the client.
    const caller = new AbortController();
    const client = new DirectPeerSyncClient(new DeferredPeer(), retryingPolicy());
    const settled = client.exchange({ type: 'sync-request', frontier: {} }, { timeoutMs: 50, signal: caller.signal })
      .catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(abortAt);

    caller.abort();

    await expect(settled).resolves.toBeInstanceOf(OperationAbortedError);
  });

  it('reports the timeout of the policy when the policy gives its attempts no signal', async () => {
    const sync = new DirectSync({ timeoutMs: 50 }, new SignallessTimeoutPolicy());

    await vi.advanceTimersByTimeAsync(50);

    await expect(sync.settled).resolves.toMatchObject({
      name: OperationPolicyTimeoutError.name, code: 'E_OPERATION_POLICY_TIMEOUT', timeoutMs: 50,
    });
  });
});
