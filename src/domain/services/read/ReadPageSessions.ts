import { completeConcurrentCleanup } from '../../utils/OperationCleanup.ts';
import PageContinuation from '../../api/PageContinuation.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import ReadPageRefusal from './ReadPageRefusal.ts';
import type ReadPageSession from './ReadPageSession.ts';

const CONSUMED = 'continuation-consumed';
const CLOSED = 'continuation-session-closed';
const UNRECOGNIZED = 'continuation-unrecognized';

/**
 * The live pagination sessions of one Warp (#1052). A continuation admits at most one
 * successor read: taking it consumes it, and a second take is refused. Closing ends every
 * session, so a later resume is refused. This Warp does not recognize a continuation that
 * another Warp issued. A refusal carries what the session spent before it, when this Warp
 * knows the session.
 */
export default class ReadPageSessions {
  readonly #sessions = new WeakMap<PageContinuation, ReadPageSession>();
  /** What each consumed continuation's session had spent when it was taken. */
  readonly #consumed = new WeakMap<PageContinuation, ReadAccounting>();
  readonly #pins = new Map<object, () => Promise<void>>();
  readonly #pendingPins = new Set<Promise<boolean>>();
  #closed = false;

  /** True once `close()` has ended this session registry (#1484). */
  get isClosed(): boolean {
    return this.#closed;
  }

  /** Own the captured root until this pager terminates or its Warp closes. */
  holdPin(pager: object, release: () => Promise<void>): void {
    this.#pins.set(pager, release);
  }

  /** Acquires a root pin while tracking in-flight acquisition against `close()` and `releasePins()`; returns false if closed (#1484). */
  async acquirePin(pager: object, acquire: () => Promise<() => Promise<void>>): Promise<boolean> {
    if (this.#closed) {
      return false;
    }
    const pending = this.#trackPin(pager, acquire);
    this.#pendingPins.add(pending);
    try {
      return await pending;
    } finally {
      this.#pendingPins.delete(pending);
    }
  }

  async #trackPin(pager: object, acquire: () => Promise<() => Promise<void>>): Promise<boolean> {
    const release = await acquire();
    this.#pins.set(pager, release);
    if (this.#closed) {
      await this.release(pager);
      return false;
    }
    return true;
  }

  async release(pager: object): Promise<void> {
    const release = this.#pins.get(pager);
    if (release) {
      await release();
      this.#pins.delete(pager);
    }
  }

  async releasePins(): Promise<void> {
    await Promise.allSettled([...this.#pendingPins]);
    await completeConcurrentCleanup([...this.#pins.keys()].map(pager => () => this.release(pager)), 'Inventory pins failed to release');
  }

  /** A continuation for the next page of `session`. */
  issue(session: ReadPageSession): PageContinuation {
    const continuation = new PageContinuation();
    this.#sessions.set(continuation, session);
    return continuation;
  }

  /** The session `continuation` continues, consuming it, or the refusal of the resume. */
  take(continuation: PageContinuation): ReadPageSession | ReadPageRefusal {
    const session = this.#sessions.get(continuation);
    if (this.#closed || session === undefined) {
      return this.#refusal(continuation, session);
    }
    this.#sessions.delete(continuation);
    this.#consumed.set(continuation, session.spent);
    return session;
  }

  /** Why `continuation` admits no read: the sessions are closed, it was consumed, or it is not ours. */
  #refusal(continuation: PageContinuation, session: ReadPageSession | undefined): ReadPageRefusal {
    const consumed = this.#consumed.get(continuation) ?? null;
    if (this.#closed) {
      return new ReadPageRefusal(CLOSED, session === undefined ? consumed : session.spent);
    }
    return consumed === null ? new ReadPageRefusal(UNRECOGNIZED, null) : new ReadPageRefusal(CONSUMED, consumed);
  }

  /** Ends every session. */
  close(): void {
    this.#closed = true;
  }
}
