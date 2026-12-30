import { describe, expect, it } from 'vitest';
import ReadPageSessions from '../../../../../src/domain/services/read/ReadPageSessions.ts';

/** A release callback whose completion the test controls, counting each call. */
class GatedRelease {
  calls = 0;
  #settle: { resolve: () => void; reject: (reason: Error) => void } | null = null;

  readonly run = async (): Promise<void> => {
    this.calls += 1;
    await new Promise<void>((resolve, reject) => {
      this.#settle = { resolve, reject };
    });
  };

  resolve(): void {
    this.#settle?.resolve();
  }

  reject(reason: Error): void {
    this.#settle?.reject(reason);
  }
}

/** Lets pending promise callbacks run. */
async function drain(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
}

describe('ReadPageSessions.release (#1500)', () => {
  it('coalesces concurrent releases of one pin onto one release call', async () => {
    const sessions = new ReadPageSessions();
    const pager = {};
    const gate = new GatedRelease();
    sessions.holdPin(pager, gate.run);

    const first = sessions.release(pager);
    const second = sessions.releasePins();
    await drain();
    expect(gate.calls).toBe(1);
    gate.resolve();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();

    await sessions.release(pager);
    expect(gate.calls).toBe(1);
  });

  it('shares a failed release with every waiter and allows a retry after it', async () => {
    const sessions = new ReadPageSessions();
    const pager = {};
    const gate = new GatedRelease();
    sessions.holdPin(pager, gate.run);
    const failure = new Error('update-ref failed');

    const first = sessions.release(pager);
    const second = sessions.release(pager);
    await drain();
    expect(gate.calls).toBe(1);
    gate.reject(failure);
    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);

    const retry = sessions.release(pager);
    await drain();
    expect(gate.calls).toBe(2);
    gate.resolve();
    await expect(retry).resolves.toBeUndefined();
  });

  it('does nothing for a pager that holds no pin', async () => {
    const sessions = new ReadPageSessions();
    await expect(sessions.release({})).resolves.toBeUndefined();
  });
});
