import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import GitCoverageRepository from '../../../../scripts/coverage-evidence/GitCoverageRepository.ts';
import runRaiseRatchetFromCi from '../../../../scripts/coverage-evidence/RaiseRatchetFromCiCommand.ts';
import ArtifactHostDouble from './ArtifactHostDouble.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';
import OutputDouble from './OutputDouble.ts';

// Oracle: git-stunts/git-warp#1297. `npm run coverage:ratchet-from-ci` exits 0 after it raises
// or keeps the threshold, and 1 without a write after any refusal.

const HEAD = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);
const CONFIGURATION = 'export default { test: { coverage: { thresholds: {\n  lines: 93.48,\n  autoUpdate: false,\n} } } };\n';
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Scenario = { readonly pct: number; readonly status?: string; readonly checkout?: string; readonly measured?: string };

async function run(scenario: Scenario) {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-from-ci-command-'));
  directories.push(root);
  const configurationPath = join(root, 'vitest.config.ts');
  writeFileSync(configurationPath, CONFIGURATION);
  const host = new ArtifactHostDouble(HEAD, new Map([
    ['coverage-summary.json', `{"total":{"lines":{"pct":${scenario.pct}}}}`], ['measured-commit.txt', scenario.measured ?? HEAD],
  ]));
  const commands = new FakeCommandRunner((line) => (line.startsWith('git status') ? scenario.status ?? '' : `${scenario.checkout ?? HEAD}\n`));
  const output = new OutputDouble();
  const errors = new OutputDouble();
  const context = { host, repository: new GitCoverageRepository(commands), output, errors };
  const code = await runRaiseRatchetFromCi(['--head', HEAD], context, configurationPath);
  return { code, output: output.text, errors: errors.text, configuration: readFileSync(configurationPath, 'utf8'), calls: commands.calls };
}

describe('runRaiseRatchetFromCi', () => {
  it('raises the threshold from the CI summary and exits 0', async () => {
    const result = await run({ pct: 94.25 });

    expect(result).toMatchObject({ code: 0, errors: '', configuration: CONFIGURATION.replace('93.48', '94.24') });
    expect(result.output).toBe('coverage-ratchet: line ratchet raised from CI-measured 94.25% less one reporting step (run 70)\n');
  });

  it('keeps an attained threshold and exits 0', async () => {
    const result = await run({ pct: 93.49 });

    expect(result).toMatchObject({ code: 0, configuration: CONFIGURATION });
    expect(result.output).toBe(`coverage-ratchet: the threshold already meets the CI measurement of ${HEAD}; unchanged\n`);
  });

  it('exits 1 without a download when the configuration has local changes', async () => {
    const result = await run({ pct: 99, status: ' M vitest.config.ts\n' });

    expect(result).toMatchObject({ code: 1, configuration: CONFIGURATION, output: '' });
    expect(result.errors).toContain('has local changes; commit or set them aside first');
  });

  it('exits 1 without a write when the checkout is at another commit', async () => {
    const result = await run({ pct: 99, checkout: OTHER });

    expect(result).toMatchObject({ code: 1, configuration: CONFIGURATION });
    expect(result.errors).toBe(`coverage-ratchet: the checkout is at ${OTHER}, but CI measured ${HEAD}\n`);
  });

  it('exits 1 without a write when the artifact measured another commit', async () => {
    const result = await run({ pct: 99, measured: OTHER });

    expect(result).toMatchObject({ code: 1, configuration: CONFIGURATION });
    expect(result.errors).toBe(`coverage-ratchet: coverage artifact coverage-${HEAD} measured commit ${OTHER}, not ${HEAD}\n`);
  });
});
