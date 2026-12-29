/** One settled pull, together with the input that produced it. */
export interface MuxArrival<T> {
  readonly input: MuxInput<T>;
  readonly result: IteratorResult<T>;
}

/**
 * One opened input of a merged stream.
 *
 * An input owns its iterator: it holds at most one pull in flight, it knows
 * when the iterator finished by itself, and it closes an unfinished iterator
 * at most once.
 */
export default class MuxInput<T> {
  private readonly _iterator: AsyncIterator<T>;
  private _pull: Promise<MuxArrival<T>> | null = null;
  private _finished = false;

  constructor(source: AsyncIterable<T>) {
    this._iterator = source[Symbol.asyncIterator]();
  }

  /** Returns the pull in flight, and starts one when there is none. */
  arrival(): Promise<MuxArrival<T>> {
    this._pull ??= this._advance();
    return this._pull;
  }

  /** Releases the arrival that the merge took, so the next one can start. */
  release(): void {
    this._pull = null;
  }

  /**
   * Closes the iterator unless it already completed, failed, or was closed.
   *
   * An async generator runs its cleanup only after its pull in flight settles,
   * so closing waits for that pull.
   */
  async close(): Promise<void> {
    if (this._finished) {
      return;
    }
    this._finished = true;
    await this._iterator.return?.();
  }

  private async _advance(): Promise<MuxArrival<T>> {
    try {
      const result = await this._iterator.next();
      if (result.done === true) {
        this._finished = true;
      }
      return { input: this, result };
    } catch (error) {
      this._finished = true;
      throw error;
    }
  }
}
