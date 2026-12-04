# Coverage runs and threshold updates

The normal `npm run test:local` runner recursively discovers files under
`test/unit/` whose names end in `.test`, `.spec` or `.benchmark` followed by
`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.mts`, `.cjs` or `.cts`. It partitions
that complete inventory into six ordered groups and includes
`test/contract/NeighborProviderPort.contract.test.ts` explicitly. Each path
must occur exactly once; an incomplete or overlapping partition refuses before
Vitest starts. Empty groups are omitted. New unit-test directories require no
allowlist change. Targeted invocations keep their explicit selection and worker
bound; they do not run the default inventory.

Run coverage through the COPY-based Docker commands:

```bash
npm run test:coverage
npm run test:coverage:ci
```

Both commands run the unit suite, v18 Optic conformance tests and the entity
admission inventory integration test. Instrumented execution uses one worker
and one coverage-processing task at a time. This deliberately trades parallel
throughput for predictable startup pressure; the normal unit runner retains its
separate worker policy. Test, worker-start and teardown deadlines are unchanged.

Only an argument-free `npm run test:coverage` can raise the committed line
threshold. The npm command carries explicit update intent in the command
arguments across the Docker boundary; it does not depend on npm lifecycle
environment being present in the receiving container. Vitest's own automatic
configuration writes are always disabled.
The runner first verifies a nonempty selected manifest, a terminal result for
every selected file, at least one passing test, zero unhandled errors and a
successful teardown. It then validates the fresh coverage summary and raises
the line threshold only when coverage improves. The written threshold is the
measured line percentage floored to hundredths, minus one hundredth. Istanbul
reports hundredths, and some lines are covered or not depending on run timing,
so CI can measure a commit slightly lower than a local run did (#1133). The
one-step margin absorbs up to 0.01% of that variance; larger variance is a
nondeterministic test to fix, not a reason to widen the margin. Ambiguous configuration,
invalid reports or a configuration edited during the run refuse the update.

`npm run test:coverage:ci` and coverage commands with extra arguments report
coverage without updating thresholds. For example:

```bash
npm run test:coverage -- test/unit/scripts/coverage-ratchet.test.ts \
  --coverage.include=scripts/coverage-ratchet.ts --coverage.thresholds.lines=0
```

A partial selection never becomes a full-suite ratchet measurement. An empty
selection, incomplete manifest, failed assertion, worker launch error or
teardown error exits unsuccessfully and leaves thresholds unchanged. Deliberate
skipped tests are retained in the report; a selection with no passing test is
not accepted as a complete measurement.

The Docker exporter additionally applies a successful candidate only while the
host configuration still matches its pre-run baseline. Failed or conflicting
candidates remain under `.ratchet/docker-results/` for inspection. Exported
coverage files are diagnostic evidence; their presence alone is not proof of a
successful run.

A worker that still cannot start within Vitest's deadline remains a failed run.
The concurrency cap reduces simultaneous instrumentation pressure; it does not
guarantee success under arbitrary external resource exhaustion.

## Coverage evidence from CI

A full coverage run takes about 27 minutes on a shared 4 GiB Docker VM, and CI
already runs it for every change that is not docs-only. So touched-line
evidence and ratchet raises read the CI report of the exact head instead of a
local full run (#1297). The `coverage-threshold` job in
`.github/workflows/ci.yml` uploads `coverage/clover.xml` and
`coverage/coverage-summary.json` as the artifact `coverage-<head SHA>`, kept
for 14 days, also when the threshold fails.

```bash
npm run coverage:touched -- --head <full SHA> --pr <N>
npm run coverage:ratchet-from-ci -- --head <full SHA>
```

_Listing 1. The two host commands that read the CI coverage artifact. They need
`gh` with access to the repository, and the head commit fetched locally._

`coverage:touched` downloads the artifact of exactly that head, maps
`git diff -U0` from the merge base of the head and `origin/main` (with `--pr`,
the pull request's base branch) onto `clover.xml`, and prints a Markdown table:
touched executable lines, covered lines, uncovered line ranges and touched
branches for each file in the report, then the touched files outside the
report. With `--pr`, the head must be the pull request's current head.
`coverage:ratchet-from-ci` raises the line threshold from the artifact's
`coverage-summary.json` with the rule above. It refuses unless the checkout is
at that head and `vitest.config.ts` has no local changes.

Both commands refuse, and never fall back to another head's report, when the
artifact is missing or expired, when its workflow run measured another SHA,
or when the `coverage-threshold` job of that run did not succeed. A failed or
cancelled job can leave a partial report. Rerun the job on the head, or fix the
failure, then run the command again.
