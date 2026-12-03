/**
 * An opaque handle to the next page of a paged read (#1052). It is live, not serializable:
 * it belongs to the Warp that issued it and to one pagination session, and it admits at
 * most one successor read through `query.resume(continuation).read()`. Closing the Warp
 * ends the session. It carries no data.
 */
export default class PageContinuation {
  constructor() {
    Object.freeze(this);
  }
}
