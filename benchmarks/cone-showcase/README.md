# Cone showcase process witness

This witness reports actual Git process counts for a deterministic margins
workload. It writes through `Warp`. Warm and cold readers open a separate
`Warp` and ask the observer-bound Optic for the edges around each document
and thread. The witness grants that observer and purpose up to 32,768 records,
4,096 value bytes and 32,768 work units per neighbourhood. Each page contains
at most 100 edges. The reader follows completed receipts' continuations and
selects outgoing thread and comment edges. The independent corpus checks the
exact thread and comment membership of each warm and cold read.

Run from the repository root through the COPY-based Docker entry point:

```sh
bash scripts/run-in-docker.sh node benchmarks/cone-showcase/ConeShowcaseWitness.ts 200
bash scripts/run-in-docker.sh node benchmarks/cone-showcase/ConeShowcaseWitness.ts
```

`npm run benchmark:cone-showcase -- 200` runs the same pilot command.

The first command is the 200-thread pilot. With no arguments, the witness runs
200 and 2,000 threads. Explicit arguments can select either scale once. Invalid
arguments exit with status 2 before scratch creation or Git startup. There is
no 20,000-thread mode.

Each scale uses three writers, ten initial threads per document, and one initial
comment plus two replies per thread. After bulk loading, it performs 60 saves,
30 warm margins reads, and five cold reads. A fixed seeded generator chooses
the measured operations. Timing does not decide correctness.

## Count contract

A private global Git configuration is passed only to the scale child. It asks
Git to create one Trace2 event file per Git process. Each sample counts new file
identities since the previous sample. This includes Git descendants that inherit
the configuration. It excludes unrelated Node and shell starts. An OS failure
to start Git contributes no file; a started Git process that returns nonzero
still counts.

A long-lived Git session counts in the first sample where its file appears.
Later requests on that session can have a zero process count. The witness does
not count API calls, infer process counts from timings, or parse Trace2 JSON.
Calibration tests check real command results and known invocations, including
session reuse, failed startup, rejected arguments, nonzero exit, unrelated
processes, and configured descendants.

The sampler rejects missing directories, discarded output, nonregular or aliased
files, empty files, incomplete final records, and disappeared or replaced file
identities. The per-lifecycle reserve is 72,704 files and 568 MiB of logical or
allocated file bytes, checked at each sample. Git also receives a 72,703-file
limit, leaving a slot for its discard marker. The reserve is twice the largest
measured lifecycle: 184 writes at the 2,000-thread scale, at most 196 Git
processes per write measured at 200 threads, and 8 KiB per trace file. The
outer Docker guard bounds growth during operations; the sample checks are not a
filesystem quota.

Sample records are retained before cleanup. Trace files remain while a warm
session can hold them open. Cleanup follows the close of each warm `Warp` handle or normal cold-child completion. Failed or killed children
leave scratch to the outer worker's stop boundary. No elapsed-time assumption
authorizes cleanup.

## Output and completion

Output uses newline-terminated TSV records. Fields in `sample`, `trace`,
`membership`, and `read-incomplete` records use URI percent encoding.

- `sample` records contain scale, sequence, phase, operation, document identity,
  subject identity, observed process count, outcome, and detail. A missing count
  is `-`, never zero.
- `trace` records retain the new filenames for that sample.
- `membership` records retain actual document, thread, and comment identities.
  `membership-end` records retain the document and thread count.
- `read-incomplete` retains the observer, status, and reason for unavailable
  reads. `sample-end` completes one sample record group.
- `aggregate` records derive sample count, measured count, minimum, nearest-rank
  median, maximum, and outcome totals for each workload phase.
- One `read-check` record precedes `scale-end`. It contains scale, state,
  verified/planned reads, and percent-encoded `reason=count` pairs, or `-`.
  The state is `verified` only when all 35 planned reads match the corpus. Any
  mismatch makes it `mismatch`. Otherwise an obstructed, failed, or missing read
  makes it `unchecked`, and the reasons say why.
- `scale-end` records contain `complete` or `incomplete`. A failed scale that
  cannot safely finish emits `scale-error` without a completion footer.

Cold children return a separate framed membership transport. Its parser checks
the exact version, document, outcome, membership identities, counts, and final
newline. The scale parent compares that actual membership with the same
independent corpus used for warm reads. A refused, malformed, missing, or
mismatched read cannot become a successful empty result.

Exit status 0 requires every planned sample, retained writes, successful setup
and close operations, actual counts, and verified read membership. Status 1
means incomplete or failed evidence. Counts have no invented performance
ceiling: issue #1041 owns performance limits.

## Optic measurements

The December 10, 2026 Docker run used the integrated Wesley implementation at
`ae4efd78a` with this showcase conversion. The command returned status 0.
All 60 saves per scale were retained. All 30 warm reads and five fresh-process
reads per scale returned the exact thread and comment identities in the corpus.

| Threads | Samples | Reads verified | Git processes per bulk write | Per save | Per warm read | Per cold read |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200 | 117 | 35/35 | 194 / 199 / 199 | 200 / 200 / 201 | 22 / 24 / 28 | 26 / 28 / 28 |
| 2,000 | 225 | 35/35 | 193 / 200 / 201 | 200 / 201 / 202 | 22 / 22 / 25 | 26 / 26 / 26 |

Process counts show minimum, nearest-rank median, and maximum for this run.

## Historical baseline

At head `a5971b5e5` on 2026-11-11, the previous reader refused the
Warp-written graph with `missing_bounded_basis`. It verified 0 of 35 reads
at each scale. Those refused-read costs provide the pre-cutover baseline.

| Threads | Samples | Git processes per bulk write (min/median/max) | Git processes per save (min/median/max) | Per refused warm read | Per refused cold read | Peak container bytes | Wall time |
| ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |
| 200 | 117 | 189 / 193 / 194–196 | 194 / 194 / 194 | 2 | 14 | 70,066,176–84,156,416 | 56–82 s |
| 2,000 | 225 | 189 / 193 / 195 | 194 / 194 / 195 | 2 | 14 | 234,156,032 | about 290 s |

Wall time includes the Docker image build. The witness does not record time
per save.

The launcher bounds each scale child's output at 4 MiB, the 200-thread child at
15 minutes, and the 2,000-thread child at 25 minutes. A cold child has a
120-second and 64 KiB bound. These are resource limits, not timing oracles.
Use an explicitly budgeted worker for both scales; the default command may
need more wall time than a single pilot admission.
