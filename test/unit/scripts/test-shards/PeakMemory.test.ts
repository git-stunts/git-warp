import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PeakMemory from '../../../../scripts/test-shards/PeakMemory.ts';

// Oracle: git-stunts/git-warp#1662 and the cgroup v2 documentation of Linux. The peak memory of a
// shard must stay below 75% of the runner. The page cache is no part of it: the kernel frees it.

const MEBIBYTE = 1024 ** 2;
const GIBIBYTE = 1024 ** 3;
const stat = (anon: number): string => `anon ${String(anon)}\nfile ${String(8 * GIBIBYTE)}\nkernel ${String(256 * MEBIBYTE)}\nshmem ${String(256 * MEBIBYTE)}\n`;

describe('PeakMemory', () => {
  let directory = '';
  beforeEach(() => {
    vi.useFakeTimers();
    directory = mkdtempSync(join(tmpdir(), 'peak-memory-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  });

  it('keeps the largest sample and leaves out the page cache', () => {
    const path = join(directory, 'memory.stat');
    writeFileSync(path, stat(GIBIBYTE));
    const memory = PeakMemory.start(path);
    writeFileSync(path, stat(3.5 * GIBIBYTE));
    vi.advanceTimersByTime(1000);
    writeFileSync(path, stat(GIBIBYTE));
    vi.advanceTimersByTime(1000);

    expect(memory.stop(16 * GIBIBYTE)).toBe('test-memory: peak 4.00 GiB of 16.00 GiB (25%)');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['', 'anon 1\nkernel 2\n', 'anon x\nkernel 2\nshmem 3\n'])('refuses a memory.stat that it cannot read: %j', (text) => {
    expect(() => PeakMemory.heldBytes(text)).toThrow('memory.stat holds no');
  });
});
