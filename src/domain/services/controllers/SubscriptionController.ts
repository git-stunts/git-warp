/**
 * SubscriptionController — graph change subscription and watch logic.
 *
 * Extracted from subscribe.methods.js. Manages subscriber registration,
 * glob-filtered watches with optional polling, and deferred replay.
 *
 * @module domain/services/controllers/SubscriptionController
 */

import { diffStates, isEmptyDiff, type StateDiffResult, type EdgeChange, type PropSet, type PropRemoved } from '../state/StateDiff.ts';
import { matchGlob } from '../../utils/matchGlob.ts';
import WarpError from '../../errors/WarpError.ts';
import QueryError from '../../errors/QueryError.ts';
import type { WarpState } from '../JoinReducer.ts';
import { E_STALE_STATE_MSG } from './QueryStateMessages.ts';
import type SchedulerPort from '../../../ports/SchedulerPort.ts';
import type { ScheduledTask } from '../../../ports/SchedulerPort.ts';

/**
 * Callback shape for subscriber errors. Errors flow through the catch
 * binding and land here as `Error` — both WarpError (domain) and raw
 * Error instances propagated from infrastructure callbacks surface as
 * Error subtypes.
 */
export type SubscriberErrorHandler = (error: Error) => void;

/**
 * Change callback shape shared by `subscribe()` and `watch()`.
 */
export type SubscriberChangeHandler = (diff: StateDiffResult) => void;

interface Subscriber {
  onChange: SubscriberChangeHandler;
  onError?: SubscriberErrorHandler;
  pendingReplay: boolean;
}

interface SubscriptionHost {
  _cachedState: WarpState | null;
  _subscribers: Array<{
    onChange: SubscriberChangeHandler;
    onError?: SubscriberErrorHandler;
    pendingReplay?: boolean;
  }>;
  hasFrontierChanged(): Promise<boolean>;
}

export default class SubscriptionController {
  _host: SubscriptionHost;
  private readonly _scheduler: SchedulerPort | null;

  constructor(host: SubscriptionHost, options?: { scheduler?: SchedulerPort }) {
    this._host = host;
    this._scheduler = options?.scheduler ?? null;
  }

  private _requireScheduler(): SchedulerPort {
    if (this._scheduler === null) {
      throw new WarpError('poll requires an injected scheduler', 'E_WATCH_MISSING_SCHEDULER');
    }
    return this._scheduler;
  }

  /**
   * Registers a subscriber. `onSubscribe` receives the handle before any
   * delivery, so the first callback can cancel, including the warm replay that
   * runs synchronously before `subscribe()` returns.
   */
  subscribe({ onChange, onError, onSubscribe, replay = false }: {
    onChange: SubscriberChangeHandler;
    onError?: SubscriberErrorHandler;
    onSubscribe?: (subscription: { unsubscribe: () => void }) => void;
    replay?: boolean;
  }): { unsubscribe: () => void } {
    if (typeof onChange !== 'function') {
      throw new WarpError('onChange must be a function', 'E_SUBSCRIBE_INVALID_CALLBACK');
    }
    if (onSubscribe !== undefined && typeof onSubscribe !== 'function') {
      throw new WarpError('onSubscribe must be a function', 'E_SUBSCRIBE_INVALID_CALLBACK');
    }

    const host = this._host;
    const subscriber: Subscriber = {
      onChange,
      ...(onError !== undefined ? { onError } : {}),
      pendingReplay: replay && !host._cachedState,
    };
    host._subscribers.push(subscriber);

    const subscription = {
      unsubscribe: (): void => {
        const index = host._subscribers.indexOf(subscriber);
        if (index !== -1) {
          host._subscribers.splice(index, 1);
        }
      },
    };

    if (onSubscribe !== undefined) {
      try {
        onSubscribe(subscription);
      } catch (err) {
        subscription.unsubscribe();
        throw err;
      }
    }

    if (replay && host._cachedState && host._subscribers.includes(subscriber)) {
      const diff = diffStates(null, host._cachedState);
      if (!isEmptyDiff(diff)) {
        try {
          onChange(diff);
        } catch (err) {
          if (onError) {
            try {
              onError(err instanceof Error ? err : new WarpError(String(err), 'E_SUBSCRIBE_NON_ERROR'));
            } catch {
              // onError itself threw — swallow to prevent cascade
            }
          }
        }
      }
    }

    return subscription;
  }

