import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import packageJson from '../../../package.json' with { type: 'json' };
import CoverageArtifactRequest from '../../../scripts/coverage-evidence/CoverageArtifactRequest.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const ATTACHMENT = 'test/integration/api/content-attachment.test.ts';
const CONTRACT = 'test/contract/NeighborProviderPort.contract.test.ts';
/** The jobs that report a required check for the jobs they need. */
const AGGREGATE_JOBS = Object.freeze(['type-firewall', 'test-node', 'test-bun', 'test-deno', 'coverage-threshold']);
/** The jobs that make their own test plan. */
const SELF_PLANNED_JOBS = Object.freeze(['test-integration', 'test-attachment-bats', 'test-runtimes', 'coverage-shard']);
const BASH = execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const RUN_BLOCK = '        run: |\n';
const RUN_BLOCK_INDENT = ' '.repeat(10);
/** The variable that holds each Node lane's result in the `test-node (22)` script, and its job. */
const NODE_LANES: ReadonlyMap<string, string> = new Map([
  ['INTEGRATION', 'test-integration'],
  ['ATTACHMENT_BATS', 'test-attachment-bats'],
]);
/** Every result of a needed job that is not `success`; the last is a result that is not set. */
const UNSUCCESSFUL = Object.freeze(['failure', 'cancelled', 'skipped', '']);
/** A full plan whose lanes all passed. A full plan does not run the docs unit tests. */
const FULL_PLAN_PASSED = Object.freeze({
  MODE: 'full', PLAN: 'success', INTEGRATION: 'success',
  ATTACHMENT_BATS: 'success', DOCS_UNITS: 'skipped',
});
/** A docs-only plan that selected no unit test. A docs-only plan runs no Node lane. */
const DOCS_PLAN_PASSED = Object.freeze({
  MODE: 'docs', PLAN: 'success', INTEGRATION: 'skipped',
  ATTACHMENT_BATS: 'skipped', DOCS_UNITS: 'skipped',
});

