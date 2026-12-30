import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import GitCoverageRepository from '../../../../scripts/coverage-evidence/GitCoverageRepository.ts';
import runTouchedLineGate from '../../../../scripts/coverage-evidence/TouchedLineGateCommand.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';
import OutputDouble from './OutputDouble.ts';

// Oracle: git-stunts/git-warp#1644. coverage-threshold fails when an added or changed
// executable line or branch has no coverage, and the table goes to its job summary.

const HEAD = 'a'.repeat(40);
const MERGE_BASE = 'b'.repeat(40);
const USAGE = 'usage: CheckTouchedLineCoverage.ts --base <commit-or-branch> --head <commit> --clover <file>\n';
const COVERED_LINE = '<line num="1" count="1" type="stmt"/>';
const DIFF = ['diff --git a/src/Value.ts b/src/Value.ts', '--- a/src/Value.ts', '+++ b/src/Value.ts', '@@ -0,0 +1,2 @@', '+one', '+two', ''].join('\n');

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'touched-line-gate-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Runs the gate on a change of lines 1 and 2, with `lines` as the report of the file. */
function run(lines: string, argv?: readonly string[]) {
  const clover = join(directory, 'clover.xml');
  writeFileSync(clover, `<?xml version="1.0"?>\n<coverage><project><file name="Value.ts" path="/app/src/Value.ts">${lines}</file></project></coverage>`);
  const output = new OutputDouble();
  const errors = new OutputDouble();
  const commands = new FakeCommandRunner((line) => {
    if (line.startsWith('git ls-tree')) return 'src/Value.ts\0';
    return line.startsWith('git merge-base') ? `${MERGE_BASE}\n` : DIFF;
  });
  const code = runTouchedLineGate(argv ?? ['--base', 'origin/main', '--head', HEAD, '--clover', clover],
    { repository: new GitCoverageRepository(commands), output, errors });
  return { code, output: output.text, errors: errors.text, calls: commands.calls };
}

describe('runTouchedLineGate', () => {
  it('prints the table and passes when every touched line and branch is covered', () => {
    const { code, output, errors, calls } = run(`${COVERED_LINE}<line num="2" count="1" type="cond" truecount="2" falsecount="0"/>`);

    expect(code).toBe(0);
    expect(output).toContain(`Touched-line coverage of ${HEAD}, diff from ${MERGE_BASE}, the merge base with origin/main.\n\n| File |`);
    expect(output).toContain('| `src/Value.ts` | 2 | 2 | none | 2/2 |');
    expect(errors).toBe('');
    // A base branch that moved does not change the diff: it starts at the merge base.
    expect(calls).toContain(`git merge-base origin/main^{commit} ${HEAD}^{commit}`);
    expect(calls.some((line) => line.startsWith('git -c core.quotePath=false diff') && line.endsWith(`${MERGE_BASE} ${HEAD}`))).toBe(true);
  });

  it.each([
    ['line', '<line num="2" count="0" type="stmt"/>', '| `src/Value.ts` | 2 | 1 | 2 | none |'],
    ['branch', '<line num="2" count="1" type="cond" truecount="1" falsecount="1"/>', '| `src/Value.ts` | 2 | 2 | none | 1/2 |'],
  ])('prints the table and fails when a touched %s has no coverage', (_kind, line, row) => {
    const { code, output, errors } = run(`${COVERED_LINE}${line}`);

    expect(code).toBe(1);
    expect(output).toContain(row);
    expect(errors).toContain('has no coverage in src/Value.ts.');
  });

  it('passes when only an untouched line has no coverage', () => {
    expect(run(`${COVERED_LINE}<line num="3" count="0" type="stmt"/>`).code).toBe(0);
  });

  it.each([
    ['--base', ['--base', '', '--head', HEAD, '--clover', 'clover.xml']],
    ['--head', ['--base', 'origin/main', '--clover', 'clover.xml']],
    ['--clover', ['--base', 'origin/main', '--head', HEAD]],
  ])('fails with the usage without %s', (_name, argv) => {
    expect(run(COVERED_LINE, argv)).toMatchObject({ code: 1, output: '', errors: USAGE });
  });

  it('fails when the report does not exist', () => {
    const { code, errors } = run(COVERED_LINE, ['--base', 'origin/main', '--head', HEAD, '--clover', join(directory, 'none.xml')]);

    expect(code).toBe(1);
    expect(errors).toContain('ENOENT');
  });
});
