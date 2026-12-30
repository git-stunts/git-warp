import { describe, expect, it } from 'vitest';

import configuration from '../../../../vitest.config.ts';
import { COVERAGE_EXCLUDE, COVERAGE_INCLUDE, isMeasured } from '../../../../scripts/coverage-evidence/CoverageFiles.ts';

// Oracle: git-stunts/git-warp#1653. The gate expects in the report the files that Vitest measures.

describe('CoverageFiles', () => {
  it('holds the patterns that Vitest uses', () => {
    expect(configuration.test?.coverage).toMatchObject({ include: COVERAGE_INCLUDE, exclude: COVERAGE_EXCLUDE });
  });

  it.each([
    ['src/index.ts', true],
    ['src/domain/api/Lane.ts', true],
    ['src/ports/ClockPort.ts', false],
    // Oracle: git-stunts/git-warp#1666. Vitest measures a file or directory whose name starts with a dot.
    ['src/.hidden.ts', true],
    ['src/.hidden/Lane.ts', true],
    ['src/ports/.hidden/ClockPort.ts', false],
    ['src/.globals.d.ts', false],
    ['.src/index.ts', false],
    ['src/ports/nested/ClockPort.ts', false],
    ['src/globals.d.ts', false],
    ['src/domain/globals.d.ts', false],
    ['src/domain/README.md', false],
    ['scripts/src/a.ts', false],
    ['test/unit/a.test.ts', false],
  ])('%s: %j', (path, measured) => {
    expect(isMeasured(path)).toBe(measured);
  });
});
