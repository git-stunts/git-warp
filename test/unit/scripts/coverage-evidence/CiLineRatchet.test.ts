import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import raiseLineRatchetFromCi from '../../../../scripts/coverage-evidence/CiLineRatchet.ts';
import CoverageArtifact from '../../../../scripts/coverage-evidence/CoverageArtifact.ts';
import CoverageArtifactDownload from '../../../../scripts/coverage-evidence/CoverageArtifactDownload.ts';
import CoverageArtifactRefusal from '../../../../scripts/coverage-evidence/CoverageArtifactRefusal.ts';

// Oracle: git-stunts/git-warp#1297 and #1133. A CI coverage summary raises the ratchet with
// the same rule as a local run (one reporting step below the measurement, never lower),
// and only on a checkout of the head that CI measured.

const HEAD = 'c'.repeat(40);
const CONFIGURATION = 'export default { test: { coverage: { thresholds: {\n  lines: 93.48,\n  autoUpdate: false,\n} } } };\n';
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function workspace(summary: string) {
  const root = mkdtempSync(join(tmpdir(), 'ci-line-ratchet-'));
  directories.push(root);
  const configurationPath = join(root, 'vitest.config.ts');
  writeFileSync(configurationPath, CONFIGURATION);
  writeFileSync(join(root, 'coverage-summary.json'), summary);
  const artifact = new CoverageArtifact({ id: 3, name: `coverage-${HEAD}`, runId: 30, headSha: HEAD, expired: false });
  return { configurationPath, download: new CoverageArtifactDownload({ artifact, directory: root, base: 'origin/main' }) };
}

describe('raiseLineRatchetFromCi', () => {
  it('raises the line threshold to one reporting step below the CI measurement', async () => {
    const { configurationPath, download } = workspace('{"total":{"lines":{"pct":94.25}}}');

    expect(await raiseLineRatchetFromCi(download, { checkoutHead: HEAD, configurationPath })).toBe(94.25);
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION.replace('93.48', '94.24'));
  });

  it('leaves an attained threshold unchanged', async () => {
    const { configurationPath, download } = workspace('{"total":{"lines":{"pct":93.49}}}');

    expect(await raiseLineRatchetFromCi(download, { checkoutHead: HEAD, configurationPath })).toBeNull();
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
  });

  it('refuses a checkout at another head without a write', async () => {
    const { configurationPath, download } = workspace('{"total":{"lines":{"pct":99}}}');
    const result = await raiseLineRatchetFromCi(download, { checkoutHead: 'd'.repeat(40), configurationPath });

    expect(result).toBeInstanceOf(CoverageArtifactRefusal);
    expect(result).toMatchObject({ reason: `the checkout is at ${'d'.repeat(40)}, but CI measured ${HEAD}` });
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
  });

  it('refuses an invalid CI summary without a write', async () => {
    const { configurationPath, download } = workspace('{"total":{"lines":{"pct":101}}}');

    await expect(raiseLineRatchetFromCi(download, { checkoutHead: HEAD, configurationPath })).rejects.toThrow();
    expect(readFileSync(configurationPath, 'utf8')).toBe(CONFIGURATION);
  });
});
