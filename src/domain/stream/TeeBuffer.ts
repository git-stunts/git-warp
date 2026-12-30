import type TeeBranch from './TeeBranch.ts';

/**
 * Items pulled from one source and shared by the active branches of a tee.
 *
 * The buffer holds an item only while an active branch has still to read it.
 * It owns the source iterator, and closes it when the last branch retires
 * before the source ended.
 *
 * A read that finds no item waits on its branch. The buffer answers the waiting
 * reads in call order, in the same step that stores an item, so a later read
 * never takes the item of an earlier one.
 *
 * When the source fails, each branch first reads the items that it still owns.
 * Then each of its reads raises the original failure.
 */
export default class TeeBuffer<T> {
  private readonly _iterator: AsyncIterator<T>;
  private readonly _active = new Set<TeeBranch<T>>();
  /** Stored as results, so that an `undefined` item differs from no item. */
  private readonly _items: IteratorYieldResult<T>[] = [];
  /** Absolute index of the first buffered item. */
  private _offset = 0;
  private _finished = false;
  /** The pull that the source rejected. It keeps the original failure value. */
  private _failedPull: Promise<IteratorResult<T>> | null = null;
  private _pulling = false;

  constructor(source: AsyncIterable<T>) {
    this._iterator = source[Symbol.asyncIterator]();
  }

  /** Number of items held for the active branches. */
  get size(): number {
    return this._items.length;
  }

  /** Registers a branch as a reader of every item that is still to come. */
  admit(branch: TeeBranch<T>): void {
    this._active.add(branch);
  }

  /** Reads the next item for a branch, and pulls the source when needed. */
  read(branch: TeeBranch<T>): Promise<IteratorResult<T>> {
    return new Promise((resolve) => {
      branch.wait(resolve);
      this._answer(branch);
      if (!this._pulling) {
        void this._pullWhileAwaited();
      }
    });
  }

  /** Releases the items held for a branch, and closes an unread source. */
  async retire(branch: TeeBranch<T>): Promise<void> {
    this._active.delete(branch);
    this._answer(branch);
    this._trim();
    if (this._active.size === 0 && !this._finished) {
      this._finished = true;
      await this._iterator.return?.();
    }
  }

  /** Answers the waiting reads of a branch until one has to wait for the source. */
  private _answer(branch: TeeBranch<T>): void {
    for (let read = branch.oldestRead; read !== undefined; read = branch.oldestRead) {
      const outcome = this._take(branch);
      if (outcome === null) {
        return;
      }
      branch.finishRead();
      read(outcome);
    }
  }

  /** Takes what a branch reads next, or null when only the source can tell. */
  private _take(branch: TeeBranch<T>): IteratorResult<T> | Promise<IteratorResult<T>> | null {
    if (!this._active.has(branch)) {
      return { value: undefined, done: true };
    }
    const item = this._items[branch.position - this._offset];
    if (item !== undefined) {
      branch.advance();
      this._trim();
      return { value: item.value, done: false };
    }
    if (this._failedPull !== null) {
      return this._failedPull;
    }
    return this._finished ? { value: undefined, done: true } : null;
  }

  /** Pulls the source, one pull at a time, while an active branch has a waiting read. */
  private async _pullWhileAwaited(): Promise<void> {
    this._pulling = true;
    while (this._isAwaited()) {
      await this._store(this._pull());
      for (const branch of this._active) {
        this._answer(branch);
      }
    }
    this._pulling = false;
  }

  private _isAwaited(): boolean {
    return [...this._active].some((branch) => branch.oldestRead !== undefined);
  }

  /**
   * Pulls one result and copies it, because a source may reuse its result object.
   * A throw from `next()`, or from reading the result, rejects the pull.
   */
  private async _pull(): Promise<IteratorResult<T>> {
    const result = await this._iterator.next();
    return result.done === true
      ? { value: undefined, done: true }
      : { value: result.value, done: false };
  }

  private async _store(pull: Promise<IteratorResult<T>>): Promise<void> {
    try {
      const result = await pull;
      if (result.done === true) {
        this._finished = true;
      } else if (this._active.size > 0) {
        this._items.push(result);
      }
    } catch {
      this._failedPull = pull;
      this._finished = true;
    }
  }

  /** Drops the items that no active branch has still to read. */
  private _trim(): void {
    let oldest = this._offset + this._items.length;
    for (const branch of this._active) {
      oldest = Math.min(oldest, branch.position);
    }
    this._items.splice(0, oldest - this._offset);
    this._offset = oldest;
  }
}
