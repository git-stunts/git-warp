import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CHECKPOINT_POLICY,
  resolveRuntimeHostConstructionOptions,
  WarpOpenOptions,
} from '../../../../src/domain/warp/RuntimeHostBoot.ts';
import CheckpointPolicy from '../../../../src/domain/warp/CheckpointPolicy.ts';
import { openRuntimeHostProduct } from '../../../../src/domain/warp/RuntimeHostProduct.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import { createWarpGraphMockPersistence as createMockPersistence } from '../../../helpers/warpGraphTestUtils.ts';
import { createMemoryRuntimeStorage } from '../../../helpers/MemoryRuntimeHost.ts';
import ManualClock from '../../../helpers/ManualClock.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';

describe('WarpOpenOptions', () => {
  it('freezes required runtime open options without resolving default ports', () => {
    const persistence = createMockPersistence();
    const options = new WarpOpenOptions({
      persistence,
      graphName: 'parsed-options',
      writerId: 'writer-1',
    });

    expect(Object.isFrozen(options)).toBe(true);
    expect(options.persistence).toBe(persistence);
    expect(options.graphName).toBe('parsed-options');
    expect(options.writerId).toBe('writer-1');
    expect(options.gcPolicy).toEqual({});
    expect(options.codec).toBeUndefined();
    expect(options.crypto).toBeUndefined();
    expect(options.random).toBeUndefined();
    // Ports stay unresolved, but the checkpoint cadence is a policy rather than
    // a port: omitting it must not silently disable compaction.
    expect(options.checkpointPolicy).toEqual(DEFAULT_CHECKPOINT_POLICY);
  });

  it('normalizes checkpointPolicy into a frozen value object', () => {
    const checkpointPolicy = { every: 5 };
    const options = new WarpOpenOptions({
      persistence: createMockPersistence(),
      graphName: 'checkpoint-options',
      writerId: 'writer-1',
      checkpointPolicy,
    });

    expect(options.checkpointPolicy).toEqual({ every: 5 });
    expect(options.checkpointPolicy).toBeInstanceOf(CheckpointPolicy);
    expect(options.checkpointPolicy).not.toBe(checkpointPolicy);
    expect(Object.isFrozen(options.checkpointPolicy)).toBe(true);
  });

  it('snapshots gcPolicy config objects before freezing open options', () => {
    const gcPolicy = { enabled: true };
    const options = new WarpOpenOptions({
      persistence: createMockPersistence(),
      graphName: 'gc-options',
      writerId: 'writer-1',
      gcPolicy,
    });

    gcPolicy.enabled = false;

    expect(options.gcPolicy).toEqual({ enabled: true });
    expect(options.gcPolicy).not.toBe(gcPolicy);
    expect(Object.isFrozen(options.gcPolicy)).toBe(true);
  });

  it('requires persistence before any other open option is read', () => {
    expect(() => new WarpOpenOptions({
      // @ts-expect-error Runtime guard for JavaScript callers.
      persistence: null,
      graphName: 'no-persistence',
      writerId: 'writer-1',
    })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARG', message: 'persistence is required' }));
  });

  it('rejects invalid checkpointPolicy values before async boot resolution', () => {
    expect(() => new WarpOpenOptions({
      persistence: createMockPersistence(),
      graphName: 'bad-checkpoint-options',
      writerId: 'writer-1',
      checkpointPolicy: { every: 0 },
    })).toThrow('checkpointPolicy.every must be a positive integer');
  });

  it('builds a minimal frozen open-options object for tests', () => {
    const persistence = createMockPersistence();
    const options = WarpOpenOptions.minimal({ persistence });

    expect(Object.isFrozen(options)).toBe(true);
    expect(options.persistence).toBe(persistence);
    expect(options.graphName).toBe('default');
    expect(options.writerId).toBe('local');
  });

  it('keeps raw object compatibility at the construction resolver boundary', async () => {
    const persistence = createMockPersistence();
    const clock = new ManualClock();
    const { options } = await resolveRuntimeHostConstructionOptions({
      persistence,
      clock,
      runtimeStorage: createMemoryRuntimeStorage(persistence, clock),
      graphName: 'raw-options',
      writerId: 'writer-1',
    });

    expect(options.graphName).toBe('raw-options');
    expect(options.writerId).toBe('writer-1');
    expect(options.codec).toBe(defaultCodec);
    expect(options.crypto).toBeInstanceOf(NodeCryptoAdapter);
  });

  it('opens runtime products from a parsed options instance', async () => {
    const persistence = createMockPersistence();
    const clock = new ManualClock();
    const runtime = await openRuntimeHostProduct(new WarpOpenOptions({
      persistence,
      clock,
      runtimeStorage: createMemoryRuntimeStorage(persistence, clock),
      graphName: 'parsed-runtime',
      writerId: 'writer-1',
      onDeleteWithData: 'cascade',
    }));

    expect(runtime.graphName).toBe('parsed-runtime');
    expect(runtime.writerId).toBe('writer-1');
    expect(runtime.onDeleteWithData).toBe('cascade');
  });

  it('treats JavaScript null runtime storage as absent and fails closed', async () => {
    const options = new WarpOpenOptions({
      persistence: createMockPersistence(),
      graphName: 'null-runtime-storage',
      writerId: 'writer-1',
      // @ts-expect-error exercising runtime validation for JavaScript callers
      runtimeStorage: null,
    });

    expect(options.runtimeStorage).toBeUndefined();
    await expect(resolveRuntimeHostConstructionOptions(options)).rejects.toMatchObject({
      code: 'E_RUNTIME_STORAGE_REQUIRED',
    });
  });

  it('keeps an explicit random port on the frozen options', () => {
    const random = new SequenceRandomPort();
    const options = new WarpOpenOptions({
      persistence: createMockPersistence(), graphName: 'random-options', writerId: 'writer-1', random,
    });

    expect(options.random).toBe(random);
  });

  it.each([null, undefined])('rejects JavaScript %s persistence before boot', (persistence) => {
    expect(() => new WarpOpenOptions({
      // @ts-expect-error exercising runtime validation for JavaScript callers
      persistence,
      graphName: 'no-persistence',
      writerId: 'writer-1',
    })).toThrow(expect.objectContaining({ code: 'E_INVALID_ARG' }));
  });
});
