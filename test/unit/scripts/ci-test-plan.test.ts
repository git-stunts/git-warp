import { describe, expect, it } from 'vitest';

import CiTestPlan, { type UnitTestSource } from '../../../scripts/ci/CiTestPlan.ts';

const SOURCES: readonly UnitTestSource[] = Object.freeze([
  { path: 'test/unit/docs/sync-topic.test.ts', text: "readFileSync(repoPath('docs/topics/sync.md'))" },
  { path: 'test/unit/docs/topology.test.ts', text: "readdirSync(join(ROOT, 'docs'))" },
  { path: 'test/unit/changelog.test.ts', text: "new URL('../../CHANGELOG.md', import.meta.url)" },
  { path: 'test/unit/markdown-glob.test.ts', text: "git(['ls-files', '*.md'])" },
  { path: 'test/unit/domain/reducer.test.ts', text: "import JoinReducer from '../../../src/domain/services/JoinReducer.ts'" },
  { path: 'test/unit/near-miss.test.ts', text: "const label = 'mydocs'; const other = 'CHANGELOG.mdx';" },
]);

describe('CiTestPlan', () => {
  it('runs everything for an event that is not a pull request', () => {
    expect(CiTestPlan.full().mode).toBe('full');
    expect(CiTestPlan.full().needsWesley).toBe(true);
    expect(CiTestPlan.full().needsDockerSmoke).toBe(true);
    expect(CiTestPlan.full().toOutputLines()).toEqual([
      'mode=full',
      'unit_tests=',
      'needs_wesley=true',
      'needs_docker_smoke=true',
    ]);
  });

  it('skips Wesley and Docker smoke surfaces on docs-only and pure-test PRs', () => {
    const docs = CiTestPlan.fromChangedPaths(['docs/topics/sync.md'], SOURCES);
    expect(docs.needsWesley).toBe(false);
    expect(docs.needsDockerSmoke).toBe(false);

    const testOnly = CiTestPlan.fromChangedPaths(['test/unit/domain/reducer.test.ts'], SOURCES);
    expect(testOnly.mode).toBe('full');
    expect(testOnly.needsWesley).toBe(false);
    expect(testOnly.needsDockerSmoke).toBe(false);
  });

  it('enables Wesley and Docker smoke gates when relevant surfaces change', () => {
    const srcChange = CiTestPlan.fromChangedPaths(['src/domain/services/JoinReducer.ts'], SOURCES);
    expect(srcChange.needsWesley).toBe(false);
    expect(srcChange.needsDockerSmoke).toBe(true);

    const schemaChange = CiTestPlan.fromChangedPaths(['schema/vocabulary.graphql'], SOURCES);
    expect(schemaChange.needsWesley).toBe(true);

    const lockChange = CiTestPlan.fromChangedPaths(['package-lock.json'], SOURCES);
    expect(lockChange.needsWesley).toBe(true);
    expect(lockChange.needsDockerSmoke).toBe(true);

    const workflowChange = CiTestPlan.fromChangedPaths(['.github/workflows/ci.yml'], SOURCES);
    expect(workflowChange.needsWesley).toBe(true);
    expect(workflowChange.needsDockerSmoke).toBe(true);
  });

  it('runs only the unit tests that read a changed document', () => {
    const plan = CiTestPlan.fromChangedPaths(['docs/topics/sync.md'], SOURCES);

    expect(plan.mode).toBe('docs');
    expect(plan.unitTests).toEqual([
      'test/unit/docs/sync-topic.test.ts',
      'test/unit/docs/topology.test.ts',
      'test/unit/markdown-glob.test.ts',
    ]);
  });

  it('selects tests that name a root document through a relative URL', () => {
    const plan = CiTestPlan.fromChangedPaths(['CHANGELOG.md'], SOURCES);

    expect(plan.unitTests).toEqual(['test/unit/changelog.test.ts', 'test/unit/markdown-glob.test.ts']);
  });

  it('does not match a path that only appears inside a longer name', () => {
    const plan = CiTestPlan.fromChangedPaths(['CHANGELOG.md'], SOURCES);

    expect(plan.unitTests).not.toContain('test/unit/near-miss.test.ts');
  });

  it('runs everything when any changed path is not a document', () => {
    expect(CiTestPlan.fromChangedPaths(['docs/topics/sync.md', 'src/domain/services/JoinReducer.ts'], SOURCES).mode)
      .toBe('full');
    expect(CiTestPlan.fromChangedPaths(['package-lock.json'], SOURCES).mode).toBe('full');
    expect(CiTestPlan.fromChangedPaths(['.github/workflows/ci.yml'], SOURCES).mode).toBe('full');
  });

  it('treats Markdown under test/ as test input, not as a document', () => {
    expect(CiTestPlan.isDocument('test/fixtures/sample.md')).toBe(false);
    expect(CiTestPlan.fromChangedPaths(['test/fixtures/sample.md'], SOURCES).mode).toBe('full');
  });

  it('classifies documents by root, file, and Markdown suffix', () => {
    expect(CiTestPlan.isDocument('docs/assets/diagram.svg')).toBe(true);
    expect(CiTestPlan.isDocument('.github/ISSUE_TEMPLATE/bug.md')).toBe(true);
    expect(CiTestPlan.isDocument('LICENSE')).toBe(true);
    expect(CiTestPlan.isDocument('NOTICE')).toBe(true);
    expect(CiTestPlan.isDocument('README.md')).toBe(true);
    expect(CiTestPlan.isDocument('scripts/hooks/pre-push')).toBe(false);
    expect(CiTestPlan.isDocument('docker/Dockerfile.node22-slim')).toBe(false);
  });

  it('runs everything for an empty change', () => {
    expect(CiTestPlan.fromChangedPaths([], SOURCES).mode).toBe('full');
    expect(CiTestPlan.fromChangedPaths([''], SOURCES).mode).toBe('full');
  });

  it('runs everything when a non-unit test source runs a changed document', () => {
    const helpers: readonly UnitTestSource[] = [
      { path: 'test/helpers/WriterChainSeed.ts', text: "readFileSync(join(ROOT, 'docs/topics/sync.md'), 'utf8')" },
    ];

    expect(CiTestPlan.fromChangedPaths(['docs/topics/sync.md'], SOURCES, helpers).mode).toBe('full');
    expect(CiTestPlan.fromChangedPaths(['docs/topics/attachments.md'], SOURCES, [
      { path: 'test/helpers/Other.ts', text: "readFileSync('README.md')" },
    ]).mode).toBe('docs');
  });

  it('never narrows the plan when another path is added', () => {
    const base = ['docs/topics/sync.md'];
    const extras = ['README.md', 'LICENSE', 'src/index.ts', 'docs/a.md', 'test/x.md', 'unknown.bin', ''];
    const before = CiTestPlan.fromChangedPaths(base, SOURCES);

    for (const extra of extras) {
      const after = CiTestPlan.fromChangedPaths([...base, extra], SOURCES);
      if (after.mode === 'docs') {
        expect(after.unitTests).toEqual(expect.arrayContaining([...before.unitTests]));
      } else {
        expect(after.mode).toBe('full');
      }
    }
  });

  it('freezes the plan', () => {
    const plan = CiTestPlan.fromChangedPaths(['docs/topics/sync.md'], SOURCES);

    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.unitTests)).toBe(true);
  });
});
