import type TeeBranch from './TeeBranch.ts';

/**
 * Items pulled from one source and shared by the active branches of a tee.
 *
 * The buffer holds an item only while an active branch has still to read it.
 * It owns the source iterator, and closes it when the last branch retires
 * before the source ended.
 */
export default class TeeBuffer<T> {
  private readonly _iterator: AsyncIterator<T>;
  private readonly _active = new Set<TeeBranch<T>>();
  private readonly _items: T[] = [];
  /** Absolute index of the first buffered item. */
  private _offset = 0;
  private _finished = false;
  private _error: Error | null = null;
  /** The pull in flight, shared by the branches that wait for it. */
  private _pull: Promise<void> | null = null;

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
  async read(branch: TeeBranch<T>): Promise<IteratorResult<T>> {
    while (this._isStarved(branch)) {
      this._pull ??= this._advance();
      await this._pull;
    }
    // No await between the check and the take: concurrent reads of one branch
    // must not take the same item.
    return this._take(branch);
  }

  private _take(branch: TeeBranch<T>): IteratorResult<T> {
    if (!this._active.has(branch)) {
      return { value: undefined, done: true };
    }
    if (this._error !== null) {
      throw this._error;
    }
    if (branch.position >= this._end) {
      return { value: undefined, done: true };
    }
    const value = this._items[branch.position - this._offset] as T;
    branch.advance();
    this._trim();
    return { value, done: false };
  }

  /** Releases the items held for a branch, and closes an unread source. */
  async retire(branch: TeeBranch<T>): Promise<void> {
    if (!this._active.delete(branch)) {
      return;
    }
    this._trim();
    if (this._active.size === 0 && !this._finished) {
      this._finished = true;
      await this._iterator.return?.();
    }
  }

  /** Absolute index one past the last buffered item. */
  private get _end(): number {
    return this._offset + this._items.length;
  }

  private _isStarved(branch: TeeBranch<T>): boolean {
    return this._active.has(branch) && !this._finished && branch.position >= this._end;
  }

  private async _advance(): Promise<void> {
    try {
      const result = await this._iterator.next();
      if (result.done === true) {
        this._finished = true;
      } else if (this._active.size > 0) {
        this._items.push(result.value);
      }
    } catch (err) {
      this._error = err as Error;
      this._finished = true;
    } finally {
      this._pull = null;
    }
  }

  /** Drops the items that no active branch has still to read. */
  private _trim(): void {
    let oldest = this._end;
    for (const branch of this._active) {
      oldest = Math.min(oldest, branch.position);
    }
    this._items.splice(0, oldest - this._offset);
    this._offset = oldest;
  }
}
