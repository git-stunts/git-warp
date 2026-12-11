import OpticError from '../errors/OpticError.ts';
import type { OpticAnswer } from './OpticAnswer.ts';
import OpticReceipt from './OpticReceipt.ts';

/** How a read runs: its readings in order, and the terminal result of any given status. */
export type OpticExecution<Value = OpticAnswer> = {
  readings(cancelled: () => boolean): AsyncGenerator<Value, OpticReceipt, undefined>;
  /** Records a value once the observation commits to yielding it. */
  delivered?(value: Value): void;
  /** A durable settlement that already owns the terminal outcome must finish before cancellation returns. */
  settling?(): boolean;
  releaseAfter?(receipt: OpticReceipt): Promise<void>;
  cancelled(): OpticReceipt;
  failed(cause: string): OpticReceipt;
  /** Hears a defect on a read nobody iterates, whose receipt alone would lose the error. */
  reportDefect?(error: Error): void;
};

/**
 * One read's single execution and single consumer (Optic contract section 4). Iteration
 * and receipt demand share it. Receipt demand alone drains without keeping values.
 * Breaking iteration cancels. One serialized transition wins, and every later ask gets its receipt.
 */
export default class OpticObservation<Value = OpticAnswer> implements AsyncIterable<Value, undefined, undefined> {
  /** Null when the terminal result was decided before anything was read. */
  readonly #execution: OpticExecution<Value> | null;
  readonly #onSettled: (() => void) | undefined;
  readonly #settled: Promise<OpticReceipt>;
  readonly #settle: (receipt: OpticReceipt) => void;
  #terminal: (() => OpticReceipt) | null = null;
  #consumed = false;
  /** Receipt demand alone consumes this read, so nobody sees a defect unless it is reported. */
  #draining = false;
  #readings: AsyncGenerator<Value, OpticReceipt, undefined> | null = null;
  #closing: Promise<void> | null = null;

  /**
   * Runs `read`, or holds a receipt decided before anything was read, such as a refusal,
   * which emits nothing. `onSettled` hears the one terminal result.
   */
  constructor(read: OpticExecution<Value> | OpticReceipt, onSettled?: () => void) {
    const settlement = Promise.withResolvers<OpticReceipt>();
    this.#settled = settlement.promise;
    this.#settle = settlement.resolve;
    this.#onSettled = onSettled;
    if (read instanceof OpticReceipt) {
      this.#execution = null;
      this.#publish(read);
    } else {
      this.#execution = read;
    }
    Object.freeze(this);
  }

  /** The terminal receipt. Asking drains a read nobody is iterating, without keeping its values. */
  get receipt(): Promise<OpticReceipt> {
    if (!this.#consumed) {
      void this.#drain();
    }
    return this.#settled;
  }

  /** Stops the read. If a terminal result already won, this returns it unchanged. */
  async cancel(): Promise<OpticReceipt> {
    const execution = this.#execution;
    if (execution !== null && execution.settling?.() !== true) {
      await this.#closeExecution(this.#decide(() => execution.cancelled()));
    }
    return await this.#settled;
  }

  [Symbol.asyncIterator](): AsyncIterator<Value, undefined, undefined> {
    if (this.#consumed) {
      throw new OpticError('An observation has one consumer, and this one already has it', {
        code: 'E_OBSERVATION_CONSUMED',
      });
    }
    this.#consumed = true;
    const readings = this.#iterate();
    return {
      next: async () => await readings.next(),
      // A generator closed before its first `next` never runs its `finally`, so closing also cancels.
      return: async () => {
        const closed = await readings.return(undefined);
        await this.cancel();
        return closed;
      },
    };
  }

  async *#iterate(): AsyncGenerator<Value, undefined, undefined> {
    const execution = this.#unstarted();
    if (execution === null) {
      return undefined;
    }
    try {
      const readings = execution.readings(() => this.#terminal !== null);
      this.#readings = readings;
      let next = await readings.next();
      while (this.#acceptDelivery(execution, next)) {
        yield next.value;
        next = await readings.next();
      }
      this.#finishCompleted(next);
    } catch (error) {
      this.#finishFailed(execution);
      this.#reportUnseen(error instanceof Error ? error : nonErrorDefect());
      throw error;
    } finally {
      await this.#closeExecution(this.#decide(() => execution.cancelled()));
    }
    return undefined;
  }

  /** The execution to start, or null when the result was decided before anything was read. */
  #unstarted(): OpticExecution<Value> | null {
    return this.#terminal === null ? this.#execution : null;
  }

  #acceptDelivery(execution: OpticExecution<Value>, next: IteratorResult<Value, OpticReceipt>): next is IteratorYieldResult<Value> {
    if (next.done === true || this.#terminal !== null) { return false; }
    execution.delivered?.(next.value);
    return true;
  }

  #finishCompleted(next: IteratorResult<Value, OpticReceipt>): void {
    if (next.done === true) {
      const receipt = next.value;
      this.#decide(() => receipt);
    }
  }

  #finishFailed(execution: OpticExecution<Value>): void {
    const cause = 'observation-failed';
    const receipt = execution.failed(cause);
    this.#decide(() => receipt);
  }

  /** A defect reaches an iterating consumer as an exception; on a drained read it is reported before the receipt settles. */
  #reportUnseen(error: Error): void {
    if (this.#draining) {
      this.#execution?.reportDefect?.(error);
    }
  }

  async #drain(): Promise<void> {
    this.#draining = true;
    try {
      const readings = this[Symbol.asyncIterator]();
      let next = await readings.next();
      while (next.done !== true) {
        next = await readings.next();
      }
    } catch {
      // #iterate settled the receipt as failed, and reported the defect, before rethrowing.
    }
  }

  /** Selects the terminal outcome now; cancellation's counters finish with its owned work. */
  #decide(receipt: () => OpticReceipt): () => OpticReceipt {
    this.#terminal ??= receipt;
    return this.#terminal;
  }

  async #closeExecution(receipt: () => OpticReceipt): Promise<void> {
    this.#closing ??= this.#closeReadings(receipt);
    await this.#closing;
  }

  async #closeReadings(receipt: () => OpticReceipt): Promise<void> {
    try {
      await this.#readings?.return(receipt());
    } finally {
      await this.#releaseAndPublish(receipt());
    }
  }

  async #releaseAndPublish(terminal: OpticReceipt): Promise<void> {
    try {
      await this.#execution?.releaseAfter?.(terminal);
    } catch (error) {
      this.#reportUnseen(error instanceof Error ? error : nonErrorDefect());
      throw error;
    } finally {
      this.#publish(terminal);
    }
  }

  /** Runs once: a decided read publishes when it is built, a running one when `#closing` closes it. */
  #publish(receipt: OpticReceipt): void {
    this.#settle(receipt);
    this.#onSettled?.();
  }
}

function nonErrorDefect(): OpticError {
  return new OpticError('A read nobody iterated threw a value that is not an Error', { code: 'E_OBSERVATION_DEFECT' });
}
