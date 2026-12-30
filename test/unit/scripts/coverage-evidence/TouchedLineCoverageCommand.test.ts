import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import GitCoverageRepository from '../../../../scripts/coverage-evidence/GitCoverageRepository.ts';
import runTouchedLineCoverage from '../../../../scripts/coverage-evidence/TouchedLineCoverageCommand.ts';
import ArtifactHostDouble, { PULL_REQUEST_BASE } from './ArtifactHostDouble.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';
import OutputDouble from './OutputDouble.ts';

// Oracle: git-stunts/git-warp#1297 and review finding F-9. `npm run coverage:touched` exits 0
// after it prints the table of the exact head, and 1 with a message after any refusal.

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const CLOVER = `<?xml version="1.0" encoding="UTF-8"?>
<coverage generated="1" clover="3.2.0"><project timestamp="1" name="All files">
  <file name="Value.ts" path="/app/src/domain/Value.ts">
    <line num="1" count="1" type="stmt"/>
    <line num="2" count="0" type="stmt"/>
  </file>
</project></coverage>`;
const DIFF = ['diff --git a/src/domain/Value.ts b/src/domain/Value.ts', '--- a/src/domain/Value.ts', '+++ b/src/domain/Value.ts',
  '@@ -0,0 +1,2 @@', '+one', '+two', ''].join('\n');

function git(line: string): string {
  if (line.startsWith('git ls-tree')) return 'src/domain/Value.ts\0';
  if (line.startsWith('git merge-base')) return `${BASE}\n`;
  return DIFF;
}

function run(argv: readonly string[], files: ReadonlyMap<string, string>) {
  const host = new ArtifactHostDouble(HEAD, files);
  const output = new OutputDouble();
  const errors = new OutputDouble();
  const commands = new FakeCommandRunner(git);
  const repository = new GitCoverageRepository(commands);
  return { host, output, errors, commands, code: runTouchedLineCoverage(argv, { host, repository, output, errors }) };
}

const ARTIFACT = new Map([['clover.xml', CLOVER], ['measured-commit.txt', `${HEAD}\n`]]);

describe('runTouchedLineCoverage', () => {
  it('prints the touched-line table of the exact head and exits 0', async () => {
    const { host, output, errors, code } = run(['--head', HEAD, '--pr', '1301'], ARTIFACT);

    expect(await code).toBe(0);
    expect(output.text).toContain(`Touched-line coverage of ${HEAD} from CI run 70 (artifact coverage-${HEAD}), `
      + `diff from ${BASE}, the merge base with ${PULL_REQUEST_BASE}.`);
    expect(output.text).toContain('| `src/domain/Value.ts` | 2 | 1 | 2 | none |');
    expect(errors.text).toBe('');
    expect(existsSync(host.downloads[0] ?? '')).toBe(false);
  });

  // Oracle: git-stunts/git-warp#1304. A stale local base branch cannot change the pull request's diff.
  it.each([
    ['the pull request base commit', ['--pr', '1301'], PULL_REQUEST_BASE],
    ['origin/main without a pull request', [], 'origin/main'],
  ])('takes the merge base with %s', async (_label, pullRequest, base) => {
    const { commands, code } = run(['--head', HEAD, ...pullRequest], ARTIFACT);

    expect(await code).toBe(0);
    expect(commands.calls).toContain(`git merge-base ${base}^{commit} ${HEAD}^{commit}`);
  });

  it('exits 1 with the refusal when the artifact measured another commit', async () => {
    const { output, errors, code } = run(['--head', HEAD], new Map([['clover.xml', CLOVER], ['measured-commit.txt', BASE]]));

    expect(await code).toBe(1);
    expect(errors.text).toBe(`coverage-touched: coverage artifact coverage-${HEAD} measured commit ${BASE}, not ${HEAD}\n`);
    expect(output.text).toBe('');
  });

  it('exits 1 when the artifact has no clover report', async () => {
    const { errors, code } = run(['--head', HEAD], new Map([['measured-commit.txt', HEAD]]));

    expect(await code).toBe(1);
    expect(errors.text).toBe(`coverage-touched: artifact coverage-${HEAD} has no clover.xml\n`);
  });

  it('exits 1 with the usage for invalid arguments', async () => {
    const { errors, code } = run(['--sha', HEAD], ARTIFACT);

    expect(await code).toBe(1);
    expect(errors.text).toBe('usage: npm run coverage:touched -- --head <full-sha> [--pr <number>]\n');
  });
});
