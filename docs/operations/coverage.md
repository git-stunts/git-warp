---
title: Coverage runs and threshold updates
summary: Guides contributors through Docker coverage runs, touched-line CI artifact reporting, and coverage ratchet updates.
type: how-to
visibility: public
created: 2026-10-02T14:42:31-07:00
---

# Coverage runs and threshold updates

The normal `npm run test:local` runner recursively discovers files under `test/unit/` whose names end in `.test`, `.spec` or `.benchmark` followed by `.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.mts`, `.cjs` or `.cts`. It partitions that complete inventory into six ordered groups and includes `test/contract/NeighborProviderPort.contract.test.ts` explicitly. Each path must occur exactly once; an incomplete or overlapping partition refuses before Vitest starts. Empty groups are omitted. New unit-test directories require no allowlist change. Targeted invocations keep their explicit selection and worker bound; they do not run the default inventory.

Run coverage through the COPY-based Docker commands:

```bash
npm run test:coverage
npm run test:coverage:ci
```

Both commands run the unit suite, v18 Optic conformance tests and the entity admission inventory integration test. Instrumented execution uses one worker and one coverage-processing task at a time. This deliberately trades parallel throughput for predictable startup pressure; the normal unit runner retains its separate worker policy. Test, worker-start and teardown deadlines are unchanged.

Two commands can raise the committed line threshold: an argument-free `npm run test:coverage`, and `npm run coverage:ratchet-from-ci`, which applies the same rule to the CI summary of the exact head (see "Coverage evidence from CI" below). Every other coverage command only reports. The npm command carries explicit update intent in the command arguments across the Docker boundary; it does not depend on npm lifecycle environment being present in the receiving container. Vitest's own automatic configuration writes are always disabled. The runner first verifies a nonempty selected manifest, a terminal result for every selected file, at least one passing test, zero unhandled errors and a successful teardown. It then validates the fresh coverage summary and raises the line threshold only when coverage improves. The written threshold is the measured line percentage floored to hundredths, minus one hundredth. Istanbul reports hundredths, and some lines are covered or not depending on run timing, so CI can measure a commit slightly lower than a local run did (#1133). The one-step margin absorbs up to 0.01% of that variance; larger variance is a nondeterministic test to fix, not a reason to widen the margin. Ambiguous configuration, invalid reports or a configuration edited during the run refuse the update.

`npm run test:coverage:ci` and coverage commands with extra arguments report coverage without updating thresholds. For example:

```bash
npm run test:coverage -- test/unit/scripts/coverage-ratchet.test.ts \
  --coverage.include=scripts/coverage-ratchet.ts --coverage.thresholds.lines=0
```

A partial selection never becomes a full-suite ratchet measurement. An empty selection, incomplete manifest, failed assertion, worker launch error or teardown error exits unsuccessfully and leaves thresholds unchanged. Deliberate skipped tests are retained in the report; a selection with no passing test is not accepted as a complete measurement.

The Docker exporter additionally applies a successful candidate only while the host configuration still matches its pre-run baseline. Failed or conflicting candidates remain under `.ratchet/docker-results/` for inspection. Exported coverage files are diagnostic evidence; their presence alone is not proof of a successful run.

A worker that still cannot start within Vitest's deadline remains a failed run. The concurrency cap reduces simultaneous instrumentation pressure; it does not guarantee success under arbitrary external resource exhaustion.

## Sharded coverage runs

