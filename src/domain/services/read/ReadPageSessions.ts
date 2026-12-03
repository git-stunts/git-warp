import PageContinuation from '../../api/PageContinuation.ts';
import type ReadPageSession from './ReadPageSession.ts';

const CONSUMED = 'continuation-consumed';
const CLOSED = 'continuation-session-closed';
const UNKNOWN = 'continuation-unknown';

/**
 * The live pagination sessions of one Warp (#1052). A continuation admits at most one
 * successor read: taking it consumes it, and a second take is refused. Closing ends every
 * session, so a later resume is refused. A continuation another Warp issued is unknown here.
 */
export default class ReadPageSessions {
  readonly #sessions = new WeakMap<PageContinuation, ReadPageSession>();
  readonly #consumed = new WeakSet<PageContinuation>();
  #closed = false;

  /** A continuation for the next page of `session`. */
  issue(session: ReadPageSession): PageContinuation {
    const continuation = new PageContinuation();
    this.#sessions.set(continuation, session);
    return continuation;
  }

  /** The session `continuation` continues, consuming it, or the policy-safe cause of a refusal. */
  take(continuation: PageContinuation): ReadPageSession | string {
    if (this.#closed) {
      return CLOSED;
    }
    if (this.#consumed.has(continuation)) {
      return CONSUMED;
    }
    const session = this.#sessions.get(continuation);
    if (session === undefined) {
      return UNKNOWN;
    }
    this.#sessions.delete(continuation);
    this.#consumed.add(continuation);
    return session;
  }

  /** Ends every session. */
  close(): void {
    this.#closed = true;
  }
}
