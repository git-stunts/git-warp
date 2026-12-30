/**
 * Reactive subscriptions to graph state changes.
 *
 * 2 methods for push-based change notification.
 */

import type { StateDiffResult } from '../services/state/StateDiff.ts';

/**
 * Options for subscribe().
 *
 * Replay timing: with `replay: true` and cached state, `onChange` runs
 * synchronously inside `subscribe()`, before it returns. Without cached state,
 * the replay is delivered with the next materialization.
 */
export type SubscribeOptions = {
  onChange: (_diff: StateDiffResult) => void;
  onError?: (_error: unknown) => void; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  /**
   * Receives the subscription handle once, before any delivery. Use it to
   * unsubscribe from the first `onChange` or `onError` call. If it throws,
   * no subscriber stays registered.
   */
  onSubscribe?: (_subscription: SubscriptionHandle) => void;
  replay?: boolean;
};

/** Options for watch(). */
export type WatchOptions = {
  onChange: (_diff: StateDiffResult) => void;
  onError?: (_error: unknown) => void; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  poll?: number;
};

/** Handle returned by subscribe()/watch(). */
export type SubscriptionHandle = {
  unsubscribe: () => void;
};

export default abstract class SubscriptionCapability {
  /** Subscribe to state diffs, optionally replaying the current state. */
  abstract subscribe(_options: SubscribeOptions): SubscriptionHandle;

  /**
   * Watch matching graph changes with polling behavior. The pattern is a
   * non-empty glob string or a non-empty array of non-empty glob strings.
   */
  abstract watch(_pattern: string | string[], _options: WatchOptions): SubscriptionHandle;
}