CI runs the coverage suite as shards (#1327). Eight shards run at the same time, each on its own runner of 4 CPUs with two instrumented workers:

```bash
npm run test:coverage:shard -- 2/8
npm run test:coverage:merge -- 8
```

_Listing 1. One shard of an eight-shard run, and the merge of all eight._

A full run (`npm run test:coverage` or `npm run test:coverage:ci`) keeps one worker. That bound came from a busy host, where four instrumented workers in a container of 2 CPUs did not start within Vitest's deadline (#882, #939). It is not a limit of the tests. A shard samples anonymous, kernel and shared memory in its cgroup once per second. The sample excludes the file cache and can miss shorter spikes. The largest sample appears as `test-memory: peak <n> GiB of <n> GiB (<n>%)`. Keep that share below 75%.

A shard selects the same files as a full run, partitions them with `scripts/test-shards/TestShardPlan.ts` and runs its part. The plan gives each file, slowest first, to the worker that is free first, so every file is in exactly one shard and the shards take about the same time. Each shard starts the files without a measured weight first, because a new file can be slow, and then the others, slowest first. In CI, only shard 1 builds `dist/`, which takes about 25 s, and it runs the tests that read `dist/`. `scripts/test-shards/DistributionTests.ts` lists them. A new test that reads `dist/` fails in any other shard until you add its path to the list. The shard refuses unless every file of its part reached a terminal result. It writes a Vitest blob report, with its results and coverage map, to `coverage-shards/blob-<k>-<N>.json`. A shard applies no threshold.

The merge refuses unless `coverage-shards/` holds exactly the reports of shards 1 to N. It merges the reports with Vitest's `mergeReports`, and then refuses unless the merged results hold every file that a full run selects, each with a terminal result. It then writes the same reports as `npm run test:coverage:ci` to `coverage/` and applies the configured threshold. A merge only reports; it never raises the ratchet.

The merge runs no test. So `coverage-threshold` does not build the test image: with `--installed-dependencies`, the merge runs in a plain Node.js container that gets a copy of the checkout and of the installed dependencies. They come from the archive of the test container (`.test-container/dependencies.tar.zst`) that the job restored. Without that file, they come from the `node_modules/` that `npm ci` installed in that job. Use the option only on a Linux host. Without it, the merge runs in the test image.

### Measure the test weights again

The planned times come from two generated tables: `scripts/test-shards/CoverageTestWeights.ts` for the `coverage-shard` jobs, and `scripts/test-shards/IntegrationTestWeights.ts` for the `test-integration` jobs. A table names each file that takes 1 second or more; any other file has the mean of the other files. A key that names no current file has no effect in the coverage table and fails a unit test in the integration table. Measure again when one shard takes much longer than the others, or when that test fails:

```bash
gh run download <run ID> --pattern 'coverage-shard-*' --dir <scratch>/coverage
gh run download <run ID> --pattern 'integration-shard-*' --dir <scratch>/integration
npm run test:weights -- coverage <scratch>/coverage
npm run test:weights -- integration <scratch>/integration
```

_Listing 2. New weight tables from the reports of one CI run. CI keeps the reports for one day._

Give the directories of two or more runs to get the median of each file. The command reads the reports with the installed Vitest version, which must be the version that wrote them. It runs no test, so it runs on the host.

## Coverage evidence from CI

A full coverage run takes about 27 minutes on a shared 4 GiB Docker VM, and CI already runs it for every change that is not docs-only. So the touched-line gate and ratchet raises read the CI report of the exact head instead of a local full run (#1297). In `.github/workflows/ci.yml`, the eight `coverage-shard` jobs and the `coverage-threshold` job check out the exact head (on a pull request, the pull request head, not `refs/pull/N/merge`). Each shard uploads its blob report as the artifact `coverage-shard-<head SHA>-<k>`, kept for one day. `coverage-threshold` fails unless every shard succeeded, merges the eight reports, records `git rev-parse HEAD` in `coverage/measured-commit.txt`, and uploads it with `coverage/coverage-final.json`, `coverage/clover.xml` and `coverage/coverage-summary.json` as the artifact `coverage-<head SHA>`. Only a successful merge, threshold check and touched-line gate with a matching commit, a summary with positive line totals and a Clover report containing file records can publish this 14-day artifact.

If the job fails, look for `diagnostics-coverage-<head SHA>-<attempt>` (kept for seven days). Its `coverage-failure.txt` lists the requested commit, plan and shard results, and a link to that attempt’s logs. It does not claim the commit was measured. A failed rerun does not replace a previous report.

A rerun of `coverage-threshold` can replace the report for the same head while all eight shard artifacts are available. If a shard failed, use **Re-run failed jobs** while the already successful shards still have their artifacts. GitHub also reruns the dependent merge job. If a required shard artifact expired, use **Re-run all jobs** on the original CI run. This regenerates all eight shard artifacts and the merged report for the original head SHA. GitHub permits a rerun only in the 30 days after the original run. After that, push a new head to get a report.

### Touched-line gate

On a pull request and in a merge-queue run, `coverage-threshold` runs `scripts/coverage-evidence/CheckTouchedLineCoverage.ts` on the report that it merged (#1644). The gate maps `git diff -U0` from the merge base to the head onto `coverage-final.json`, writes the table to the job summary, and fails when an added or changed executable line or branch has no coverage. The diff starts at the merge base of the head and the current tip of the base branch, so commits of `main` that the head merged do not count as its change. A merge-queue entry starts at the commit it was built on. A push to `main` or a tag has no gate, because its lines passed it before the merge.

The report holds `src/**/*.ts` without `src/ports/**/*.ts` and `src/**/*.d.ts`. The table lists every other touched file by path, and the gate does not check those files. `scripts/coverage-evidence/CoverageFiles.ts` holds these patterns for Vitest and for the gate. A touched file that they include, and that is missing from the report, fails the gate: for example, a file with the comment `/* v8 ignore file */`.

A failed gate uploads no `coverage-<head SHA>` artifact; its table in the job summary names the uncovered lines. It keeps the merged report as `refused-coverage-<head SHA>-<attempt>` for seven days, to find the cause. The host commands below never read that artifact.

The gate reads the statement and branch ranges of the Istanbul report, not the lines of the Clover report: Clover has no entry for a line on which no statement starts, so it cannot show a changed ternary arm, a `??` or `&&` operand, or a property of a returned object. For each code token of a changed line, the innermost statement decides whether the line ran. A token also counts the branch arm that it is in, or every arm when it is in the test of the branch. A change of only comments, types or punctuation needs no coverage; an empty `[]` or `{}` value is code. Two limits of V8 let a line pass that no test runs: V8 counts a default argument as run when its function ran, and it counts the arguments of an optional call (`listener?.(value)`) as run when the statement ran, also when the call never happened. `test/unit/scripts/coverage-evidence/CoveredLine.test.ts` holds each case with a real report.

V8 also counts some code too low. After `x ?? await y`, it counts the code that follows only for the runs that awaited. The same occurs after `||`, `&&`, `??=`, `||=` or `&&=` with an `await` on the right, and after a ternary with an `await` in its last arm (`on ? x : await y`). Two results are possible, and no test can repair them:

- The code after the `await` has the count 0, although a test ran it. The gate cannot tell this from code that no test ran.
- A missing `else` has a count below zero, because the report computes it as the count of the `if` minus the count of its body. On a touched line, it counts as not run, and the gate names the file and the line. On other lines, it has no effect. The gate refuses any other count below zero.

The remedy for both is an `await` in a statement of its own:

```ts
let value = known;
if (value === null || value === undefined) {
  value = await read();
}
```

_Listing 3. The form of `known ?? await read()` that V8 counts correctly._

### Host commands

```bash
git fetch origin <base branch> pull/<N>/head
npm run coverage:touched -- --head <full SHA> --pr <N>
npm run coverage:ratchet-from-ci -- --head <full SHA> --pr <N>
```

_Listing 4. The two host commands that read the CI coverage artifact, after a fetch of the commits that they use. The commands need `gh` with access to the repository and `unzip`. They do not fetch commits._

`--pr` is optional for both commands. With it, the head must be the pull request's current head. `coverage:touched` needs the head commit and the diff base in the local repository. With `--pr`, the diff base is the base commit that GitHub reports for the pull request (`baseRefOid`), so a stale local base branch does not change the table. Without `--pr`, the diff base is the local `origin/main`: run `git fetch origin main` first, because a stale `origin/main` can add files to the table.

`coverage:touched` downloads the artifact of exactly that head, maps `git diff -U0` from the merge base of the head and the diff base onto `coverage-final.json`, and prints a Markdown table: touched executable lines, covered lines, uncovered line ranges and touched branches for each file in the report, then the touched files outside the report.

`coverage:ratchet-from-ci` raises the line threshold from the artifact's `coverage-summary.json` with the rule above. It refuses unless the checkout is at that head and `vitest.config.ts` has no local changes. Raising the ratchet is optional. The pull request author runs the command on the pull request branch when they want to keep a coverage gain, after `coverage-threshold` succeeded on the head, and commits the changed `vitest.config.ts` as a new commit. That commit is a new head: CI runs again.

Both commands select the newest unexpired artifact named for the head, check it, and then download that artifact by its ID. They refuse, and never fall back to another head's report, in the cases of Table 1.

| Refusal | What to do |
| --- | --- |
| No unexpired artifact `coverage-<head>` | Push the head and wait for `coverage-threshold`. To regenerate an expired report for the same SHA, choose **Re-run all jobs** on the original run within 30 days of that run. After that, push a new head. |
| The artifact's workflow run measured another SHA | Use the head that the run measured, or push the head you mean. |
| `coverage-threshold` has not concluded | Wait for the job to finish, then run the command again. |
| `coverage-threshold` concluded failure or cancelled | Fix the failure and push a new head. For a flaky failure, rerun the failed jobs while the successful shard artifacts are available. Rerun all jobs if a shard artifact expired. |
| `measured-commit.txt` is missing or names another commit | Rerun all CI jobs for the same head to regenerate the report and its measured-commit record. |

_Table 1. Refusals of the CI coverage commands. A failed or cancelled job can leave a partial report, so only a successful job of the exact head is evidence._

A refusal always names its reason, and the table above says what to do next.
