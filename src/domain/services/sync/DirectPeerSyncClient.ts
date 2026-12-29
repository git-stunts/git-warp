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

/** One request to the peer, with its answer once that answer has failed. */
type PeerAttempt = { failure: Promise<SyncResponse> | null };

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
   * Asks the peer, once for each attempt of the policy, and waits for the
   * first of its answer, the timeout and the caller's abort. The timer and the
   * abort listener are released whichever comes first. A timeout inside the
   * peer's own work is reported as the peer's failure, not as `timeoutMs`.
   */
  async exchange(request: SyncRequest, { timeoutMs, signal }: DirectPeerExchangeLimits): Promise<SyncResponse> {
    checkAborted(signal, 'syncWith');
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = (): void => { reject(new OperationAbortedError('syncWith', { reason: 'Signal received' })); };
    });
    signal?.addEventListener('abort', onAbort);
    let attempt: PeerAttempt = { failure: null };
    try {
      return await this._policy.execute(async () => {
        attempt = { failure: null };
        return await Promise.race([this._ask(request, attempt), aborted]);
      }, { timeoutMs });
    } catch (err) {
      if (err instanceof OperationPolicyTimeoutError) {
        await attempt.failure; // Rejects with the error of the peer when the peer failed first.
        throw syncTimeoutError(timeoutMs);
      }
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Requests one answer and records it on `attempt` when it fails. */
  private async _ask(request: SyncRequest, attempt: PeerAttempt): Promise<SyncResponse> {
    const answer = this._peer.processSyncRequest(request);
    try {
      return await answer;
    } catch (err) {
      attempt.failure = answer;
      throw err;
    }
  }
}
