import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Oracle: git-stunts/git-warp#1297. After a complete ratchet run, scripts/RunCoverageTests.ts
// hands the fresh summary to the shared applyLineRatchet write and reports a raise. The
// end-to-end runner behavior is in coverage-runner.test.ts; this test runs the moved call
// in process so that its lines are measured.

const doubles = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock('../../../scripts/RequireDockerTests.ts', () => ({}));
vi.mock('../../../scripts/coverage-runner/ApplyLineRatchet.ts', () => ({ applyLineRatchet: doubles.apply }));
vi.mock('../../../scripts/coverage-ratchet.ts', () => ({ coverageRunCompleted: () => true }));
vi.mock('vitest/node', () => ({
  parseCLI: () => ({ filter: [], options: {} }),
  createVitest: async () => await Promise.resolve({
    getRelevantTestSpecifications: async () => await Promise.resolve([]),
    start: async () => await Promise.resolve({ testModules: [], unhandledErrors: [] }),
    close: async () => { await Promise.resolve(); },
    logger: { error: () => undefined },
    state: { getUnhandledErrors: () => [] },
    config: { coverage: { reportsDirectory: 'coverage-double' } },
  }),
}));

const originalArgv = process.argv;

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = 0;
  vi.restoreAllMocks();
  doubles.apply.mockReset();
  vi.resetModules();
});

async function runRatchet(): Promise<string[]> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  process.argv = [process.execPath, 'RunCoverageTests.ts', 'ratchet'];
  await import('../../../scripts/RunCoverageTests.ts');
  return log.mock.calls.map((call) => String(call[0]));
}

describe('RunCoverageTests ratchet step', () => {
  it('applies the shared ratchet write to the fresh summary and reports the raise', async () => {
    doubles.apply.mockResolvedValueOnce(94.25);
    const lines = await runRatchet();

    expect(doubles.apply).toHaveBeenLastCalledWith(resolve('vitest.config.ts'), expect.any(String),
      resolve('coverage-double', 'coverage-summary.json'));
    expect(lines.at(-1)).toBe('coverage-tests: completed full-suite line ratchet raised from measured 94.25% less one reporting step');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('reports nothing more when the threshold already meets the measurement', async () => {
    doubles.apply.mockResolvedValueOnce(null);
    const lines = await runRatchet();

    expect(doubles.apply).toHaveBeenCalledTimes(1);
    expect(lines.at(-1)).toBe('coverage-tests: complete (0 files); zero errors');
    expect(process.exitCode ?? 0).toBe(0);
  });
});
