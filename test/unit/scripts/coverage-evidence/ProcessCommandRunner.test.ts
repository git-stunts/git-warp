import { describe, expect, it } from 'vitest';

import ProcessCommandRunner from '../../../../scripts/coverage-evidence/ProcessCommandRunner.ts';

// Oracle: git-stunts/git-warp#1297. The coverage evidence adapters run `gh`, `git` and
// `unzip` without a shell; standard output is the result, and a failure throws with the
// command's standard error.

const NODE = process.execPath;
const runner = new ProcessCommandRunner();

describe('ProcessCommandRunner', () => {
  it('returns standard output as text', () => {
    expect(runner.text(NODE, ['-e', 'process.stdout.write("päth\\n")'])).toBe('päth\n');
  });

  it('returns standard output as exact bytes', () => {
    expect([...runner.bytes(NODE, ['-e', 'process.stdout.write(Buffer.from([0, 255, 80, 75]))'])]).toEqual([0, 255, 80, 75]);
  });

  it('passes each argument without a shell', () => {
    expect(runner.text(NODE, ['-e', 'process.stdout.write(process.argv[1])', '$HOME; echo no'])).toBe('$HOME; echo no');
  });

  it('throws with the standard error of a command that exits nonzero', () => {
    expect(() => runner.text(NODE, ['-e', 'process.stderr.write("artifact expired\\n"); process.exit(3)']))
      .toThrow(/ failed: artifact expired$/u);
  });

  it('throws when the command cannot start', () => {
    expect(() => runner.bytes('coverage-evidence-missing-command-1297', [])).toThrow('coverage-evidence-missing-command-1297 could not start');
  });
});