describe('CI Node test lanes', () => {
  it('runs every integration file in exactly one lane', () => {
    const shard = packageJson.scripts['test:integration:shard'];
    const runner = readFileSync(join(ROOT, 'scripts/RunIntegrationShard.ts'), 'utf8');

    expect(shard).toContain('node scripts/RunIntegrationShard.ts');
    expect(runner).toContain("const INTEGRATION_LANE = 'test/integration';");
    expect(runner).toContain(`const INTEGRATION_LANE_EXCLUDES = ['${ATTACHMENT}'];`);
    expect(packageJson.scripts['test:integration:attachment-bats']).toContain(`${ATTACHMENT} --maxWorkers=1`);
  });

  it('keeps the neighbor-provider contract suite and BATS in pull request CI', () => {
    const lane = packageJson.scripts['test:integration:attachment-bats'];

    expect(lane).toContain(`vitest run ${CONTRACT}`);
    expect(lane).toContain('bats test/bats/');
  });

  it('invokes every lane from the workflow and aggregates them as test-node (22)', () => {
    expect(jobSection('test-integration')).toContain('shard: [1, 2, 3, 4, 5]\n');
    expect(WORKFLOW).toContain('run: npm run test:integration:shard -- ${{ matrix.shard }}/5');
    expect(WORKFLOW).toContain('path: integration-shards/blob-${{ matrix.shard }}-5.json');
    expect(WORKFLOW).toContain('run: npm run test:integration:attachment-bats');
    expect(WORKFLOW).toContain('name: test-node (22)');
    expect(WORKFLOW).toContain('needs: [changes, test-integration, test-attachment-bats, test-docs-units]');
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
      'test:integration:shard', 'test:integration:attachment-bats',
      'test:coverage:ci', 'test:coverage:shard',
    ]) {
      expect(packageJson.scripts[lane]).not.toContain('test/scale');
    }
    expect(readFileSync(join(ROOT, 'scripts/RunCoverageTests.ts'), 'utf8')).not.toContain('test/scale');
  });

  it('runs the unit suite once, in the coverage shards', () => {
    expect(WORKFLOW).toContain('run: npm run test:coverage:shard -- ${{ matrix.shard }}/10');
    expect(WORKFLOW).not.toContain('run: npm run test:coverage:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:node22:ci');
    expect(WORKFLOW).not.toContain('run: npm run test:local');
  });

  // Oracle: git-stunts/git-warp#1327. Every shard runs, hands its blob report to
  // coverage-threshold under the head's name, and the merge reads exactly that shard count.
  it('merges exactly the shards it runs, and fails rather than skips after a failed shard', () => {
    const shards = jobSection('coverage-shard');
    const merge = jobSection('coverage-threshold');

    expect(shards).toContain('shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]\n');
    expect(shards).toContain('fail-fast: false');
    expect(shards).toContain('name: coverage-shard-${{ github.event.pull_request.head.sha || github.sha }}-${{ matrix.shard }}');
    expect(shards).toContain('path: coverage-shards/blob-${{ matrix.shard }}-10.json');
    expect(shards).toContain('MEASURED_COMMIT: ${{ github.event.pull_request.head.sha || github.sha }}');
    expect(merge).toContain('needs: [changes, coverage-shard]');
    expect(merge).toContain("if: ${{ !cancelled() && needs.changes.outputs.mode != 'docs' }}");
    expect(merge).toContain('test "$SHARDS" = success');
    expect(merge).toMatch(/uses: actions\/download-artifact@[0-9a-f]{40}\b/u);
    expect(merge).toContain('pattern: coverage-shard-${{ github.event.pull_request.head.sha || github.sha }}-*');
    expect(merge).toContain('run: npm run test:coverage:merge -- 10 --installed-dependencies');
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
    expect(upload).toContain('coverage/coverage-final.json');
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

  // Oracle: git-stunts/git-warp#1644. The gate reads the report that this job merged, after the
  // check of its commit, and a change without coverage publishes no report.
  it('gates the touched lines of a pull request and of a merge-queue run on the merged report', () => {
    const job = jobSection('coverage-threshold');
    const gate = job.split(/\n {6}- /u).filter((step) => step.includes('CheckTouchedLineCoverage.ts')).join('\n');

    expect(gate).toContain("if: ${{ github.event_name == 'pull_request' || github.event_name == 'merge_group' }}\n");
    expect(gate).toContain('        shell: bash\n');
    expect(gate).toContain("BASE: ${{ github.event_name == 'merge_group' && github.event.merge_group.base_sha || format('origin/{0}', github.base_ref) }}\n");
    expect(gate).toContain('HEAD: ${{ github.event.pull_request.head.sha || github.sha }}\n');
    expect(gate).toContain('--base "$BASE" --head "$HEAD" --report coverage/coverage-final.json | tee -a "$GITHUB_STEP_SUMMARY"');
    expect(gate).not.toContain('continue-on-error');
    expect(job).toContain('fetch-depth: 0\n');
    // The gate reads the changed files with the TypeScript parser.
    expect(job).toContain('| tar -xf - ./node_modules/typescript ./node_modules/zod\n          else\n            npm ci --ignore-scripts\n          fi\n          wait "$!"\n');
    const position = job.indexOf('CheckTouchedLineCoverage.ts');
    expect(position).toBeGreaterThan(job.indexOf('git rev-parse HEAD > coverage/measured-commit.txt'));
    expect(position).toBeLessThan(job.indexOf('uses: actions/upload-artifact@'));
  });

  // Oracle: git-stunts/git-warp#1653. The report that the gate refused is kept to find the cause.
  // Its name is not the one that the coverage commands ask for, so it never passes for evidence.
  it('keeps the report that the touched-line gate refused, under a name that no coverage command reads', () => {
    const steps = jobSection('coverage-threshold').split(/\n {6}- /u);
    const gate = steps.findIndex((step) => step.includes('CheckTouchedLineCoverage.ts'));
    const kept = steps.findIndex((step) => step.includes("if: ${{ failure() && steps.touched-lines.outcome == 'failure' }}\n"));
    const head = 'a'.repeat(40);
    const name = /\n {10}name: (.+)\n/u.exec(steps[kept] ?? '')?.[1]
      ?.replace('${{ github.event.pull_request.head.sha || github.sha }}', head).replace('${{ github.run_attempt }}', '1');

    expect(steps[gate]).toContain('        id: touched-lines\n');
    expect(kept).toBeGreaterThan(gate);
    expect(steps[kept]).toContain('coverage/coverage-final.json\n');
    expect(name).toBe(`refused-coverage-${head}-1`);
    expect(name).not.toBe(new CoverageArtifactRequest({ head }).artifactName);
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

  // Oracle: the ruleset on `main` requires `test-node (22)`. The check may pass only when the
  // plan succeeded and every lane that the plan runs succeeded. These cases run the script of
  // the step as the runner does, so a removed check or an early `exit 0` fails them.
  it('passes test-node (22) only when the plan and every planned lane succeeded', () => {
    expect(aggregateStatus(FULL_PLAN_PASSED)).toBe(0);
    for (const result of UNSUCCESSFUL) {
      expect(aggregateStatus({ ...FULL_PLAN_PASSED, PLAN: result }), `plan: ${result}`).toBe(1);
      for (const lane of NODE_LANES.keys()) {
        expect(aggregateStatus({ ...FULL_PLAN_PASSED, [lane]: result }), `${lane}: ${result}`).toBe(1);
      }
    }
  });

  it('passes test-node (22) for a docs-only plan when its unit tests passed or none was selected', () => {
    expect(aggregateStatus({ ...DOCS_PLAN_PASSED, DOCS_UNITS: 'success' })).toBe(0);
    expect(aggregateStatus({ ...DOCS_PLAN_PASSED, DOCS_UNITS: 'skipped' })).toBe(0);
    for (const result of UNSUCCESSFUL.filter((each) => each !== 'skipped')) {
      expect(aggregateStatus({ ...DOCS_PLAN_PASSED, DOCS_UNITS: result }), `docs units: ${result}`).toBe(1);
    }
    for (const result of UNSUCCESSFUL) {
      expect(aggregateStatus({ ...DOCS_PLAN_PASSED, PLAN: result }), `plan: ${result}`).toBe(1);
    }
  });

  // Oracle: git-stunts/git-warp#1662. Bun and Deno share one runner, and each required check reports it.
  it('runs both runtimes in one job, whatever the first one returns, and reports it in both required checks', () => {
    const job = jobSection('test-runtimes');

    for (const runtime of ['bun', 'deno']) {
      expect(job).toMatch(new RegExp(`\\n {10}(?:build ${runtime}(?: &)?)\\n`, 'u'));
      expect(job).toMatch(new RegExp(`run --rm test-${runtime} \\|\\| \\{ [^\\n]*; status=1; \\}\\n`, 'u'));
      expect(jobSection(`test-${runtime}`)).toContain('\n    needs: test-runtimes\n');
      expect(jobSection(`test-${runtime}`)).toContain('          RUNTIMES: ${{ needs.test-runtimes.result }}\n        run: test "$RUNTIMES" = success\n');
    }
    expect(job).toContain('\n          exit "$status"\n');
    expect(job).toContain('\n          wait "$bun"\n');
  });

  // Oracle: git-stunts/git-warp#1662. A long test job does not wait for the `changes` job. Each makes
  // the same plan itself, fails when the plan fails, and leaves out its work only when the plan is docs-only.
  it.each(SELF_PLANNED_JOBS)('%s waits for no plan output and skips only for its own docs-only plan', (name) => {
    const job = jobSection(name);
    const steps = job.split(/\n {6}- /u).slice(1);
    const plan = steps.findIndex((step) => step.includes('uses: ./.github/actions/plan-ci-tests'));

    expect(job.match(/\n {4}(?:needs|if):[^\n]*/gu) ?? []).toEqual([]);
    expect(steps[plan - 1]).toMatch(/^uses: actions\/checkout@[0-9a-f]{40}\n[\s\S]*fetch-depth: 0\n/u);
    expect(steps[plan]).toContain('        id: plan\n');
    expect(steps[plan]).not.toContain('if:');
    expect(steps.length).toBeGreaterThan(plan + 1);
    // The archive of the dependencies is not a check: its step has a condition of its own.
    for (const step of steps.slice(plan + 1).filter((each) => !each.includes('uses: actions/cache/save@'))) {
      expect(step).toContain("        if: ${{ steps.plan.outputs.mode != 'docs' }}\n");
    }
  });

  // A base-only integration test can reference the edited document, making the merge
  // tree require full coverage even when the head alone would classify the PR as docs.
  it('plans from identical merge sources before switching coverage to the measured head', () => {
    for (const name of ['changes', ...SELF_PLANNED_JOBS]) {
      const [before, after] = jobSection(name).split('uses: ./.github/actions/plan-ci-tests');
      expect(before).toContain('uses: actions/checkout@');
      expect(before).not.toMatch(/^ +ref:|git (?:checkout|switch)/mu);
      expect(after).toBeDefined();
      if (name === 'coverage-shard') {
        const measurement = after?.split('uses: actions/cache/restore@')[0];
        expect(measurement).toContain('MEASURED_COMMIT: ${{ github.event.pull_request.head.sha || github.sha }}');
        expect(measurement).toContain('git switch --detach "$MEASURED_COMMIT"');
        expect(measurement).toContain('test "$(git rev-parse HEAD)" = "$MEASURED_COMMIT"');
      }
    }
  });

  it('makes one plan in each job: the changes job uses the same action as the test jobs', () => {
    const action = readFileSync(join(ROOT, '.github/actions/plan-ci-tests/action.yml'), 'utf8');

    expect(jobSection('changes')).toContain('        id: plan\n        uses: ./.github/actions/plan-ci-tests\n');
    expect(action).toContain('node scripts/ci/PlanCiTests.ts --event "$EVENT" --base "$BASE" --head "$HEAD" | tee -a "$GITHUB_OUTPUT"');
    // GitHub runs a composite `shell: bash` step with pipefail, so a failed planner fails the job.
    expect(action).toContain('      shell: bash\n');
    expect(action).toContain('BASE: ${{ github.event.pull_request.base.sha }}\n');
    expect(action).toContain('HEAD: ${{ github.event.pull_request.head.sha }}\n');
  });

  it('gives the test-node (22) script the result of each job it needs', () => {
    const aggregate = jobSection('test-node');

    expect(aggregate).toContain('          MODE: ${{ needs.changes.outputs.mode }}\n');
    expect(aggregate).toContain('          PLAN: ${{ needs.changes.result }}\n');
    expect(aggregate).toContain('          DOCS_UNITS: ${{ needs.test-docs-units.result }}\n');
    for (const [lane, job] of NODE_LANES) {
      expect(aggregate).toContain(`          ${lane}: \${{ needs.${job}.result }}\n`);
    }
    expect(aggregate).toContain('        shell: bash\n');
  });
});

/**
 * The exit status of the `test-node (22)` step script when the jobs it needs ended with
 * `results`. GitHub runs a `shell: bash` step as `bash --noprofile --norc -eo pipefail {0}`.
 * The script uses shell builtins only, so the environment holds nothing but the results.
 */
function aggregateStatus(results: Readonly<Record<string, string>>): number | null {
  return spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', stepScript(jobSection('test-node'))], {
    encoding: 'utf8', timeout: 15000, env: { ...results },
  }).status;
}

/** The `run: |` block of the one step of `job`, without its YAML indentation. */
function stepScript(job: string): string {
  const start = job.indexOf(RUN_BLOCK);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(job.indexOf(RUN_BLOCK, start + 1)).toBe(-1);
  const lines: string[] = [];
  for (const line of job.slice(start + RUN_BLOCK.length).split('\n')) {
    if (line.trim() !== '' && !line.startsWith(RUN_BLOCK_INDENT)) break;
    lines.push(line.slice(RUN_BLOCK_INDENT.length));
  }
  return lines.join('\n');
}

/** The workflow text of job `name`, up to the next job. */
function jobSection(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = WORKFLOW.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/u.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}
