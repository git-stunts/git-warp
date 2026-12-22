import LazyOperationPolicy from './LazyOperationPolicy.ts';
import LazySyncHttpClient from './LazySyncHttpClient.ts';

/**
 * Default sync transport ports. Each adapter loads on the first sync that
 * needs it, so a runtime that never syncs loads neither module (#1270).
 */
export const DEFAULT_SYNC_HTTP_CLIENT = new LazySyncHttpClient(async () => {
  const { default: FetchSyncHttpClientAdapter } = await import('../infrastructure/adapters/FetchSyncHttpClientAdapter.ts');
  return new FetchSyncHttpClientAdapter();
});

export const DEFAULT_OPERATION_POLICY = new LazyOperationPolicy(async () => {
  const { default: AlfredOperationPolicyAdapter } = await import('../infrastructure/adapters/AlfredOperationPolicyAdapter.ts');
  return new AlfredOperationPolicyAdapter();
});

Object.freeze(DEFAULT_SYNC_HTTP_CLIENT);
Object.freeze(DEFAULT_OPERATION_POLICY);
