import type TeeBuffer from './TeeBuffer.ts';

/** Settles one `next()` call. A rejected promise passes on its original failure. */
type TeeRead<T> = (outcome: IteratorResult<T> | Promise<IteratorResult<T>>) => void;

/**
 * One reading position over a shared TeeBuffer.
 *
 * A branch owns the buffered items from its position onward. It keeps them
 * until it reads them or retires. A retired branch owns nothing and ends.
 */
export default class TeeBranch<T> implements AsyncIterableIterator<T> {
  private readonly _buffer: TeeBuffer<T>;
  private _position = 0;
  /** Reads that have no answer yet, in call order. */
  private readonly _reads: TeeRead<T>[] = [];

  constructor(buffer: TeeBuffer<T>) {
    this._buffer = buffer;
    buffer.admit(this);
  }

  /** Absolute index of the next item this branch reads. */
  get position(): number {
    return this._position;
  }

  /** The read that gets the next answer. */
  get oldestRead(): TeeRead<T> | undefined {
    return this._reads[0];
  }

  /** Moves this branch past the item it just read. */
  advance(): void {
    this._position++;
  }

  /** Puts a read behind the reads that already wait. */
  wait(read: TeeRead<T>): void {
    this._reads.push(read);
  }

  /** Removes the oldest read, which now has its answer. */
  finishRead(): void {
    this._reads.shift();
  }

  async next(): Promise<IteratorResult<T>> {
    return await this._buffer.read(this);
  }

  /** Retires this branch. The last active branch to retire closes the source. */
  async return(): Promise<IteratorResult<T>> {
    await this._buffer.retire(this);
    return { value: undefined, done: true };
  }

  [Symbol.asyncIterator](): this {
    return this;
  }
}
