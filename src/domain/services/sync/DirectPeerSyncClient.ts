/**
 * DirectPeerSyncClient — one sync exchange with an in-process peer.
 *
 * The HTTP transport bounds its wait with the caller's timeout and abort
 * signal. A direct peer is a plain promise that can stay pending, so this
 * client gives that wait the same bounds (#1429). It cannot stop the peer's
 * own work: a response or a failure that arrives after the exchange settles
 * is discarded here and never reaches the caller.
 */
import OperationAbortedError from '../../errors/OperationAbortedError.ts';
import SyncError from '../../errors/SyncError.ts';
import { checkAborted } from '../../utils/cancellation.ts';
import type { SyncRequestProcessor } from '../../capabilities/SyncCapability.ts';
import type OperationPolicyPort from '../../../ports/OperationPolicyPort.ts';
import type { OperationPolicyExecuteOptions } from '../../../ports/OperationPolicyPort.ts';
import type { SyncRequest, SyncResponse } from './SyncProtocol.ts';

type DirectPeerExchangeLimits = {
  readonly timeoutMs: number;
  readonly signal: AbortSignal | undefined;
};

/** The error of a sync exchange in which no answer arrived within `timeoutMs`, the limit of one attempt. */
export function syncTimeoutError(timeoutMs: number, cause?: Error): SyncError {
  return new SyncError('Sync request timed out', { code: 'E_SYNC_TIMEOUT', context: { timeoutMs }, cause });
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
   * first of its answer, the timeout and the caller's abort. The abort listener
   * is released whichever comes first.
   *
   * The deadline has passed when the policy aborted the signal of the last
   * attempt and the caller did not abort. Every other failure is reported as
   * it is, a timeout inside the peer's own work included. A policy that gives
   * its attempts no signal hides its deadline, so its own error is reported.
   */
  async exchange(request: SyncRequest, { timeoutMs, signal }: DirectPeerExchangeLimits): Promise<SyncResponse> {
    checkAborted(signal, 'syncWith');
    const caller = signal ?? new AbortController().signal;
    let onAbort = (): void => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = (): void => { reject(new OperationAbortedError('syncWith', { reason: 'Signal received' })); };
    });
    caller.addEventListener('abort', onAbort);
    let lastAttempt: AbortSignal | undefined;
    try {
      // The outer race ends a wait between two attempts, and wins over the policy's own report of the abort.
      return await Promise.race([
        this._policy.execute(async (attemptSignal) => {
          lastAttempt = attemptSignal;
          // The inner race settles the attempt on an abort, so that the policy releases its timer.
          return await Promise.race([this._peer.processSyncRequest(request), aborted]);
        }, policyOptions(timeoutMs, signal)),
        aborted,
      ]);
    } catch (err) {
      if (deadlinePassed(lastAttempt, caller)) {
        throw syncTimeoutError(timeoutMs, err instanceof Error ? err : undefined);
      }
      throw err;
    } finally {
      caller.removeEventListener('abort', onAbort);
    }
  }
}

/** The policy gets the caller's signal too, so that an abort also stops its retries. */
function policyOptions(timeoutMs: number, signal: AbortSignal | undefined): OperationPolicyExecuteOptions {
  return signal === undefined ? { timeoutMs } : { timeoutMs, signal };
}

/** True when the policy, and not the caller, aborted the attempt. */
function deadlinePassed(attempt: AbortSignal | undefined, caller: AbortSignal): boolean {
  return attempt?.aborted === true && !caller.aborted;
}
