import { stat } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { GitStorage, RetainedWriteReceipt, Runtime, Warp, WarpAccessPort, WarpAddress, WarpWriteGrant, type Lane } from '../../../index.ts';
import { createEntityAdmissionInventoryObserver, intent } from '../../../advanced.ts';
import {
  createRuntimeHarness,
  createRuntimeHarnessWithHost,
  type RuntimeHarnessHost,
} from '../../../testing.ts';
import { createDefaultRuntimeHarnessHost } from '../../../src/infrastructure/adapters/RuntimeHarnessHostAdapter.ts';

class GrantAll extends WarpAccessPort {
  override authorizeWrite(): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({ authority: 'contract:test', budget: { records: 256, bytes: 1_048_576, work: 10_000 } }));
  }
}

/**
 * The supported `/testing` harness contract (#1250), item by item, as the API topic page
 * states it. The implementation behind these items can change; these items cannot in v21.
 */
describe('RuntimeHarness supported contract (#1250)', () => {
  it('returns a frozen harness whose runtime reads the repository at `at`', async () => {
    const harness = await createRuntimeHarness({ writer: 'contract-writer' });
    try {
      expect(Object.isFrozen(harness)).toBe(true);
      expect(harness.runtime).toBeInstanceOf(Runtime);
      expect((await stat(harness.at)).isDirectory()).toBe(true);
      const warp = await Warp.open(WarpAddress.of(GitStorage.at(harness.at), 'todos'), new GrantAll());
      try {
        expect(await warp.as('alice').execute(intent.entity.addAuto({ namespace: 'todo', properties: { title: 'one' } })))
          .toBeInstanceOf(RetainedWriteReceipt);
      } finally {
        await warp.close();
      }
      const lane = await harness.runtime.lane('todos');
      const subjects: string[] = [];
      for await (const reading of lane.observe(createEntityAdmissionInventoryObserver('todos'))) {
        subjects.push(reading.value.representation.subject);
      }
      expect(subjects).toHaveLength(1);
    } finally {
      await harness.close();
    }
  });

  it('makes a new repository for each harness', async () => {
    const first = await createRuntimeHarness({ writer: 'agent-1' });
    const second = await createRuntimeHarness({ writer: 'agent-1' });
    try {
      expect(second.at).not.toBe(first.at);
    } finally {
      await Promise.all([first.close(), second.close()]);
    }
  });

  it('closes the runtime before it removes the repository', async () => {
    const opened: Runtime[] = [];
    let laneAtRemoval: Promise<Lane | null> = Promise.resolve(null);
    const defaultHost = createDefaultRuntimeHarnessHost();
    const host: RuntimeHarnessHost = Object.freeze({
      createRepository: defaultHost.createRepository,
      openRuntime: async (options) => {
        const runtime = await defaultHost.openRuntime(options);
        opened.push(runtime);
        return runtime;
      },
      removeRepository: async (at) => {
        const runtime = opened[0];
        laneAtRemoval = runtime === undefined ? Promise.resolve(null) : runtime.lane('events');
        laneAtRemoval.catch(() => null);
        await defaultHost.removeRepository(at);
      },
    });

    const harness = await createRuntimeHarnessWithHost({ writer: 'agent-1' }, host);
    await harness.close();

    expect(opened).toHaveLength(1);
    await expect(laneAtRemoval).rejects.toThrow('Runtime is closing or closed');
  });

  it('removes the repository when the runtime close fails, rejects, and runs both steps on the next call', async () => {
    const harness = await createRuntimeHarness({ writer: 'agent-1' });
    const failure = new Error('release failed');
    const close = vi.spyOn(Runtime.prototype, 'close').mockRejectedValue(failure);
    try {
      await expect(harness.close()).rejects.toBe(failure);
      await expect(stat(harness.at)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(harness.close()).rejects.toBe(failure);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      close.mockRestore();
    }
    await expect(harness.close()).resolves.toBeUndefined();
  });

  it('gives concurrent close calls one close', async () => {
    let removals = 0;
    const defaultHost = createDefaultRuntimeHarnessHost();
    const host: RuntimeHarnessHost = Object.freeze({
      ...defaultHost,
      removeRepository: async (at) => {
        removals += 1;
        await defaultHost.removeRepository(at);
      },
    });
    const harness = await createRuntimeHarnessWithHost({ writer: 'agent-1' }, host);

    const first = harness.close();
    const second = harness.close();

    expect(second).toBe(first);
    await first;
    await harness.close();
    expect(removals).toBe(1);
  });

  it('removes the repository and rejects when the writer is not valid', async () => {
    const created: string[] = [];
    const defaultHost = createDefaultRuntimeHarnessHost();
    const host: RuntimeHarnessHost = Object.freeze({
      ...defaultHost,
      createRepository: async () => {
        const at = await defaultHost.createRepository();
        created.push(at);
        return at;
      },
    });

    await expect(createRuntimeHarnessWithHost({ writer: '' }, host)).rejects.toThrow();
    expect(created).toHaveLength(1);
    await expect(stat(created[0] ?? '')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
