/**
 * DirectPeerSyncClient — one sync exchange with an in-process peer.
 *
 * The HTTP transport bounds its wait with the caller's timeout and abort
 * signal. A direct peer is a plain promise that can stay pending, so this
 * client gives that wait the same bounds and the same errors (#1429). It
 * cannot stop the peer's own work: a response or a failure that arrives
 * after the exchange settles is discarded here and never reaches the caller.
 */
import OperationAbortedError from '../../errors/OperationAbortedError.ts';
import OperationPolicyTimeoutError from '../../errors/OperationPolicyTimeoutError.ts';
import SyncError from '../../errors/SyncError.ts';
import { checkAborted } from '../../utils/cancellation.ts';
import type { SyncRequestProcessor } from '../../capabilities/SyncCapability.ts';
import type OperationPolicyPort from '../../../ports/OperationPolicyPort.ts';
import type { SyncRequest, SyncResponse } from './SyncProtocol.ts';

type DirectPeerExchangeLimits = {
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
};

/** The error of a sync exchange that no transport answered within `timeoutMs`. */
export function syncTimeoutError(timeoutMs: number): SyncError {
  return new SyncError('Sync request timed out', { code: 'E_SYNC_TIMEOUT', context: { timeoutMs } });
}

export default class DirectPeerSyncClient {
  private readonly _peer: SyncRequestProcessor;
  private readonly _policy: OperationPolicyPort;

  constructor(peer: SyncRequestProcessor, policy: OperationPolicyPort) {
    this._peer = peer;
    this._policy = policy;
  }

  /**
   * Asks the peer once and waits for the first of its answer, the timeout
   * and the caller's abort. The timer and the abort listener are released
   * whichever comes first.
   */
  async exchange(request: SyncRequest, { timeoutMs, signal }: DirectPeerExchangeLimits): Promise<SyncResponse> {
    checkAborted(signal, 'syncWith');
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = (): void => { reject(new OperationAbortedError('syncWith', { reason: 'Signal received' })); };
    });
    signal?.addEventListener('abort', onAbort);
    try {
      return await this._policy.execute(
        async () => await Promise.race([this._peer.processSyncRequest(request), aborted]),
        { timeoutMs },
      );
    } catch (err) {
      if (err instanceof OperationPolicyTimeoutError) { throw syncTimeoutError(timeoutMs); }
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
