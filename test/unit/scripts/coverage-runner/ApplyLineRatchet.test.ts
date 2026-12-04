import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyLineRatchet } from '../../../../scripts/coverage-runner/ApplyLineRatchet.ts';

// Oracle: git-stunts/git-warp#1133 and #1297. The local runner and coverage:ratchet-from-ci
// share this write: one reporting step below the measurement, never lower, written
// atomically, and never over a configuration that changed since the baseline.

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync), unlinkSync: vi.fn(actual.unlinkSync) };
});

const CONFIGURATION = 'export default { test: { coverage: { thresholds: {\n  lines: 93.48,\n  autoUpdate: false,\n} } } };\n';
const directories: string[] = [];

afterEach(() => {
  vi.mocked(renameSync).mockReset();
  vi.mocked(unlinkSync).mockReset();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function workspace(pct: number) {
  const root = mkdtempSync(join(tmpdir(), 'apply-line-ratchet-'));
  directories.push(root);
  const configurationPath = join(root, 'vitest.config.ts');
  const summaryPath = join(root, 'coverage-summary.json');
  writeFileSync(configurationPath, CONFIGURATION);
  writeFileSync(summaryPath, `{"total":{"lines":{"pct":${pct}}}}`);
  return { configurationPath, summaryPath, candidate: `${configurationPath}.coverage-candidate` };
}

async function passThrough() {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(renameSync).mockImplementation(actual.renameSync);
  vi.mocked(unlinkSync).mockImplementation(actual.unlinkSync);
}

describe('applyLineRatchet', () => {
  it('raises the threshold to one reporting step below the measurement', async () => {
    await passThrough();
    const { configurationPath, summaryPath, candidate } = workspace(94.25);

    expect(await applyLineRatchet(configurationPath, CONFIGURATION, summaryPath)).toBe(94.25);
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION.replace('93.48', '94.24'));
    expect(existsSync(candidate)).toBe(false);
  });

  it('returns null and writes nothing when the threshold already meets the candidate', async () => {
    const { configurationPath, summaryPath } = workspace(93.49);

    expect(await applyLineRatchet(configurationPath, CONFIGURATION, summaryPath)).toBeNull();
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
    expect(renameSync).not.toHaveBeenCalled();
  });

  it('refuses a configuration that changed since the baseline', async () => {
    const { configurationPath, summaryPath } = workspace(99);
    writeFileSync(configurationPath, `${CONFIGURATION}// edited\n`);

    await expect(applyLineRatchet(configurationPath, CONFIGURATION, summaryPath)).rejects.toThrow('configuration changed during the run');
    expect(readFileSync(configurationPath, 'utf8')).toBe(`${CONFIGURATION}// edited\n`);
  });

  it('removes its candidate and rethrows when the replacement fails', async () => {
    await passThrough();
    vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('controlled replacement failure'); });
    const { configurationPath, summaryPath, candidate } = workspace(99);

    await expect(applyLineRatchet(configurationPath, CONFIGURATION, summaryPath)).rejects.toThrow('controlled replacement failure');
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
    expect(existsSync(candidate)).toBe(false);
  });

  it('reports both failures when the candidate can be neither moved nor removed', async () => {
    vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('controlled replacement failure'); });
    vi.mocked(unlinkSync).mockImplementationOnce(() => { throw new Error('controlled cleanup failure'); });
    const { configurationPath, summaryPath, candidate } = workspace(99);
    const failure = await applyLineRatchet(configurationPath, CONFIGURATION, summaryPath).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ message: 'coverage-ratchet: replacement and candidate cleanup failed' });
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
    expect(existsSync(candidate)).toBe(true);
  });
});
