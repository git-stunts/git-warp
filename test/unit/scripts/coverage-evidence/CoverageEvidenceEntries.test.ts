import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Oracle: git-stunts/git-warp#1297. Each npm entry script passes its arguments and the real
// adapters to its command, and the command's result becomes the process exit code.

const commands = vi.hoisted(() => ({ touched: vi.fn(), ratchet: vi.fn(), gate: vi.fn() }));
vi.mock('../../../../scripts/coverage-evidence/TouchedLineCoverageCommand.ts', () => ({ default: commands.touched }));
vi.mock('../../../../scripts/coverage-evidence/RaiseRatchetFromCiCommand.ts', () => ({ default: commands.ratchet }));
vi.mock('../../../../scripts/coverage-evidence/TouchedLineGateCommand.ts', () => ({ default: commands.gate }));

const HEAD = 'a'.repeat(40);
const originalArgv = process.argv;

afterEach(() => {
  process.argv = originalArgv;
  process.exitCode = 0;
  vi.resetModules();
});

describe('coverage evidence entry scripts', () => {
  it.each([0, 1])('coverage:touched passes its arguments and sets exit code %i', async (exitCode) => {
    commands.touched.mockResolvedValueOnce(exitCode);
    process.argv = [process.execPath, 'TouchedLineCoverage.ts', '--head', HEAD];
    await import('../../../../scripts/coverage-evidence/TouchedLineCoverage.ts');

    expect(process.exitCode).toBe(exitCode);
    expect(commands.touched).toHaveBeenLastCalledWith(['--head', HEAD], expect.objectContaining({ output: process.stdout, errors: process.stderr }));
    const [, context] = commands.touched.mock.lastCall ?? [];
    await expectRealAdapters(context);
  });

  it.each([0, 1])('coverage:ratchet-from-ci passes its arguments and vitest.config.ts and sets exit code %i', async (exitCode) => {
    commands.ratchet.mockResolvedValueOnce(exitCode);
    process.argv = [process.execPath, 'RaiseRatchetFromCi.ts', '--head', HEAD, '--pr', '7'];
    await import('../../../../scripts/coverage-evidence/RaiseRatchetFromCi.ts');

    expect(process.exitCode).toBe(exitCode);
    expect(commands.ratchet).toHaveBeenLastCalledWith(['--head', HEAD, '--pr', '7'],
      expect.objectContaining({ output: process.stdout, errors: process.stderr }), resolve('vitest.config.ts'));
    const [, context] = commands.ratchet.mock.lastCall ?? [];
    await expectRealAdapters(context);
  });

  it.each([0, 1])('CheckTouchedLineCoverage.ts passes its arguments and sets exit code %i', async (exitCode) => {
    commands.gate.mockReturnValueOnce(exitCode);
    process.argv = [process.execPath, 'CheckTouchedLineCoverage.ts', '--head', HEAD];
    await import('../../../../scripts/coverage-evidence/CheckTouchedLineCoverage.ts');

    expect(process.exitCode).toBe(exitCode);
    expect(commands.gate).toHaveBeenLastCalledWith(['--head', HEAD], expect.objectContaining({ output: process.stdout, errors: process.stderr }));
    const [, context] = commands.gate.mock.lastCall ?? [];
    const { default: GitCoverageRepository } = await import('../../../../scripts/coverage-evidence/GitCoverageRepository.ts');
    expect(context.repository).toBeInstanceOf(GitCoverageRepository);
  });
});

/** The adapters are the classes of the current module registry, which the entry script just loaded. */
async function expectRealAdapters(context: { host: object; repository: object }): Promise<void> {
  const { default: GhCoverageArtifactHost } = await import('../../../../scripts/coverage-evidence/GhCoverageArtifactHost.ts');
  const { default: GitCoverageRepository } = await import('../../../../scripts/coverage-evidence/GitCoverageRepository.ts');
  expect(context.host).toBeInstanceOf(GhCoverageArtifactHost);
  expect(context.repository).toBeInstanceOf(GitCoverageRepository);
}
