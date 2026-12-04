import { describe, expect, it } from 'vitest';

import parseCoverageEvidenceArguments from '../../../../scripts/coverage-evidence/CoverageEvidenceArguments.ts';

const HEAD = 'e'.repeat(40);
const USAGE = 'usage: coverage --head <full-sha> [--pr <number>]';

describe('parseCoverageEvidenceArguments', () => {
  it('reads a head and an optional pull request number in any order', () => {
    expect(parseCoverageEvidenceArguments(['--head', HEAD], USAGE)).toMatchObject({ head: HEAD, pullRequest: null });
    expect(parseCoverageEvidenceArguments(['--pr', '1297', '--head', HEAD], USAGE)).toMatchObject({ head: HEAD, pullRequest: 1297 });
  });

  it.each([
    [[]],
    [['--pr', '1']],
    [['--head']],
    [['--head', HEAD, '--head', HEAD]],
    [['--head', HEAD, '--base', 'main']],
  ])('refuses %j with the usage', (argv) => {
    expect(() => parseCoverageEvidenceArguments(argv, USAGE)).toThrow(USAGE);
  });

  it.each(['12a', '-1', '1.5'])('refuses pull request %s', (pullRequest) => {
    expect(() => parseCoverageEvidenceArguments(['--head', HEAD, '--pr', pullRequest], USAGE))
      .toThrow('coverage-artifact: invalid pull request number');
  });
});
