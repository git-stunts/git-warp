import { afterEach, describe, expect, it, vi } from 'vitest';
import InMemoryGraphAdapter from '../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryRuntimeHostProduct } from '../../helpers/MemoryRuntimeHost.ts';
import RecordingOperationPolicy from '../../helpers/RecordingOperationPolicy.ts';
import RecordingSyncHttpClient from '../../helpers/RecordingSyncHttpClient.ts';

const REMOTE = 'http://peer.invalid/sync';

describe('RuntimeHost sync ports (#1270)', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('sends a sync through the HTTP client and operation policy of its open options', async () => {
    const httpClient = new RecordingSyncHttpClient();
    const operationPolicy = new RecordingOperationPolicy();
    const host = await openMemoryRuntimeHostProduct({
      persistence: new InMemoryGraphAdapter(), graphName: 'sync-ports', writerId: 'alice', httpClient, operationPolicy,
    });

    await host.syncWith(REMOTE);

    expect(httpClient.requests.map(({ targetUrl }) => targetUrl.href)).toEqual([REMOTE]);
    expect(operationPolicy.executions).toHaveLength(1);
  });

  it('uses the ports that the composition root installed when the open options name none', async () => {
    vi.resetModules();
    const { installDefaultRuntimeHostNodePorts } = await import('../../../src/application/RuntimeHostNodeDefaults.ts');
    const resolvers = await import('../../../src/domain/warp/RuntimeHostPortResolvers.ts');
    const { openMemoryRuntimeHostProduct: open } = await import('../../helpers/MemoryRuntimeHost.ts');
    const httpClient = new RecordingSyncHttpClient();
    const operationPolicy = new RecordingOperationPolicy();
    installDefaultRuntimeHostNodePorts();
    resolvers.installRuntimeHostSyncHttpClientResolver(() => httpClient);
    resolvers.installRuntimeHostOperationPolicyResolver(() => operationPolicy);

    const host = await open({ persistence: new InMemoryGraphAdapter(), graphName: 'sync-ports', writerId: 'alice' });
    await host.syncWith(REMOTE);

    expect(httpClient.requests.map(({ targetUrl }) => targetUrl.href)).toEqual([REMOTE]);
    expect(operationPolicy.executions).toHaveLength(1);
  });
});
