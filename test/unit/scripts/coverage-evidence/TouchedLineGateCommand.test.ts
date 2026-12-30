import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import GitCoverageRepository from '../../../../scripts/coverage-evidence/GitCoverageRepository.ts';
import runTouchedLineGate from '../../../../scripts/coverage-evidence/TouchedLineGateCommand.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';
import OutputDouble from './OutputDouble.ts';
import reportJson, { type ReportFile } from './reportJson.ts';

// Oracle: git-stunts/git-warp#1644. coverage-threshold fails when an added or changed
// executable line or branch has no coverage, and the table goes to its job summary.

const HEAD = 'a'.repeat(40);
const MERGE_BASE = 'b'.repeat(40);
const USAGE = 'usage: CheckTouchedLineCoverage.ts --base <commit-or-branch> --head <commit> --report <coverage-final.json>\n';
const FIRST = [1, 0, null, 1] as const;
const COVERED: ReportFile = { statements: [FIRST] };
const DIFF = ['diff --git a/src/Value.ts b/src/Value.ts', '--- a/src/Value.ts', '+++ b/src/Value.ts', '@@ -0,0 +1,2 @@', '+one', '+two', ''].join('\n');

/** Line 2 is an `if` without an `else` that `elseHits` tests skip. */
const withBranch = (elseHits: number): ReportFile => ({
  statements: [FIRST, [2, 0, null, 1]], branches: [{ type: 'if', at: [2, 0, null, 1], arms: [[2, 0, null, 1], elseHits] }],
});

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'touched-line-gate-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Runs the gate on a change of lines 1 and 2 of `src/Value.ts`, with `file` as the entry of `reported` in the report. */
function run(file: ReportFile, argv?: readonly string[], reported = 'src/Value.ts') {
  const report = join(directory, 'coverage-final.json');
  writeFileSync(report, reportJson({ [`/app/${reported}`]: file }));
  const output = new OutputDouble();
  const errors = new OutputDouble();
  const commands = new FakeCommandRunner((line) => {
    if (line.startsWith('git ls-tree')) return 'src/Value.ts\0src/Other.ts\0';
    if (line.startsWith('git cat-file')) return 'one\ntwo\nthree\n';
    return line.startsWith('git merge-base') ? `${MERGE_BASE}\n` : DIFF;
  });
  const code = runTouchedLineGate(argv ?? ['--base', 'origin/main', '--head', HEAD, '--report', report],
    { repository: new GitCoverageRepository(commands), output, errors });
  return { code, output: output.text, errors: errors.text, calls: commands.calls };
}

describe('runTouchedLineGate', () => {
  it('prints the table and passes when every touched line and branch is covered', () => {
    const { code, output, errors, calls } = run(withBranch(1));

    expect(code).toBe(0);
    expect(output).toContain(`Touched-line coverage of ${HEAD}, diff from ${MERGE_BASE}, the merge base with origin/main.\n\n| File |`);
    expect(output).toContain('| `src/Value.ts` | 2 | 2 | none | 2/2 |');
    expect(errors).toBe('');
    // A base branch that moved does not change the diff: it starts at the merge base.
    expect(calls).toContain(`git merge-base origin/main^{commit} ${HEAD}^{commit}`);
    expect(calls.some((line) => line.startsWith('git -c core.quotePath=false diff') && line.endsWith(`${MERGE_BASE} ${HEAD}`))).toBe(true);
  });

  it.each<[string, ReportFile, string]>([
    ['line', { statements: [FIRST, [2, 0, null, 0]] }, '| `src/Value.ts` | 2 | 1 | 2 | none |'],
    ['branch', withBranch(0), '| `src/Value.ts` | 2 | 2 | none | 1/2 |'],
  ])('prints the table and fails when a touched %s has no coverage', (_kind, file, row) => {
    const { code, output, errors } = run(file);

    expect(code).toBe(1);
    expect(output).toContain(row);
    expect(errors).toContain('has no coverage in src/Value.ts.');
  });

  it('passes when only an untouched line has no coverage', () => {
    expect(run({ statements: [FIRST, [3, 0, null, 0]] }).code).toBe(0);
  });

  // Oracle: git-stunts/git-warp#1653.
  it('names the file, the line and the remedy for a count below zero on a touched line', () => {
    const { code, output, errors } = run(withBranch(-1));

    expect(code).toBe(1);
    expect(output).toContain('| `src/Value.ts` | 2 | 2 | none | 1/2 |');
    expect(output).toContain('- `src/Value.ts` line 2\n');
    expect(errors).toContain('a missing else has a count below zero at src/Value.ts:2. ');
    expect(errors).toContain('Put the `await` in a statement of its own.');
  });

  it('passes with a count below zero on an untouched line', () => {
    const { code, output, errors } = run({ statements: [FIRST], branches: [{ type: 'if', at: [3, 0, null, 1], arms: [[3, 0, null, 1], -1] }] });

    expect(code).toBe(0);
    expect(output).not.toContain('below zero');
    expect(errors).toBe('');
  });

  it('fails when the report misses a touched file that the coverage run measures', () => {
    const { code, output, errors } = run(COVERED, undefined, 'src/Other.ts');

    expect(code).toBe(1);
    expect(output).toContain('missing from the report:\n\n- `src/Value.ts`\n');
    expect(errors).toBe('touched-line gate: the report has no src/Value.ts, which the coverage run measures. '
      + 'Remove a comment that makes the coverage run ignore the file.\n');
  });

  it.each([
    ['--base', ['--base', '', '--head', HEAD, '--report', 'coverage-final.json']],
    ['--head', ['--base', 'origin/main', '--report', 'coverage-final.json']],
    ['--report', ['--base', 'origin/main', '--head', HEAD]],
  ])('fails with the usage without %s', (_name, argv) => {
    expect(run(COVERED, argv)).toMatchObject({ code: 1, output: '', errors: USAGE });
  });

  it('fails when the report does not exist', () => {
    const { code, errors } = run(COVERED, ['--base', 'origin/main', '--head', HEAD, '--report', join(directory, 'none.json')]);

    expect(code).toBe(1);
    expect(errors).toContain('ENOENT');
  });
});