  watch(
    pattern: string | string[],
    { onChange, onError, poll }: {
      onChange: SubscriberChangeHandler;
      onError?: SubscriberErrorHandler;
      poll?: number;
    },
  ): { unsubscribe: () => void } {
    const isValidPattern = (p: string | string[]): boolean =>
      typeof p === 'string' || (Array.isArray(p) && p.length > 0 && p.every(i => typeof i === 'string'));

    if (!isValidPattern(pattern)) {
      throw new WarpError(
        'pattern must be a non-empty string or non-empty array of strings',
        'E_WATCH_INVALID_PATTERN',
      );
    }
    if (typeof onChange !== 'function') {
      throw new WarpError('onChange must be a function', 'E_WATCH_INVALID_CALLBACK');
    }
    if (poll !== undefined) {
      if (typeof poll !== 'number' || !Number.isFinite(poll) || poll < 1000) {
        throw new WarpError('poll must be a finite number >= 1000', 'E_WATCH_INVALID_POLL');
      }
    }
    const pollScheduler = poll === undefined ? null : this._requireScheduler();

    const matchesPattern = (nodeId: string): boolean => matchGlob(pattern, nodeId);

    const filteredOnChange = (diff: StateDiffResult): void => {
      const filteredDiff: StateDiffResult = {
        nodes: {
          added: diff.nodes.added.filter(matchesPattern),
          removed: diff.nodes.removed.filter(matchesPattern),
        },
        edges: {
          added: diff.edges.added.filter((e: EdgeChange) => matchesPattern(e.from) || matchesPattern(e.to)),
          removed: diff.edges.removed.filter((e: EdgeChange) => matchesPattern(e.from) || matchesPattern(e.to)),
        },
        props: {
          set: diff.props.set.filter((p: PropSet) => matchesPattern(p.nodeId)),
          removed: diff.props.removed.filter((p: PropRemoved) => matchesPattern(p.nodeId)),
        },
      };

      const hasChanges =
        filteredDiff.nodes.added.length > 0 ||
        filteredDiff.nodes.removed.length > 0 ||
        filteredDiff.edges.added.length > 0 ||
        filteredDiff.edges.removed.length > 0 ||
        filteredDiff.props.set.length > 0 ||
        filteredDiff.props.removed.length > 0;

      if (hasChanges) { onChange(filteredDiff); }
    };

    const subscription = this.subscribe({
      onChange: filteredOnChange,
      ...(onError !== undefined ? { onError } : {}),
    });

    const host = this._host;

    let scheduledPoll: ScheduledTask | null = null;
    let pollInFlight = false;
    if (poll !== undefined && pollScheduler !== null) {
      scheduledPoll = pollScheduler.scheduleEvery(() => {
        if (pollInFlight) { return; }
        pollInFlight = true;
        host.hasFrontierChanged()
          .then((changed) => {
            if (changed) {
              throw new QueryError(E_STALE_STATE_MSG, { code: QueryError.E_STALE_STATE });
            }
          })
          .catch((err) => {
            if (onError) {
              try {
                onError(err instanceof Error ? err : new WarpError(String(err), 'E_SUBSCRIBE_NON_ERROR'));
              } catch {
                // onError itself threw — swallow
              }
            }
          })
          .finally(() => {
            pollInFlight = false;
          });
      }, poll);
    }

    return {
      unsubscribe: () => {
        if (scheduledPoll !== null) {
          scheduledPoll.cancel();
          scheduledPoll = null;
        }
        subscription.unsubscribe();
      },
    };
  }

  _notifySubscribers(diff: StateDiffResult, currentState: WarpState): void {
    for (const subscriber of [...this._host._subscribers] as Subscriber[]) {
      try {
        if (subscriber.pendingReplay) {
          subscriber.pendingReplay = false;
          const replayDiff = diffStates(null, currentState);
          if (!isEmptyDiff(replayDiff)) {
            subscriber.onChange(replayDiff);
          }
        } else {
          if (isEmptyDiff(diff)) { continue; }
          subscriber.onChange(diff);
        }
      } catch (err) {
        if (typeof subscriber.onError === 'function') {
          try {
            subscriber.onError(err instanceof Error ? err : new WarpError(String(err), 'E_SUBSCRIBE_NON_ERROR'));
          } catch {
            // onError itself threw — swallow
          }
        }
      }
    }
  }
}
