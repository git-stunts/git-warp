import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LazyOperationPolicy from '../../../src/application/LazyOperationPolicy.ts';
import LazySyncHttpClient from '../../../src/application/LazySyncHttpClient.ts';
import type { SyncHttpClientRequest } from '../../../src/ports/SyncHttpClientPort.ts';
import RecordingOperationPolicy from '../../helpers/RecordingOperationPolicy.ts';
import RecordingSyncHttpClient from '../../helpers/RecordingSyncHttpClient.ts';

const FETCH_ADAPTER = '../../../src/infrastructure/adapters/FetchSyncHttpClientAdapter.ts';
const POLICY_ADAPTER = '../../../src/infrastructure/adapters/AlfredOperationPolicyAdapter.ts';
const TELEMETRY = { onRequestSent: (): void => undefined, onResponseReceived: (): void => undefined };
const REQUEST: SyncHttpClientRequest = {
  targetUrl: new URL('http://peer.invalid/sync'),
  body: { type: 'sync-request', frontier: {} },
  headers: {},
  timeoutMs: 1000,
};

async function* single(value: number): AsyncGenerator<number> {
  yield await Promise.resolve(value);
}

describe('LazySyncHttpClient', () => {
  it('loads its client on the first exchange, once, and hands it every request', async () => {
    const client = new RecordingSyncHttpClient();
    const load = vi.fn(() => Promise.resolve(client));
    const lazy = new LazySyncHttpClient(load);
    expect(load).not.toHaveBeenCalled();

    await Promise.all([lazy.exchange(REQUEST, TELEMETRY), lazy.exchange(REQUEST, TELEMETRY)]);
    const result = await lazy.exchange(REQUEST, TELEMETRY);

    expect(result.kind).toBe('success');
    expect(client.requests).toEqual([REQUEST, REQUEST, REQUEST]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('LazyOperationPolicy', () => {
  it('loads its policy on first use, once, and hands it every operation and its options', async () => {
    const policy = new RecordingOperationPolicy();
    const load = vi.fn(() => Promise.resolve(policy));
    const lazy = new LazyOperationPolicy(load);
    expect(load).not.toHaveBeenCalled();

    expect(await lazy.execute(() => Promise.resolve('done'), { retries: 2 })).toBe('done');
    const values: number[] = [];
    for await (const value of await lazy.stream(() => Promise.resolve(single(7)), { retries: 1 })) { values.push(value); }

    expect(values).toEqual([7]);
    expect(policy.executions).toEqual([{ retries: 2 }]);
    expect(policy.streams).toEqual([{ retries: 1 }]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

/*
 * Oracle: the adapter module factories below run only when the adapter module
 * is imported, so an empty log shows that nothing loaded the adapter.
 */
describe.each([
  { composition: 'Node', module: '../../../src/application/RuntimeHostNodeDefaults.ts', install: 'installDefaultRuntimeHostNodePorts' },
  { composition: 'browser', module: '../../../src/application/RuntimeHostBrowserDefaults.ts', install: 'installDefaultRuntimeHostBrowserPorts' },
])('$composition sync port defaults (#1270)', ({ module, install }) => {
  const loaded: string[] = [];

  beforeEach(() => {
    loaded.length = 0;
    vi.resetModules();
    vi.doMock(FETCH_ADAPTER, () => {
      loaded.push('http client');
      return { default: RecordingSyncHttpClient };
    });
    vi.doMock(POLICY_ADAPTER, () => {
      loaded.push('operation policy');
      return { default: RecordingOperationPolicy };
    });
  });

  afterEach(() => {
    vi.doUnmock(FETCH_ADAPTER);
    vi.doUnmock(POLICY_ADAPTER);
    vi.resetModules();
  });

  it('constructs each adapter on the first use of its port, not when a runtime resolves it', async () => {
    const defaults: Readonly<Record<string, () => void>> = await import(module);
    const resolvers = await import('../../../src/domain/warp/RuntimeHostPortResolvers.ts');
    defaults[install]?.();

    const httpClient = await resolvers.resolveConfiguredSyncHttpClient(undefined);
    const operationPolicy = await resolvers.resolveConfiguredOperationPolicy(undefined);
    expect(loaded).toEqual([]);

    expect(await operationPolicy?.execute(() => Promise.resolve('done'))).toBe('done');
    expect(loaded).toEqual(['operation policy']);
    expect((await httpClient?.exchange(REQUEST, TELEMETRY))?.kind).toBe('success');
    expect(loaded).toEqual(['operation policy', 'http client']);
  });
});
