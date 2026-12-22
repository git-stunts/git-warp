import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import packageJson from '../../../package.json' with { type: 'json' };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const CONVERGENCE = 'test/integration/application/WriterFrontierConvergence.integration.test.ts';
const ATTACHMENT = 'test/integration/api/content-attachment.test.ts';
const CONTRACT = 'test/contract/NeighborProviderPort.contract.test.ts';
/** The jobs that report a required check for the jobs they need. */
const AGGREGATE_JOBS = Object.freeze(['type-firewall', 'test-node', 'coverage-threshold']);

describe('CI Node test lanes', () => {
  it('runs every integration file in exactly one lane', () => {
    const shard = packageJson.scripts['test:integration:shard'];
    const runner = readFileSync(join(ROOT, 'scripts/RunIntegrationShard.ts'), 'utf8');

    expect(shard).toContain('node scripts/RunIntegrationShard.ts');
    expect(runner).toContain("const INTEGRATION_LANE = 'test/integration';");
    expect(runner).toContain(`'${ATTACHMENT}',`);
    expect(runner).toContain(`'${CONVERGENCE}',`);
    expect(packageJson.scripts['test:integration:convergence']).toContain(CONVERGENCE);
    expect(packageJson.scripts['test:integration:attachment-bats']).toContain(`${ATTACHMENT} --maxWorkers=1`);
  });

  it('keeps the neighbor-provider contract suite and BATS in pull request CI', () => {
    const lane = packageJson.scripts['test:integration:attachment-bats'];

    expect(lane).toContain(`vitest run ${CONTRACT}`);
    expect(lane).toContain('bats test/bats/');
  });

  it('invokes every lane from the workflow and aggregates them as test-node (22)', () => {
    expect(jobSection('test-integration')).toContain('shard: [1, 2]\n');
    expect(WORKFLOW).toContain('run: npm run test:integration:shard -- ${{ matrix.shard }}/2');
    expect(WORKFLOW).toContain('run: npm run test:integration:convergence');
    expect(WORKFLOW).toContain('run: npm run test:integration:attachment-bats');
    expect(WORKFLOW).toContain('name: test-node (22)');
    expect(WORKFLOW).toContain('needs: [changes, test-integration, test-convergence, test-attachment-bats, test-docs-units]');
  });

  // Oracle: git-stunts/git-warp#1341 and docs/operations/scale-verification.md. The full-scale
  // witnesses run in their own lane, on a schedule and on demand, and in no pull request lane.
  it('runs the full-scale witnesses in the scale-verification lane only', () => {
    const scale = readFileSync(join(ROOT, '.github/workflows/scale.yml'), 'utf8');

    expect(packageJson.scripts['test:scale']).toContain('vitest run test/scale');
    expect(scale).toContain('run: npm run test:scale');
    expect(scale).toMatch(/^ {2}schedule:\n {4}- cron: '[^']+'$/mu);
    expect(scale).toContain('\n  workflow_dispatch:\n');
    expect(scale).not.toContain('pull_request');
    expect(WORKFLOW).not.toContain('test:scale');
    expect(WORKFLOW).not.toContain('test/scale');
    for (const lane of [
      'test:integration:shard', 'test:integration:convergence', 'test:integration:attachment-bats',
      'test:coverage:ci', 'test:coverage:shard',
    ]) {
      expect(packageJson.scripts[lane]).not.toContain('test/scale');
    }
    expect(readFileSync(join(ROOT, 'scripts/RunCoverageTests.ts'), 'utf8')).not.toContain('test/scale');
  });

  it('runs the unit suite once, in the coverage shards', () => {
    expect(WORKFLOW).toContain('run: npm run test:coverage:shard -- ${{ matrix.shard }}/4');
    expect(WORKFLOW).not.toContain('run: npm run test:coverage:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:node22:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:local');
  });

  // Oracle: git-stunts/git-warp#1327. Every shard runs, hands its blob report to
  // coverage-threshold under the head's name, and the merge reads exactly that shard count.
  it('merges exactly the shards it runs, and fails rather than skips after a failed shard', () => {
    const shards = jobSection('coverage-shard');
    const merge = jobSection('coverage-threshold');

    expect(shards).toContain('shard: [1, 2, 3, 4]\n');
    expect(shards).toContain('fail-fast: false');
    expect(shards).toContain('name: coverage-shard-${{ github.event.pull_request.head.sha || github.sha }}-${{ matrix.shard }}');
    expect(shards).toContain('path: coverage-shards/blob-${{ matrix.shard }}-4.json');
    expect(shards).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}');
    expect(merge).toContain('needs: [changes, coverage-shard]');
    expect(merge).toContain("if: ${{ !cancelled() && needs.changes.outputs.mode != 'docs' }}");
    expect(merge).toContain('test "$SHARDS" = success');
    expect(merge).toMatch(/uses: actions\/download-artifact@[0-9a-f]{40}\b/u);
    expect(merge).toContain('pattern: coverage-shard-${{ github.event.pull_request.head.sha || github.sha }}-*');
    expect(merge).toContain('run: npm run test:coverage:merge -- 4');
    expect(packageJson.scripts['test:coverage:shard']).toContain('node scripts/RunCoverageTests.ts shard');
    expect(packageJson.scripts['test:coverage:merge']).toBe('bash scripts/run-coverage-merge.sh');
  });

  // Oracle: git-stunts/git-warp#1297. Touched-line evidence and the ratchet read the CI
  // report of the exact head. Failed jobs must never publish under that name.
  it('uploads the coverage report of the exact head from coverage-threshold', () => {
    const job = jobSection('coverage-threshold');
    const upload = job.slice(job.indexOf('run: npm run test:coverage:merge'));

    expect(upload).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}\b/u);
    expect(upload).not.toContain('always()');
    expect(upload).toContain('if: ${{ success() }}\n        uses: actions/upload-artifact@');
    expect(upload).toContain('json.loads(Path("coverage/coverage-summary.json").read_text())');
    expect(upload).toContain('ET.parse("coverage/clover.xml")');
    expect(upload).toContain('name: coverage-${{ github.event.pull_request.head.sha || github.sha }}');
    expect(upload).toContain('coverage/clover.xml');
    expect(upload).toContain('coverage/coverage-summary.json');
    expect(upload).toContain('if-no-files-found: error');
    expect(upload).toMatch(/retention-days: \d+/u);
  });

  it('keeps failure diagnostics separate even when the shard gate skips checkout', () => {
    const job = jobSection('coverage-threshold');
    const diagnostics = job.slice(job.indexOf('- name: Record coverage failure context'));

    expect(diagnostics.match(/if: \$\{\{ failure\(\) \}\}/gu)).toHaveLength(2);
    expect(diagnostics).toContain('name: diagnostics-coverage-${{ github.event.pull_request.head.sha || github.sha }}-${{ github.run_attempt }}');
    expect(diagnostics).toContain('path: coverage-failure.txt');
    expect(diagnostics).not.toContain('git rev-parse');
    expect(diagnostics).not.toContain('name: coverage-');
  });

  // Oracle: git-stunts/git-warp#1297 review finding F-1. A pull_request run checks out
  // refs/pull/N/merge by default, but the report is named for the PR head. The job must
  // measure the head itself, and record the commit it measured inside the artifact.
  it('measures the exact head in coverage-threshold and records the measured commit', () => {
    const job = jobSection('coverage-threshold');
    const upload = job.slice(job.indexOf('run: npm run test:coverage:merge'));

    expect(job).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}');
    expect(job.indexOf('ref: ${{')).toBeLessThan(job.indexOf('run: npm run test:coverage:merge'));
    expect(upload).toContain('git rev-parse HEAD > coverage/measured-commit.txt');
    expect(upload).toContain('coverage/measured-commit.txt\n');
    expect(upload.indexOf('measured-commit.txt')).toBeLessThan(upload.indexOf('uses: actions/upload-artifact@'));
  });

  // Oracle: git-stunts/git-warp#1297 review finding F-2. A rerun of coverage-threshold must
  // be able to upload its report again under the same name; the commands download the
  // artifact by its verified ID, so the latest upload is the one they check.
  it('lets a rerun of coverage-threshold replace the report of the same head', () => {
    const job = jobSection('coverage-threshold');

    expect(job.slice(job.indexOf('uses: actions/upload-artifact@'))).toContain('overwrite: true');
  });

  // Oracle: CI run 50985421466 of 2026-12-22. A push to its pull request cancelled the run at
  // 05:58:02Z. Its two `always()` aggregate jobs still had to run: they waited 8 min 13 s and
  // 10 min 25 s for a runner, and each failed in 3 s. The next run of the pull request waited
  // in the concurrency group until 06:08:31Z. `coverage-threshold` had `!cancelled()`: it
  // ended at once with the conclusion `cancelled`, which never passes a required check.
  it('lets a cancelled run end at once: no aggregate job waits for a runner after the cancel', () => {
    for (const name of AGGREGATE_JOBS) {
      expect(jobSection(name), name).toMatch(/\n {4}if: \$\{\{ !cancelled\(\)[^\n]*\}\}\n/u);
    }
    expect(WORKFLOW).not.toMatch(/\n {4}if: [^\n]*always\(\)/u);
  });

  it('still fails test-node (22) when the plan or a planned lane did not succeed', () => {
    const aggregate = jobSection('test-node');

    expect(aggregate).toContain('test "$PLAN" = success\n');
    expect(aggregate).toContain('case "$DOCS_UNITS" in success|skipped) ;; *) exit 1 ;; esac\n');
    for (const lane of ['INTEGRATION', 'CONVERGENCE', 'ATTACHMENT_BATS']) {
      expect(aggregate).toContain(`test "$${lane}" = success\n`);
    }
  });
});

/** The workflow text of job `name`, up to the next job. */
function jobSection(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = WORKFLOW.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/u.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}
