# `@git-stunts/git-warp` v21.0.0 Roadmap

## Executive Summary

This roadmap gives the work that remains before the `v21.0.0` release (substrate version `21`).

### What v21.0.0 changes

In `v20` and earlier, git-warp answers a query by replaying the full history of all writers into one complete graph state in memory. The cost of a read follows the size of the graph and its history, not the size of the question. Large repositories then fail: one recorded replay value was 23,995,927 bytes (22.9 MiB), and the production CBOR decoder limit is 5 MiB (5,242,880 bytes). The incident and bounded-storage requirements are tracked in [#815](https://github.com/git-stunts/git-warp/issues/815) and [#824](https://github.com/git-stunts/git-warp/issues/824).

`v21.0.0` removes that model. After this release:

1. **Reads and writes replay only the causal cone that they touch.** The causal cone of a value is the set of patches that can change it ([`docs/topics/git-substrate.md`](docs/topics/git-substrate.md)). Retained state is kept in indexed manifests and pages: retained readings and Roaring bitmap selection pages, built by a streaming causal reduction. A declared budget, not the graph size, controls process memory.
2. **The public API is observer-bound.** A caller opens a `Warp`, binds an observer, and asks bounded questions through an `Optic` (a bounded read handle; see [`docs/topics/optic-reads.md`](docs/topics/optic-reads.md)) with a purpose and a budget. Each answer carries a receipt with an opaque `Coordinate`. A caller can replay that receipt, or ask a new question at the same basis.
3. **Strands move to the new substrate.** A strand is a speculative lane that forks from a worldline at a fork anchor ([`docs/topics/strands.md`](docs/topics/strands.md)). The strand journey (fork from a `Coordinate`, write to an overlay, preview, settle) moves from the legacy `Runtime` API to the cone-based engine without loss.
4. **The legacy surfaces are deleted.** `Runtime`, `Lane`, `captureCoordinate`, and the full-state contracts are removed. This is the reason for the major version.

### How the work fits together

The critical path is the retained-substrate chain. The compile reports `#1200` → `#819` → `#821` → `#822` → `#814` → `#823`; the chain `#192` → `#816` → `#820` → `#822` → `#814` → `#823` is as long.

- The decision on how owned graph references enter a parent graph's history (`#1200`) comes before the typed attachment references (`#819`).
- The index updater debt (`#192`) comes before the Roaring selection plane (`#816`) and the index verification split (`#228`).
- `#816` comes before the streaming causal reduction (`#817`). With the typed attachment references (`#819`), it also comes before the bounded recursive traversal (`#820`). `#819` also comes before the cross-CAS retention (`#821`).
- The migration into indexed graph roots (`#822`) waits for `#817`, `#820`, and `#821`.
- `#814` removes the full-state contracts. It waits for `#822` and for `#248`, which waits for `#228`, `#817`, and the optic reads (`#1052`).
- The bounded-memory proof (`#823`) is last. It also waits for the bulk streaming writes (`#917`, after `#817`) and for the write durability witnesses (`#1077`, after `#1074`).
- `#817` also comes before the materialization issues `#186`, `#454`, and `#458`.

The optic path joins that chain:

- The observer-bound Optic reads (`#1052`) come before the receipt coordinates (`#1053`), the operator CLI (`#1057`), the cone-showcase witness (`#1099`), `#1073`, `#976`, `#980`, `#854`, `#473` (which comes before `#973`), and `#248`.
- `#1053` comes before the strand issues `#968`, `#969`, and `#970`, and before the newcomer path (`#1055`). `#1055` also waits for `#1099` and for the pack-count bound (`#1041`), which waits for `#1100`.

Other chains: `#1119` comes before `#1123` and `#1124`, and `#1124` comes before `#1120`. `#193` comes before `#1117`. `#1127` comes before `#1110`.

Hand-written from the compile with artifact hash `013cd9f24c7374a5`. When this text and GitHub disagree, GitHub is correct.

### Out of scope for v21.0.0

Braids (several strands combined over a common basis, with a collapse law: the rule that decides the combined result) and witnessed merge are `v22.0.0` work. Domain-purity debt and capability-port design are `v21.2.0` work. Test, ratchet, and docs-process work is in the `Engineering Hygiene` milestone.

### Source of truth

GitHub is the source of truth. Each task is a GitHub issue whose body starts with an `issue-dag/2` frontmatter block, followed by the sections of a canonical Taskalisk template (issues filed from the older numbered house cards keep those headings). The block's `.blocked_by` holds the task's dependencies, and its `.holds` and `.meters` hold its resources. GitHub's native "blocked by" relationships are an optional mirror, and labels and milestones create no edges.

How to read this file: the executive summary above is hand-written. The section between the generated markers is the unchanged output of `taskalisk.py --from-github --emit-roadmap`; do not edit it by hand. That mode has no milestone filter, so the section covers every open modeled issue in this repository and the issues that their frontmatter references, not only `v21.0.0`. At artifact hash `013cd9f24c7374a5`, 13 of its 78 open nodes are outside the `v21.0.0` milestone, and 9 open `v21.0.0` issues have no frontmatter, so the section leaves them out (#224, #232, #523, #565, #824, #905, #1039, #1048, #1199). It is a snapshot, so when it and GitHub differ, GitHub is correct; regenerate it rather than edit it. The section has no branch audit; for worktrees, unmerged branches, and open PRs, run the Taskalisk inventory mode ([`docs/plans/README.md`](docs/plans/README.md#task-plan-house-format)). The status words come from the compiler: `open` means no `.status`, `in-progress` means `.status: active`, `wip` and `in-review` mean an open draft or ready pull request from a branch of this repository, by a trusted author, that closes the issue, `parked` means `.status: parked`, and `blocked` means `.status: blocked`.

<!-- BEGIN GENERATED ISSUE DAG (taskalisk --emit-roadmap; do not edit by hand) -->

Compiled from issue frontmatter (`issue-dag/2`), home `git-stunts/git-warp`, roots `all open home issues`. Artifact hash `a9077efe810cb6b0`. Regenerate with `taskalisk plan [--root <ref>] --emit-roadmap`.

## DAG Structural Health

| Metric | Value |
| --- | --- |
| Open nodes | 369 |
| Reduced edges (raw) | 125 (150) |
| Edge density | 0.0018 (outside band 0.01–0.50) |
| Max parallel width | 279 |
| Critical path (18) | git-stunts/git-warp#1478 → git-stunts/git-warp#1479 → git-stunts/git-warp#1481 → git-stunts/git-warp#1482 → git-stunts/git-warp#1483 → git-stunts/git-warp#1484 → git-stunts/git-warp#1132 → git-stunts/git-warp#1347 → git-stunts/git-warp#1293 → git-stunts/git-warp#816 → git-stunts/git-warp#817 → git-stunts/git-warp#1052 → git-stunts/git-warp#1053 → git-stunts/git-warp#1458 → git-stunts/git-warp#1459 → git-stunts/git-warp#1462 → git-stunts/git-warp#1463 → git-stunts/git-warp#1253 |
| Isolated nodes | 249 |
| Containers excluded | git-stunts/git-warp#1466, git-stunts/git-warp#1194, git-stunts/git-warp#1048, git-stunts/git-warp#1044, git-stunts/git-warp#1039, git-stunts/git-warp#905, git-stunts/git-warp#824, git-stunts/git-warp#565, git-stunts/git-warp#523, git-stunts/git-warp#364, git-stunts/git-warp#261, git-stunts/git-warp#232, git-stunts/git-warp#224, git-stunts/git-warp#123 |

## Ranked Open Frontier (Wave 0)

| Rank | Score | Issue | Title | Status | Unblocks | Depth | Resources | Directly unlocks |
| ---: | ---: | --- | --- | --- | ---: | ---: | --- | --- |
| 1 | 7881 | [git-stunts/git-warp#1478](https://github.com/git-stunts/git-warp/issues/1478) | fix(admission): enforce stateless add-dot writer ownership and derived-basis admission epoch gate | wip | 67 | 18 | — | git-stunts/git-warp#1479 |
| 2 | 1552 | [git-stunts/plumbing#70](https://github.com/git-stunts/plumbing/issues/70) | plumbing errors carry a stable code that is recognised across package copies | wip | 5 | 5 | — | git-stunts/plumbing#64, git-stunts/plumbing#73 |
| 3 | 1231 | [git-stunts/plumbing#46](https://github.com/git-stunts/plumbing/issues/46) | GitTree.toMktreeFormat() labels a mode-160000 gitlink entry commit, not blob | in-review | 2 | 3 | — | git-stunts/plumbing#75 |
| 4 | 1231 | [git-stunts/plumbing#48](https://github.com/git-stunts/plumbing/issues/48) | prependListener('data') and prependOnceListener('data') resume a view paused for nobody | wip | 2 | 3 | — | git-stunts/plumbing#75 |
| 5 | 1231 | [git-stunts/plumbing#88](https://github.com/git-stunts/plumbing/issues/88) | The object-format refusal names the answer git gave instead of printing "object format is ;" | in-review | 2 | 3 | — | git-stunts/plumbing#75 |
| 6 | 1231 | [git-stunts/plumbing#89](https://github.com/git-stunts/plumbing/issues/89) | docs/CUSTOM_RUNNERS.md explains the object-format read a custom runner receives | in-review | 2 | 3 | — | git-stunts/plumbing#75 |
| 7 | 1010 | [git-stunts/git-warp#1245](https://github.com/git-stunts/git-warp/issues/1245) | chore(labels): retire the domain:* labels and keep a record of them | in-progress | 0 | 1 | — | — |
| 8 | 952 | [git-stunts/git-warp#484](https://github.com/git-stunts/git-warp/issues/484) | First-class Witness type | open | 9 | 5 | — | git-stunts/git-warp#567, git-stunts/git-warp#569 |
| 9 | 643 | [git-stunts/git-warp#1334](https://github.com/git-stunts/git-warp/issues/1334) | Record the previous version of each written property value | open | 6 | 4 | — | git-stunts/git-warp#1336, git-stunts/git-warp#1339, git-stunts/git-warp#1465 |
| 10 | 510 | [git-stunts/git-warp#1165](https://github.com/git-stunts/git-warp/issues/1165) | feat(sync): key the peer admission limit by IPv6 /64 prefix | parked | 0 | 1 | — | — |
| 11 | 441 | [git-stunts/git-warp#1320](https://github.com/git-stunts/git-warp/issues/1320) | perf(runtime): measure 100,000 Warp writes for ref growth, bytes and latency | open | 4 | 4 | — | git-stunts/git-warp#1462 |
| 12 | 441 | [git-stunts/git-warp#821](https://github.com/git-stunts/git-warp/issues/821) | Retain and diagnose recursive graph references across CAS boundaries | open | 4 | 4 | — | git-stunts/git-warp#822 |
| 13 | 341 | [git-stunts/plumbing#93](https://github.com/git-stunts/plumbing/issues/93) | A command's stdout stream fails with a typed timeout error at its deadline instead of ending cleanly | open | 3 | 4 | — | git-stunts/plumbing#74 |
| 14 | 332 | [git-stunts/git-warp#437](https://github.com/git-stunts/git-warp/issues/437) | SSTS Conformance Suite | open | 3 | 3 | — | git-stunts/git-warp#397, git-stunts/git-warp#405 |
| 15 | 331 | [git-stunts/git-warp#1437](https://github.com/git-stunts/git-warp/issues/1437) | Restore restricted traversal after noninterference verification | open | 3 | 3 | — | git-stunts/git-warp#1463 |
| 16 | 231 | [git-stunts/git-warp#441](https://github.com/git-stunts/git-warp/issues/441) | \`touched-files-status\` — one command to show every file changed on a branch | open | 2 | 3 | — | git-stunts/git-warp#405 |
| 17 | 231 | [git-stunts/git-warp#517](https://github.com/git-stunts/git-warp/issues/517) | Extract warp-orset as a real published workspace package | open | 2 | 3 | — | git-stunts/git-warp#516 |
| 18 | 231 | [git-stunts/plumbing#95](https://github.com/git-stunts/plumbing/issues/95) | A tree entry's mode and object id are validated at the moment the tree is written | open | 2 | 3 | — | git-stunts/plumbing#75 |
| 19 | 231 | [git-stunts/plumbing#96](https://github.com/git-stunts/plumbing/issues/96) | createCommitFromFiles() with no files is refused up front with ValidationError | open | 2 | 3 | — | git-stunts/plumbing#75 |
| 20 | 231 | [git-stunts/plumbing#97](https://github.com/git-stunts/plumbing/issues/97) | GitStream.getReader() reports a destroyed Node stream as an error, not a normal end | open | 2 | 3 | — | git-stunts/plumbing#75 |
| 21 | 231 | [git-stunts/plumbing#98](https://github.com/git-stunts/plumbing/issues/98) | execute() treats a runner result with timedOut as a timeout even when the exit code is 0 | open | 2 | 3 | — | git-stunts/plumbing#75 |
| 22 | 222 | [git-stunts/git-warp#464](https://github.com/git-stunts/git-warp/issues/464) | Capability ports as a first-class protocol | open | 2 | 2 | — | git-stunts/git-warp#431, git-stunts/git-warp#433 |
| 23 | 121 | [git-stunts/git-cas#144](https://github.com/git-stunts/git-cas/issues/144) | Slice 10: release train v8.0.0 Cleave | blocked | 1 | 2 | — | git-stunts/git-warp#1253 |
| 24 | 121 | [git-stunts/git-cas#179](https://github.com/git-stunts/git-cas/issues/179) | v8.0.0: Verify extra refs in the same ref transaction as a publication | blocked | 1 | 2 | — | git-stunts/git-warp#1025 |
| 25 | 121 | [git-stunts/git-warp#1041](https://github.com/git-stunts/git-warp/issues/1041) | Bound pack count for WARP repositories (save cost grows with packs left by bulk loads) | open | 1 | 2 | — | git-stunts/git-warp#1055 |
| 26 | 121 | [git-stunts/git-warp#1271](https://github.com/git-stunts/git-warp/issues/1271) | fix(hooks): pre-commit lint and ts-policy-check select no TypeScript files | open | 1 | 2 | — | git-stunts/git-warp#1408 |
| 27 | 121 | [git-stunts/git-warp#1389](https://github.com/git-stunts/git-warp/issues/1389) | Recover ownership of git-warp #65 Inspector review findings | open | 1 | 2 | — | git-stunts/git-warp#1392 |
| 28 | 121 | [git-stunts/git-warp#265](https://github.com/git-stunts/git-warp/issues/265) | Error code naming inconsistency across throw sites | open | 1 | 2 | — | git-stunts/git-warp#445 |
| 29 | 121 | [git-stunts/git-warp#391](https://github.com/git-stunts/git-warp/issues/391) | NO GODS CI Report | open | 1 | 2 | — | git-stunts/git-warp#397 |
| 30 | 121 | [git-stunts/git-warp#392](https://github.com/git-stunts/git-warp/issues/392) | Observer Query Coordinate Language | open | 1 | 2 | — | git-stunts/git-warp#395 |
| 31 | 121 | [git-stunts/git-warp#414](https://github.com/git-stunts/git-warp/issues/414) | Controller test harness — mock host with typed capability surface | open | 1 | 2 | — | git-stunts/git-warp#363 |
| 32 | 121 | [git-stunts/git-warp#684](https://github.com/git-stunts/git-warp/issues/684) | COOL IDEA: deterministic multi-writer scenario corpus | open | 1 | 2 | — | git-stunts/git-warp#415 |
| 33 | 10 | [git-stunts/git-warp#1037](https://github.com/git-stunts/git-warp/issues/1037) | Lane.write(edge.remove) always obstructs with git-warp.write.missing-bounded-basis | open | 0 | 1 | — | — |
| 34 | 10 | [git-stunts/git-warp#1076](https://github.com/git-stunts/git-warp/issues/1076) | refactor(api): typed write causes and receipts callers can't create | blocked | 0 | 1 | — | — |
| 35 | 10 | [git-stunts/git-warp#1096](https://github.com/git-stunts/git-warp/issues/1096) | WriteRace cannot distinguish a node named \`a&gt;b:l\` from edge \`a→b:l\` | open | 0 | 1 | — | — |
| 36 | 10 | [git-stunts/git-warp#1098](https://github.com/git-stunts/git-warp/issues/1098) | Stable unit runner: close targeted directory, non-unit, and coverage-include drift gaps | open | 0 | 1 | — | — |
| 37 | 10 | [git-stunts/git-warp#1101](https://github.com/git-stunts/git-warp/issues/1101) | perf(storage): write git-cas ledger objects as packs instead of loose objects | blocked | 0 | 1 | — | — |
| 38 | 10 | [git-stunts/git-warp#1102](https://github.com/git-stunts/git-warp/issues/1102) | test(scripts): kill the whole build process group when the release-artifact build times out | open | 0 | 1 | — | — |
| 39 | 10 | [git-stunts/git-warp#1107](https://github.com/git-stunts/git-warp/issues/1107) | feat(runtime): report retired write-attempt refs and store-unavailable causes through the injected logger | open | 0 | 1 | — | — |
| 40 | 10 | [git-stunts/git-warp#1111](https://github.com/git-stunts/git-warp/issues/1111) | feat(api): let callers tell corruption from transient rejections of execute() | open | 0 | 1 | — | — |
| 41 | 10 | [git-stunts/git-warp#1112](https://github.com/git-stunts/git-warp/issues/1112) | test(coverage): close pre-existing coverage gaps in files that #184 touched | blocked | 0 | 1 | — | — |
| 42 | 10 | [git-stunts/git-warp#1114](https://github.com/git-stunts/git-warp/issues/1114) | Mint attempt ids, recovery nonces and the sweep start through RandomPort | open | 0 | 1 | — | — |
| 43 | 10 | [git-stunts/git-warp#1117](https://github.com/git-stunts/git-warp/issues/1117) | ConflictTargetResolver keeps unreachable structural anchor branches | open | 0 | 1 | — | — |
| 44 | 10 | [git-stunts/git-warp#112](https://github.com/git-stunts/git-warp/issues/112) | API Examples Review Checklist | open | 0 | 1 | — | — |
| 45 | 10 | [git-stunts/git-warp#1120](https://github.com/git-stunts/git-warp/issues/1120) | fix(crdt): a remove that lists another node's dots is accepted, and the two reducers disagree | open | 0 | 1 | — | — |
| 46 | 10 | [git-stunts/git-warp#1123](https://github.com/git-stunts/git-warp/issues/1123) | feat(materialize): replay patches and list receipts in a stable causal order | open | 0 | 1 | — | — |
| 47 | 10 | [git-stunts/git-warp#1134](https://github.com/git-stunts/git-warp/issues/1134) | investigation(custody): should a paused prepare re-inspect and recover evidence already prepared? | open | 0 | 1 | — | — |
| 48 | 10 | [git-stunts/git-warp#1147](https://github.com/git-stunts/git-warp/issues/1147) | test(codec): compare every baseline-accepted CBOR fixture object | open | 0 | 1 | — | — |
| 49 | 10 | [git-stunts/git-warp#1152](https://github.com/git-stunts/git-warp/issues/1152) | feat(sync): measure nonce retention with the injected clock | open | 0 | 1 | — | — |
| 50 | 10 | [git-stunts/git-warp#1157](https://github.com/git-stunts/git-warp/issues/1157) | decision(api): decide the v21 write route for binary and streamed attachments | open | 0 | 1 | — | — |
| 51 | 10 | [git-stunts/git-warp#1158](https://github.com/git-stunts/git-warp/issues/1158) | fix(runtime): resolve or release write attempts that the publication probe cannot reach | open | 0 | 1 | — | — |
| 52 | 10 | [git-stunts/git-warp#116](https://github.com/git-stunts/git-warp/issues/116) | Consumer Test Type-Only Import Coverage | open | 0 | 1 | — | — |
| 53 | 10 | [git-stunts/git-warp#1160](https://github.com/git-stunts/git-warp/issues/1160) | docs(migrations): close the gaps in the v18-to-v19 guide drift checks and wording | open | 0 | 1 | — | — |
| 54 | 10 | [git-stunts/git-warp#1161](https://github.com/git-stunts/git-warp/issues/1161) | fix(runtime): follow-ups from the Warp.open and clone-local write-attempt review | open | 0 | 1 | — | — |
| 55 | 10 | [git-stunts/git-warp#1164](https://github.com/git-stunts/git-warp/issues/1164) | feat(sync): let a syncWith caller tell a rate limit from a protocol fault, and bound a global flood | open | 0 | 1 | — | — |
| 56 | 10 | [git-stunts/git-warp#1168](https://github.com/git-stunts/git-warp/issues/1168) | test(bench): close the cone-showcase witness review follow-ups | open | 0 | 1 | — | — |
| 57 | 10 | [git-stunts/git-warp#117](https://github.com/git-stunts/git-warp/issues/117) | Contributor Review-Loop Hygiene Guide | open | 0 | 1 | — | — |
| 58 | 10 | [git-stunts/git-warp#1171](https://github.com/git-stunts/git-warp/issues/1171) | test(tooling): record the startup witness runs and test a twelfth route move | open | 0 | 1 | — | — |
| 59 | 10 | [git-stunts/git-warp#119](https://github.com/git-stunts/git-warp/issues/119) | Docs Consistency Preflight | open | 0 | 1 | — | — |
| 60 | 10 | [git-stunts/git-warp#1191](https://github.com/git-stunts/git-warp/issues/1191) | test(benchmark): prove trace refusals during file sampling | open | 0 | 1 | — | — |
| 61 | 10 | [git-stunts/git-warp#1199](https://github.com/git-stunts/git-warp/issues/1199) | A materialize batch can keep a removed node or edge alive in the incremental index | open | 0 | 1 | — | — |
| 62 | 10 | [git-stunts/git-warp#120](https://github.com/git-stunts/git-warp/issues/120) | Docs-Version-Sync Pre-Commit Check | open | 0 | 1 | — | — |
| 63 | 10 | [git-stunts/git-warp#122](https://github.com/git-stunts/git-warp/issues/122) | \`scripts/pr-ready\` Merge-Readiness CLI | open | 0 | 1 | — | — |
| 64 | 10 | [git-stunts/git-warp#1226](https://github.com/git-stunts/git-warp/issues/1226) | NodeHttpAdapter 413 test accepts too few socket error codes | open | 0 | 1 | — | — |
| 65 | 10 | [git-stunts/git-warp#1227](https://github.com/git-stunts/git-warp/issues/1227) | Test image builds fail when GitHub release downloads fail | open | 0 | 1 | — | — |
| 66 | 10 | [git-stunts/git-warp#1228](https://github.com/git-stunts/git-warp/issues/1228) | WriterFrontierConvergence setup takes most of its 960 s limit | open | 0 | 1 | — | — |
| 67 | 10 | [git-stunts/git-warp#1229](https://github.com/git-stunts/git-warp/issues/1229) | Passing unit runs print FAIL banners from quarantine-graduate-check | open | 0 | 1 | — | — |
| 68 | 10 | [git-stunts/git-warp#1231](https://github.com/git-stunts/git-warp/issues/1231) | Use a GitHub merge queue for main | open | 0 | 1 | — | — |
| 69 | 10 | [git-stunts/git-warp#1232](https://github.com/git-stunts/git-warp/issues/1232) | Compile CHANGELOG entries from per-PR fragments | open | 0 | 1 | — | — |
| 70 | 10 | [git-stunts/git-warp#1233](https://github.com/git-stunts/git-warp/issues/1233) | Find flaky tests with a retry ledger | open | 0 | 1 | — | — |
| 71 | 10 | [git-stunts/git-warp#1236](https://github.com/git-stunts/git-warp/issues/1236) | Enforce the Optic read work budget, including the cone advance a read starts | open | 0 | 1 | — | — |
| 72 | 10 | [git-stunts/git-warp#1241](https://github.com/git-stunts/git-warp/issues/1241) | Writer pool import must change only writer fields | open | 0 | 1 | — | — |
| 73 | 10 | [git-stunts/git-warp#1244](https://github.com/git-stunts/git-warp/issues/1244) | ci: tell open pull requests when a push to main makes them conflict | open | 0 | 1 | — | — |
| 74 | 10 | [git-stunts/git-warp#1252](https://github.com/git-stunts/git-warp/issues/1252) | fix(storage): two concurrent first writes of the same frontier anchors can fail under a lowered unpack limit | open | 0 | 1 | — | — |
| 75 | 10 | [git-stunts/git-warp#1259](https://github.com/git-stunts/git-warp/issues/1259) | fix(release): maintenance releases take GitHub's Latest release badge | open | 0 | 1 | — | — |
| 76 | 10 | [git-stunts/git-warp#1270](https://github.com/git-stunts/git-warp/issues/1270) | fix(arch): SyncController imports infrastructure adapters from domain code | open | 0 | 1 | — | — |
| 77 | 10 | [git-stunts/git-warp#1276](https://github.com/git-stunts/git-warp/issues/1276) | ci(coverage): publish the coverage-threshold clover report as an artifact | open | 0 | 1 | — | — |
| 78 | 10 | [git-stunts/git-warp#1281](https://github.com/git-stunts/git-warp/issues/1281) | Spike: shared writer-ordinal namespace for the selection plane | open | 0 | 1 | — | — |
| 79 | 10 | [git-stunts/git-warp#1284](https://github.com/git-stunts/git-warp/issues/1284) | feat(checkpoint): checkpoint fact stream emits graph-reference facts (#819 decision 4) | open | 0 | 1 | — | — |
| 80 | 10 | [git-stunts/git-warp#1288](https://github.com/git-stunts/git-warp/issues/1288) | Spike: record edge re-add dots without rewriting selection indexes | open | 0 | 1 | — | — |
| 81 | 10 | [git-stunts/git-warp#129](https://github.com/git-stunts/git-warp/issues/129) | Docs: SECURITY_SYNC.md | open | 0 | 1 | — | — |
| 82 | 10 | [git-stunts/git-warp#1290](https://github.com/git-stunts/git-warp/issues/1290) | Decision: should RegisterPlurality overflow count writes a clear made stale? | open | 0 | 1 | — | — |
| 83 | 10 | [git-stunts/git-warp#1291](https://github.com/git-stunts/git-warp/issues/1291) | chore(deps): bundled DOMPurify in mermaid browser bundles is below 3.4.18 | open | 0 | 1 | — | — |
| 84 | 10 | [git-stunts/git-warp#1299](https://github.com/git-stunts/git-warp/issues/1299) | test(scripts): storage-ownership whole-tree check times out under host load | open | 0 | 1 | — | — |
| 85 | 10 | [git-stunts/git-warp#130](https://github.com/git-stunts/git-warp/issues/130) | Test-File Wildcard Ratchet | open | 0 | 1 | — | — |
| 86 | 10 | [git-stunts/git-warp#1302](https://github.com/git-stunts/git-warp/issues/1302) | test(scripts): cover RunCoverageTests failure paths in process | open | 0 | 1 | — | — |
| 87 | 10 | [git-stunts/git-warp#1303](https://github.com/git-stunts/git-warp/issues/1303) | Decision: which writers may a property reading's LifecyclePlurality name? | open | 0 | 1 | — | — |
| 88 | 10 | [git-stunts/git-warp#1304](https://github.com/git-stunts/git-warp/issues/1304) | Coverage evidence commands: verified diff base and report root, documented preconditions | open | 0 | 1 | — | — |
| 89 | 10 | [git-stunts/git-warp#1305](https://github.com/git-stunts/git-warp/issues/1305) | lint:mermaid renders untracked worktree copies and times out in a main checkout | open | 0 | 1 | — | — |
| 90 | 10 | [git-stunts/git-warp#1306](https://github.com/git-stunts/git-warp/issues/1306) | Spike: establish a write settlement conflict from custody evidence | open | 0 | 1 | — | — |
| 91 | 10 | [git-stunts/git-warp#1311](https://github.com/git-stunts/git-warp/issues/1311) | Spike: reuse dist/ across local Docker runs | open | 0 | 1 | — | — |
| 92 | 10 | [git-stunts/git-warp#1313](https://github.com/git-stunts/git-warp/issues/1313) | Run owned-reference admission in one admission step | open | 0 | 1 | — | — |
| 93 | 10 | [git-stunts/git-warp#1314](https://github.com/git-stunts/git-warp/issues/1314) | Admit other writers' patches in a sync response that holds an owned patch | open | 0 | 1 | — | — |
| 94 | 10 | [git-stunts/git-warp#1315](https://github.com/git-stunts/git-warp/issues/1315) | Optional local quarantine for sync patches that admission refused | open | 0 | 1 | — | — |
| 95 | 10 | [git-stunts/git-warp#1316](https://github.com/git-stunts/git-warp/issues/1316) | Repair the LOW review findings of PR #1272 | open | 0 | 1 | — | — |
| 96 | 10 | [git-stunts/git-warp#1317](https://github.com/git-stunts/git-warp/issues/1317) | Cone fold accepts a block change when the block record and directory are both lost | open | 0 | 1 | — | — |
| 97 | 10 | [git-stunts/git-warp#1318](https://github.com/git-stunts/git-warp/issues/1318) | Dependency image lock: prove ownership with a per-job flag, not a PID | open | 0 | 1 | — | — |
| 98 | 10 | [git-stunts/git-warp#1319](https://github.com/git-stunts/git-warp/issues/1319) | investigation(runtime): power-loss durability of Warp writes | open | 0 | 1 | — | — |
| 99 | 10 | [git-stunts/git-warp#1321](https://github.com/git-stunts/git-warp/issues/1321) | investigation(runtime): why a Warp write takes about 819 ms | open | 0 | 1 | — | — |
| 100 | 10 | [git-stunts/git-warp#1322](https://github.com/git-stunts/git-warp/issues/1322) | bug(api): a single intent skips the 16 MiB descriptor ceiling | open | 0 | 1 | — | — |
| 101 | 10 | [git-stunts/git-warp#1323](https://github.com/git-stunts/git-warp/issues/1323) | Docker deps lock from #1309 can delete a live job's lock (stale-lock takeover race) | open | 0 | 1 | — | — |
| 102 | 10 | [git-stunts/git-warp#1324](https://github.com/git-stunts/git-warp/issues/1324) | Checkpoint-tail admission binding: refuse unbound sources and rebinds; one policy holder | open | 0 | 1 | — | — |
| 103 | 10 | [git-stunts/git-warp#1325](https://github.com/git-stunts/git-warp/issues/1325) | test(write): deterministic witness of the outcome-ledger compare-and-swap | open | 0 | 1 | — | — |
| 104 | 10 | [git-stunts/git-warp#1326](https://github.com/git-stunts/git-warp/issues/1326) | Repair the PR #1280 review follow-ups for Optic edge reads | open | 0 | 1 | — | — |
| 105 | 10 | [git-stunts/git-warp#1331](https://github.com/git-stunts/git-warp/issues/1331) | test: restore a per-writer Git process guard for one write, lost in #1330 | open | 0 | 1 | — | — |
| 106 | 10 | [git-stunts/git-warp#1341](https://github.com/git-stunts/git-warp/issues/1341) | Apply the 2026-12-04 CI-speed rulings: smallest falsifying scale | open | 0 | 1 | — | — |
| 107 | 10 | [git-stunts/git-warp#1342](https://github.com/git-stunts/git-warp/issues/1342) | Paged Optic reads retain their first page's basis until the session ends | open | 0 | 1 | — | — |
| 108 | 10 | [git-stunts/git-warp#1343](https://github.com/git-stunts/git-warp/issues/1343) | Measure the edgesAround pager's per-edge rebuild of centre node properties | open | 0 | 1 | — | — |
| 109 | 10 | [git-stunts/git-warp#1346](https://github.com/git-stunts/git-warp/issues/1346) | test: cover the older uncovered lines in the cone test-support files | open | 0 | 1 | — | — |
| 110 | 10 | [git-stunts/git-warp#1348](https://github.com/git-stunts/git-warp/issues/1348) | Cover older failure-only branches in test helpers touched by #1345 | open | 0 | 1 | — | — |
| 111 | 10 | [git-stunts/git-warp#1351](https://github.com/git-stunts/git-warp/issues/1351) | Public-surface walk treats no-default-lib dependencies as the standard library | open | 0 | 1 | — | — |
| 112 | 10 | [git-stunts/git-warp#1352](https://github.com/git-stunts/git-warp/issues/1352) | Retained-basis readers skip the owned-references mark check | open | 0 | 1 | — | — |
| 113 | 10 | [git-stunts/git-warp#1356](https://github.com/git-stunts/git-warp/issues/1356) | RetentionCost read witness uses random attempt ids; make it deterministic like the write witness | open | 0 | 1 | — | — |
| 114 | 10 | [git-stunts/git-warp#1357](https://github.com/git-stunts/git-warp/issues/1357) | Spike: traversal under a label-restricted grant must not reveal hidden adjacency | open | 0 | 1 | — | — |
| 115 | 10 | [git-stunts/git-warp#1361](https://github.com/git-stunts/git-warp/issues/1361) | Decide how git-warp publishes workspace packages to JSR | open | 0 | 1 | — | — |
| 116 | 10 | [git-stunts/git-warp#1369](https://github.com/git-stunts/git-warp/issues/1369) | Require the Frontier codec in the public serialization signature | open | 0 | 1 | — | — |
| 117 | 10 | [git-stunts/git-warp#137](https://github.com/git-stunts/git-warp/issues/137) | Recursive tree path edge-case benchmark | open | 0 | 1 | — | — |
| 118 | 10 | [git-stunts/git-warp#1370](https://github.com/git-stunts/git-warp/issues/1370) | Catch default-port imports outside git-warp’s domain directories | open | 0 | 1 | — | — |
| 119 | 10 | [git-stunts/git-warp#1371](https://github.com/git-stunts/git-warp/issues/1371) | Describe git-warp streamed sync response limits at the read boundary | open | 0 | 1 | — | — |
| 120 | 10 | [git-stunts/git-warp#1372](https://github.com/git-stunts/git-warp/issues/1372) | Expose expected Continuum artifact admission refusals as typed outcomes | open | 0 | 1 | — | — |
| 121 | 10 | [git-stunts/git-warp#1373](https://github.com/git-stunts/git-warp/issues/1373) | Return the domain diagnostic for a missing checkpoint-tail source | open | 0 | 1 | — | — |
| 122 | 10 | [git-stunts/git-warp#1374](https://github.com/git-stunts/git-warp/issues/1374) | Validate resolved git-warp host ports before use | open | 0 | 1 | — | — |
| 123 | 10 | [git-stunts/git-warp#1375](https://github.com/git-stunts/git-warp/issues/1375) | Declare state serialization ports as required in git-warp types | open | 0 | 1 | — | — |
| 124 | 10 | [git-stunts/git-warp#1376](https://github.com/git-stunts/git-warp/issues/1376) | Make git-warp queued-intent lookup use explicit owner identity | open | 0 | 1 | — | — |
| 125 | 10 | [git-stunts/git-warp#1377](https://github.com/git-stunts/git-warp/issues/1377) | Match git-warp fake codec value admission to the production contract | open | 0 | 1 | — | — |
| 126 | 10 | [git-stunts/git-warp#1378](https://github.com/git-stunts/git-warp/issues/1378) | Make git-warp JSR validation and publication agree on manifest format | open | 0 | 1 | — | — |
| 127 | 10 | [git-stunts/git-warp#1379](https://github.com/git-stunts/git-warp/issues/1379) | Validate git-warp coordinate frontier container shapes | open | 0 | 1 | — | — |
| 128 | 10 | [git-stunts/git-warp#1380](https://github.com/git-stunts/git-warp/issues/1380) | Restrict git-warp worldline dispatch to registered selector kinds | open | 0 | 1 | — | — |
| 129 | 10 | [git-stunts/git-warp#1381](https://github.com/git-stunts/git-warp/issues/1381) | Cover nested codec receivers in git-warp boundary checks | open | 0 | 1 | — | — |
| 130 | 10 | [git-stunts/git-warp#1382](https://github.com/git-stunts/git-warp/issues/1382) | Validate git-warp logical shard payloads at construction | open | 0 | 1 | — | — |
| 131 | 10 | [git-stunts/git-warp#1383](https://github.com/git-stunts/git-warp/issues/1383) | Make git-warp logical index stream shard production lazy | open | 0 | 1 | — | — |
| 132 | 10 | [git-stunts/git-warp#1384](https://github.com/git-stunts/git-warp/issues/1384) | Align WarpStream constructor admission with its iterable contract | open | 0 | 1 | — | — |
| 133 | 10 | [git-stunts/git-warp#1385](https://github.com/git-stunts/git-warp/issues/1385) | Close WarpStream mux inputs on early exit and failure | open | 0 | 1 | — | — |
| 134 | 10 | [git-stunts/git-warp#1386](https://github.com/git-stunts/git-warp/issues/1386) | Release WarpStream tee branches when consumers stop | open | 0 | 1 | — | — |
| 135 | 10 | [git-stunts/git-warp#1387](https://github.com/git-stunts/git-warp/issues/1387) | Deliver buffered WarpStream demux values before source errors | open | 0 | 1 | — | — |
| 136 | 10 | [git-stunts/git-warp#1388](https://github.com/git-stunts/git-warp/issues/1388) | Keep git-warp provenance entry patch evidence stable | open | 0 | 1 | — | — |
| 137 | 10 | [git-stunts/git-warp#1390](https://github.com/git-stunts/git-warp/issues/1390) | Validate in-memory tree entry OIDs before hashing | open | 0 | 1 | — | — |
| 138 | 10 | [git-stunts/git-warp#1391](https://github.com/git-stunts/git-warp/issues/1391) | Validate the Ed25519 trust signature encoding before verification | open | 0 | 1 | — | — |
| 139 | 10 | [git-stunts/git-warp#1393](https://github.com/git-stunts/git-warp/issues/1393) | Scope default git-warp ports to runtime composition | open | 0 | 1 | — | — |
| 140 | 10 | [git-stunts/git-warp#1394](https://github.com/git-stunts/git-warp/issues/1394) | Remove the unused crypto option from WarpStateIndexBuilder | open | 0 | 1 | — | — |
| 141 | 10 | [git-stunts/git-warp#1395](https://github.com/git-stunts/git-warp/issues/1395) | Preserve the default state codec in BTR test helpers | open | 0 | 1 | — | — |
| 142 | 10 | [git-stunts/git-warp#1396](https://github.com/git-stunts/git-warp/issues/1396) | Exercise the typed WarpWorldline admitIntent API in its tests | open | 0 | 1 | — | — |
| 143 | 10 | [git-stunts/git-warp#1397](https://github.com/git-stunts/git-warp/issues/1397) | Validate git-warp intent descriptors at the compatibility boundary | open | 0 | 1 | — | — |
| 144 | 10 | [git-stunts/git-warp#1398](https://github.com/git-stunts/git-warp/issues/1398) | Make the compatibility admission verifier policy explicit | open | 0 | 1 | — | — |
| 145 | 10 | [git-stunts/git-warp#1399](https://github.com/git-stunts/git-warp/issues/1399) | Keep missing bitmap reader codecs distinct from corrupt shards | open | 0 | 1 | — | — |
| 146 | 10 | [git-stunts/git-warp#1400](https://github.com/git-stunts/git-warp/issues/1400) | Require codec options in checkpoint and provenance serialization APIs | open | 0 | 1 | — | — |
| 147 | 10 | [git-stunts/git-warp#1401](https://github.com/git-stunts/git-warp/issues/1401) | Distinguish missing trust crypto from invalid trust records | open | 0 | 1 | — | — |
| 148 | 10 | [git-stunts/git-warp#1402](https://github.com/git-stunts/git-warp/issues/1402) | Require the crypto port in trust record hashing signatures | open | 0 | 1 | — | — |
| 149 | 10 | [git-stunts/git-warp#1403](https://github.com/git-stunts/git-warp/issues/1403) | Distinguish Strand descriptor graph mismatch from malformed encoding | open | 0 | 1 | — | — |
| 150 | 10 | [git-stunts/git-warp#1404](https://github.com/git-stunts/git-warp/issues/1404) | Set one empty-pattern contract for git-warp observers and subscriptions | open | 0 | 1 | — | — |
| 151 | 10 | [git-stunts/git-warp#1405](https://github.com/git-stunts/git-warp/issues/1405) | Assert nested state isolation when git-warp discards compaction | open | 0 | 1 | — | — |
| 152 | 10 | [git-stunts/git-warp#1406](https://github.com/git-stunts/git-warp/issues/1406) | Wait for Bun shutdown before completing the HTTP adapter close callback | open | 0 | 1 | — | — |
| 153 | 10 | [git-stunts/git-warp#1407](https://github.com/git-stunts/git-warp/issues/1407) | Refuse invalid git-warp type policy configuration and incomplete scans | open | 0 | 1 | — | — |
| 154 | 10 | [git-stunts/git-warp#1409](https://github.com/git-stunts/git-warp/issues/1409) | Correct git-warp 11.3.1 type-cleanup and sync path release notes | open | 0 | 1 | — | — |
| 155 | 10 | [git-stunts/git-warp#1410](https://github.com/git-stunts/git-warp/issues/1410) | Let git-warp subscribers unsubscribe from their first replay callback | open | 0 | 1 | — | — |
| 156 | 10 | [git-stunts/git-warp#1411](https://github.com/git-stunts/git-warp/issues/1411) | Use one live frontier for git-warp transfer planning and its comparison digest | open | 0 | 1 | — | — |
| 157 | 10 | [git-stunts/git-warp#1412](https://github.com/git-stunts/git-warp/issues/1412) | Remove the duplicate 15.0.0 heading from the git-warp changelog | open | 0 | 1 | — | — |
| 158 | 10 | [git-stunts/git-warp#1413](https://github.com/git-stunts/git-warp/issues/1413) | Reconcile git-warp 10.2.0 changelog test totals | open | 0 | 1 | — | — |
| 159 | 10 | [git-stunts/git-warp#1414](https://github.com/git-stunts/git-warp/issues/1414) | Reject invalid listRefs limits consistently across git-warp adapters | open | 0 | 1 | — | — |
| 160 | 10 | [git-stunts/git-warp#1415](https://github.com/git-stunts/git-warp/issues/1415) | Emit only changed shards from incremental index updates | open | 0 | 1 | — | — |
| 161 | 10 | [git-stunts/git-warp#1416](https://github.com/git-stunts/git-warp/issues/1416) | Reject unknown edge directions at the logical index boundary | open | 0 | 1 | — | — |
| 162 | 10 | [git-stunts/git-warp#1417](https://github.com/git-stunts/git-warp/issues/1417) | Validate tombstone collections when constructing graph fixtures | open | 0 | 1 | — | — |
| 163 | 10 | [git-stunts/git-warp#1418](https://github.com/git-stunts/git-warp/issues/1418) | Distinguish thrown values from returned values in provider equivalence tests | open | 0 | 1 | — | — |
| 164 | 10 | [git-stunts/git-warp#1419](https://github.com/git-stunts/git-warp/issues/1419) | Detect extra live nodes in full logical index verification | open | 0 | 1 | — | — |
| 165 | 10 | [git-stunts/git-warp#1420](https://github.com/git-stunts/git-warp/issues/1420) | Verify a start node exists before shortcutting self-reachability | open | 0 | 1 | — | — |
| 166 | 10 | [git-stunts/git-warp#1421](https://github.com/git-stunts/git-warp/issues/1421) | Include discovery work in weighted longest-path statistics | open | 0 | 1 | — | — |
| 167 | 10 | [git-stunts/git-warp#1422](https://github.com/git-stunts/git-warp/issues/1422) | Remove empty owner bitmaps during incremental edge removal | open | 0 | 1 | — | — |
| 168 | 10 | [git-stunts/git-warp#1423](https://github.com/git-stunts/git-warp/issues/1423) | Assert indexed query failures are reached before linear fallback | open | 0 | 1 | — | — |
| 169 | 10 | [git-stunts/git-warp#1424](https://github.com/git-stunts/git-warp/issues/1424) | Forward neighbor filters through the async traversal test provider | open | 0 | 1 | — | — |
| 170 | 10 | [git-stunts/git-warp#1425](https://github.com/git-stunts/git-warp/issues/1425) | Assert git-warp’s typed missing-observation refusal in removal tests | open | 0 | 1 | — | — |
| 171 | 10 | [git-stunts/git-warp#1427](https://github.com/git-stunts/git-warp/issues/1427) | Include topology discovery in git-warp reduction metrics | open | 0 | 1 | — | — |
| 172 | 10 | [git-stunts/git-warp#1428](https://github.com/git-stunts/git-warp/issues/1428) | Honor the internal git-warp transitive closure node limit in both phases | open | 0 | 1 | — | — |
| 173 | 10 | [git-stunts/git-warp#1429](https://github.com/git-stunts/git-warp/issues/1429) | Apply git-warp sync deadlines to direct peer requests | open | 0 | 1 | — | — |
| 174 | 10 | [git-stunts/git-warp#1430](https://github.com/git-stunts/git-warp/issues/1430) | Reconcile git-warp’s 10.4.0 changelog date with release evidence | open | 0 | 1 | — | — |
| 175 | 10 | [git-stunts/git-warp#1431](https://github.com/git-stunts/git-warp/issues/1431) | Report elapsed time when a git-warp Doctor check throws | open | 0 | 1 | — | — |
| 176 | 10 | [git-stunts/git-warp#1432](https://github.com/git-stunts/git-warp/issues/1432) | Verify metadata ownership after repeated legacy attachment writes in one patch | open | 0 | 1 | — | — |
| 177 | 10 | [git-stunts/git-warp#1433](https://github.com/git-stunts/git-warp/issues/1433) | Check git-warp’s migration boundary across retired patch ancestry | open | 0 | 1 | — | — |
| 178 | 10 | [git-stunts/git-warp#1434](https://github.com/git-stunts/git-warp/issues/1434) | Normalize missing writer refs consistently in git-warp parent selection | open | 0 | 1 | — | — |
| 179 | 10 | [git-stunts/git-warp#1444](https://github.com/git-stunts/git-warp/issues/1444) | Does an observer read write the substrate marker on an empty graph? | open | 0 | 1 | — | — |
| 180 | 10 | [git-stunts/git-warp#1445](https://github.com/git-stunts/git-warp/issues/1445) | Can Warp.close() finish while read authorization is pending? | open | 0 | 1 | — | — |
| 181 | 10 | [git-stunts/git-warp#146](https://github.com/git-stunts/git-warp/issues/146) | Decide whether policy is an architecture layer | open | 0 | 1 | — | — |
| 182 | 10 | [git-stunts/git-warp#1467](https://github.com/git-stunts/git-warp/issues/1467) | Harden OpticObservation dual-failure cleanup and pinReadRoot timeout reconciliation | open | 0 | 1 | — | — |
| 183 | 10 | [git-stunts/git-warp#1468](https://github.com/git-stunts/git-warp/issues/1468) | Restore restricted structural folds after noninterference verification | open | 0 | 1 | — | — |
| 184 | 10 | [git-stunts/git-warp#1469](https://github.com/git-stunts/git-warp/issues/1469) | Reclaim or recover indeterminate retained-read custody reservations | open | 0 | 1 | — | — |
| 185 | 10 | [git-stunts/git-warp#149](https://github.com/git-stunts/git-warp/issues/149) | Checkpoint schema support contract has drifted | open | 0 | 1 | — | — |
| 186 | 10 | [git-stunts/git-warp#161](https://github.com/git-stunts/git-warp/issues/161) | PROTO_roaring-loader-fallback-opacity | open | 0 | 1 | — | — |
| 187 | 10 | [git-stunts/git-warp#164](https://github.com/git-stunts/git-warp/issues/164) | PROTO_wormhole-service-defensive-tail-branches | open | 0 | 1 | — | — |
| 188 | 10 | [git-stunts/git-warp#171](https://github.com/git-stunts/git-warp/issues/171) | Adapter and native bindings living in src/domain/utils/ | open | 0 | 1 | — | — |
| 189 | 10 | [git-stunts/git-warp#175](https://github.com/git-stunts/git-warp/issues/175) | Repo maintenance scripts still shell out to raw git instead of plumbing | open | 0 | 1 | — | — |
| 190 | 10 | [git-stunts/git-warp#179](https://github.com/git-stunts/git-warp/issues/179) | HTTP sync server has no graceful shutdown | open | 0 | 1 | — | — |
| 191 | 10 | [git-stunts/git-warp#180](https://github.com/git-stunts/git-warp/issues/180) | SyncAuthService uses crypto.randomUUID for HMAC nonce | open | 0 | 1 | — | — |
| 192 | 10 | [git-stunts/git-warp#188](https://github.com/git-stunts/git-warp/issues/188) | CoordinateFactExport has 11 typedef-only domain concepts | open | 0 | 1 | — | — |
| 193 | 10 | [git-stunts/git-warp#190](https://github.com/git-stunts/git-warp/issues/190) | Frontier is a typedef alias for Map with 9 free functions | open | 0 | 1 | — | — |
| 194 | 10 | [git-stunts/git-warp#200](https://github.com/git-stunts/git-warp/issues/200) | strandPublicShape.js is a complex identity transform | open | 0 | 1 | — | — |
| 195 | 10 | [git-stunts/git-warp#201](https://github.com/git-stunts/git-warp/issues/201) | Strand model still lives as a typedef corridor across collaborator files | open | 0 | 1 | — | — |
| 196 | 10 | [git-stunts/git-warp#207](https://github.com/git-stunts/git-warp/issues/207) | WormholeEdge is a typedef with external serialize behavior | open | 0 | 1 | — | — |
| 197 | 10 | [git-stunts/git-warp#209](https://github.com/git-stunts/git-warp/issues/209) | Always-true null/undefined checks on non-nullable values | open | 0 | 1 | — | — |
| 198 | 10 | [git-stunts/git-warp#211](https://github.com/git-stunts/git-warp/issues/211) | CheckpointController mixes checkpoint, GC, and migration | open | 0 | 1 | — | — |
| 199 | 10 | [git-stunts/git-warp#212](https://github.com/git-stunts/git-warp/issues/212) | ComparisonController contains 4 shadow selector classes | open | 0 | 1 | — | — |
| 200 | 10 | [git-stunts/git-warp#215](https://github.com/git-stunts/git-warp/issues/215) | CC_dead-exports-182 | open | 0 | 1 | — | — |
| 201 | 10 | [git-stunts/git-warp#223](https://github.com/git-stunts/git-warp/issues/223) | CC_joinreducer-coupling-hotspot | open | 0 | 1 | — | — |
| 202 | 10 | [git-stunts/git-warp#225](https://github.com/git-stunts/git-warp/issues/225) | LogicalTraversal is a deprecated facade with a broad materialization seam | open | 0 | 1 | — | — |
| 203 | 10 | [git-stunts/git-warp#231](https://github.com/git-stunts/git-warp/issues/231) | QueryController.hasNode assigned via external prototype mutation | open | 0 | 1 | — | — |
| 204 | 10 | [git-stunts/git-warp#233](https://github.com/git-stunts/git-warp/issues/233) | 49 silent catch blocks across the codebase | open | 0 | 1 | — | — |
| 205 | 10 | [git-stunts/git-warp#236](https://github.com/git-stunts/git-warp/issues/236) | TrustRecordService has multiple code smells | open | 0 | 1 | — | — |
| 206 | 10 | [git-stunts/git-warp#237](https://github.com/git-stunts/git-warp/issues/237) | PROTO_trust-record-service-unreachable-exhausted-tails | open | 0 | 1 | — | — |
| 207 | 10 | [git-stunts/git-warp#238](https://github.com/git-stunts/git-warp/issues/238) | git-stunts ecosystem packages are underused | open | 0 | 1 | — | — |
| 208 | 10 | [git-stunts/git-warp#241](https://github.com/git-stunts/git-warp/issues/241) | CborCodec.js exports bare functions, class, and singleton | open | 0 | 1 | — | — |
| 209 | 10 | [git-stunts/git-warp#242](https://github.com/git-stunts/git-warp/issues/242) | CLI persistence shape leaks plumbing into application wiring | open | 0 | 1 | — | — |
| 210 | 10 | [git-stunts/git-warp#243](https://github.com/git-stunts/git-warp/issues/243) | CommitPort has 10 methods mixing 4 concerns | open | 0 | 1 | — | — |
| 211 | 10 | [git-stunts/git-warp#247](https://github.com/git-stunts/git-warp/issues/247) | GraphPersistencePort drops ConfigPort capability and forces side channels | open | 0 | 1 | — | — |
| 212 | 10 | [git-stunts/git-warp#262](https://github.com/git-stunts/git-warp/issues/262) | DagPathFinding.js (705 LOC) has zero tests and 5 functions &gt;50 LOC | open | 0 | 1 | — | — |
| 213 | 10 | [git-stunts/git-warp#274](https://github.com/git-stunts/git-warp/issues/274) | No observability for CRDT conflict resolution rates | open | 0 | 1 | — | — |
| 214 | 10 | [git-stunts/git-warp#276](https://github.com/git-stunts/git-warp/issues/276) | QueryBuilder tests exist but still carry legacy scaffolding sludge | open | 0 | 1 | — | — |
| 215 | 10 | [git-stunts/git-warp#365](https://github.com/git-stunts/git-warp/issues/365) | Test helper overlap — consolidate fixture DSLs | open | 0 | 1 | — | — |
| 216 | 10 | [git-stunts/git-warp#366](https://github.com/git-stunts/git-warp/issues/366) | 20+ test files create incomplete persistence mocks | open | 0 | 1 | — | — |
| 217 | 10 | [git-stunts/git-warp#388](https://github.com/git-stunts/git-warp/issues/388) | topologicalSort always materializes full adjacency | open | 0 | 1 | — | — |
| 218 | 10 | [git-stunts/git-warp#390](https://github.com/git-stunts/git-warp/issues/390) | Source-change guard for doc-only cycles | open | 0 | 1 | — | — |
| 219 | 10 | [git-stunts/git-warp#393](https://github.com/git-stunts/git-warp/issues/393) | Precommit Sludge Guillotine | open | 0 | 1 | — | — |
| 220 | 10 | [git-stunts/git-warp#394](https://github.com/git-stunts/git-warp/issues/394) | Query Cursor Fuzzer | open | 0 | 1 | — | — |
| 221 | 10 | [git-stunts/git-warp#399](https://github.com/git-stunts/git-warp/issues/399) | Canonical byte nouns for hash and signature boundaries | open | 0 | 1 | — | — |
| 222 | 10 | [git-stunts/git-warp#401](https://github.com/git-stunts/git-warp/issues/401) | Expand ADVANCED_GUIDE.md with trust and performance | open | 0 | 1 | — | — |
| 223 | 10 | [git-stunts/git-warp#404](https://github.com/git-stunts/git-warp/issues/404) | Agent ratchet telemetry — per-commit snapshot of tsc/lint/tests | open | 0 | 1 | — | — |
| 224 | 10 | [git-stunts/git-warp#406](https://github.com/git-stunts/git-warp/issues/406) | User-Supplied Resilience Policies via Alfred | open | 0 | 1 | — | — |
| 225 | 10 | [git-stunts/git-warp#416](https://github.com/git-stunts/git-warp/issues/416) | Dead code cemetery — automated detection | open | 0 | 1 | — | — |
| 226 | 10 | [git-stunts/git-warp#417](https://github.com/git-stunts/git-warp/issues/417) | DX_dead-export-ratchet | open | 0 | 1 | — | — |
| 227 | 10 | [git-stunts/git-warp#418](https://github.com/git-stunts/git-warp/issues/418) | Full discriminated unions for RawOpV2 / CanonicalOpV2 with typed fields | open | 0 | 1 | — | — |
| 228 | 10 | [git-stunts/git-warp#419](https://github.com/git-stunts/git-warp/issues/419) | Documentation freshness ratchet | open | 0 | 1 | — | — |
| 229 | 10 | [git-stunts/git-warp#422](https://github.com/git-stunts/git-warp/issues/422) | Golden Blob Museum | open | 0 | 1 | — | — |
| 230 | 10 | [git-stunts/git-warp#424](https://github.com/git-stunts/git-warp/issues/424) | Hex Tripwire Test | open | 0 | 1 | — | — |
| 231 | 10 | [git-stunts/git-warp#425](https://github.com/git-stunts/git-warp/issues/425) | CI gate that audits all invariants on every PR | open | 0 | 1 | — | — |
| 232 | 10 | [git-stunts/git-warp#428](https://github.com/git-stunts/git-warp/issues/428) | Mutation testing to find tests that bless bugs | open | 0 | 1 | — | — |
| 233 | 10 | [git-stunts/git-warp#430](https://github.com/git-stunts/git-warp/issues/430) | Op hydration at the CBOR decode boundary | open | 0 | 1 | — | — |
| 234 | 10 | [git-stunts/git-warp#439](https://github.com/git-stunts/git-warp/issues/439) | ESLint rule for vacuous test assertions | open | 0 | 1 | — | — |
| 235 | 10 | [git-stunts/git-warp#440](https://github.com/git-stunts/git-warp/issues/440) | Test oracle invariants — assert what MUST be true, not what IS true | open | 0 | 1 | — | — |
| 236 | 10 | [git-stunts/git-warp#444](https://github.com/git-stunts/git-warp/issues/444) | Doc-as-test pipeline: run code snippets from docs as tests | open | 0 | 1 | — | — |
| 237 | 10 | [git-stunts/git-warp#450](https://github.com/git-stunts/git-warp/issues/450) | Use @​git-stunts/vault for trust signing keys | open | 0 | 1 | — | — |
| 238 | 10 | [git-stunts/git-warp#451](https://github.com/git-stunts/git-warp/issues/451) | CI alert when change-coupling score increases | open | 0 | 1 | — | — |
| 239 | 10 | [git-stunts/git-warp#452](https://github.com/git-stunts/git-warp/issues/452) | Switch encrypted stores to fixed chunking | open | 0 | 1 | — | — |
| 240 | 10 | [git-stunts/git-warp#453](https://github.com/git-stunts/git-warp/issues/453) | Lazy adapter construction for cold-start optimization | open | 0 | 1 | — | — |
| 241 | 10 | [git-stunts/git-warp#455](https://github.com/git-stunts/git-warp/issues/455) | Native vs WASM Roaring Benchmark Pack | open | 0 | 1 | — | — |
| 242 | 10 | [git-stunts/git-warp#460](https://github.com/git-stunts/git-warp/issues/460) | Aperture-relative merge | open | 0 | 1 | — | — |
| 243 | 10 | [git-stunts/git-warp#463](https://github.com/git-stunts/git-warp/issues/463) | Capability-based security via TypeScript narrowing | open | 0 | 1 | — | — |
| 244 | 10 | [git-stunts/git-warp#465](https://github.com/git-stunts/git-warp/issues/465) | PROTO_change-coupling-breaker | open | 0 | 1 | — | — |
| 245 | 10 | [git-stunts/git-warp#466](https://github.com/git-stunts/git-warp/issues/466) | Common-basis braid explainer | open | 0 | 1 | — | — |
| 246 | 10 | [git-stunts/git-warp#467](https://github.com/git-stunts/git-warp/issues/467) | Conflict distance | open | 0 | 1 | — | — |
| 247 | 10 | [git-stunts/git-warp#468](https://github.com/git-stunts/git-warp/issues/468) | Align BTR shells with Continuum receipt families | open | 0 | 1 | — | — |
| 248 | 10 | [git-stunts/git-warp#472](https://github.com/git-stunts/git-warp/issues/472) | Incremental History Backfill for Git Mirror Use Cases | open | 0 | 1 | — | — |
| 249 | 10 | [git-stunts/git-warp#475](https://github.com/git-stunts/git-warp/issues/475) | Plan → Validate → Execute → Observe pipeline | open | 0 | 1 | — | — |
| 250 | 10 | [git-stunts/git-warp#477](https://github.com/git-stunts/git-warp/issues/477) | WARP provenance layer for safe-context | open | 0 | 1 | — | — |
| 251 | 10 | [git-stunts/git-warp#478](https://github.com/git-stunts/git-warp/issues/478) | Safe path-map materialization pattern | open | 0 | 1 | — | — |
| 252 | 10 | [git-stunts/git-warp#483](https://github.com/git-stunts/git-warp/issues/483) | WarpRuntime.open() as a Builder pattern | open | 0 | 1 | — | — |
| 253 | 10 | [git-stunts/git-warp#485](https://github.com/git-stunts/git-warp/issues/485) | Writer-isolated bisect mode | open | 0 | 1 | — | — |
| 254 | 10 | [git-stunts/git-warp#486](https://github.com/git-stunts/git-warp/issues/486) | Merge geometry open questions | open | 0 | 1 | — | — |
| 255 | 10 | [git-stunts/git-warp#487](https://github.com/git-stunts/git-warp/issues/487) | Content-addressed witnesses in git-cas | open | 0 | 1 | — | — |
| 256 | 10 | [git-stunts/git-warp#488](https://github.com/git-stunts/git-warp/issues/488) | Per-writer key envelope encryption (KEK wrapping) | open | 0 | 1 | — | — |
| 257 | 10 | [git-stunts/git-warp#528](https://github.com/git-stunts/git-warp/issues/528) | Remove per-artifact ports + defaultCodec | open | 0 | 1 | — | — |
| 258 | 10 | [git-stunts/git-warp#578](https://github.com/git-stunts/git-warp/issues/578) | COOL: generate first-use docs guards from the public API cost inventory | open | 0 | 1 | — | — |
| 259 | 10 | [git-stunts/git-warp#601](https://github.com/git-stunts/git-warp/issues/601) | COOL IDEA: repository inventory witness command | open | 0 | 1 | — | — |
| 260 | 10 | [git-stunts/git-warp#602](https://github.com/git-stunts/git-warp/issues/602) | COOL IDEA: batch PR witness dashboard | open | 0 | 1 | — | — |
| 261 | 10 | [git-stunts/git-warp#603](https://github.com/git-stunts/git-warp/issues/603) | COOL IDEA: issue completion scanner | open | 0 | 1 | — | — |
| 262 | 10 | [git-stunts/git-warp#619](https://github.com/git-stunts/git-warp/issues/619) | Generate an issue triage report for bad-code batch planning | open | 0 | 1 | — | — |
| 263 | 10 | [git-stunts/git-warp#625](https://github.com/git-stunts/git-warp/issues/625) | Decide native vs translated continuum.debug.hello.v1 posture | open | 0 | 1 | — | — |
| 264 | 10 | [git-stunts/git-warp#668](https://github.com/git-stunts/git-warp/issues/668) | Refactor strand tests off the private-member mega-harness | open | 0 | 1 | — | — |
| 265 | 10 | [git-stunts/git-warp#671](https://github.com/git-stunts/git-warp/issues/671) | Remove stale source comments that cite retired design/spec docs | open | 0 | 1 | — | — |
| 266 | 10 | [git-stunts/git-warp#690](https://github.com/git-stunts/git-warp/issues/690) | COOL IDEA: generate post-release retrospective scaffolds | open | 0 | 1 | — | — |
| 267 | 10 | [git-stunts/git-warp#691](https://github.com/git-stunts/git-warp/issues/691) | COOL IDEA: validate the release state machine | open | 0 | 1 | — | — |
| 268 | 10 | [git-stunts/git-warp#704](https://github.com/git-stunts/git-warp/issues/704) | Follow-on generated codec pilot: checkpoint fact/shard transport | open | 0 | 1 | — | — |
| 269 | 10 | [git-stunts/git-warp#707](https://github.com/git-stunts/git-warp/issues/707) | cool-ideas: Stigmergic hint pre-warm cache for unmaterialized intents | open | 0 | 1 | — | — |
| 270 | 10 | [git-stunts/git-warp#812](https://github.com/git-stunts/git-warp/issues/812) | Reuse an explicitly verified migration rehearsal | open | 0 | 1 | — | — |
| 271 | 10 | [git-stunts/git-warp#828](https://github.com/git-stunts/git-warp/issues/828) | COOL IDEA™: publish a reusable Wesley target for generated domain SDKs | open | 0 | 1 | — | — |
| 272 | 10 | [git-stunts/git-warp#841](https://github.com/git-stunts/git-warp/issues/841) | COOL IDEA™: extend machine-local path hygiene to GitHub metadata | open | 0 | 1 | — | — |
| 273 | 10 | [git-stunts/git-warp#856](https://github.com/git-stunts/git-warp/issues/856) | BAD CODE™: make the formatter contract match checked-in TypeScript | open | 0 | 1 | — | — |
| 274 | 10 | [git-stunts/git-warp#861](https://github.com/git-stunts/git-warp/issues/861) | BAD CODE™: retire the shell-based JSR npm publication shim | open | 0 | 1 | — | — |
| 275 | 10 | [git-stunts/git-warp#896](https://github.com/git-stunts/git-warp/issues/896) | JoinReducerSession exceeds the 500-line source cap under a size relaxation | open | 0 | 1 | — | — |
| 276 | 10 | [git-stunts/git-warp#974](https://github.com/git-stunts/git-warp/issues/974) | Reduce small-write process and storage overhead with measured evidence | open | 0 | 1 | — | — |
| 277 | 10 | [git-stunts/git-warp#982](https://github.com/git-stunts/git-warp/issues/982) | Remove duplicate schema-library majors from the install graph | blocked | 0 | 1 | — | — |
| 278 | 10 | [git-stunts/git-warp#983](https://github.com/git-stunts/git-warp/issues/983) | Keep TUI dependencies outside the default library install | blocked | 0 | 1 | — | — |
| 279 | 10 | [git-stunts/git-warp#999](https://github.com/git-stunts/git-warp/issues/999) | Define safe Git transfer for strand, intent, audit, and trust refs | open | 0 | 1 | — | — |

### Conflict-Free git-locks Batch

- [git-stunts/git-warp#1478](https://github.com/git-stunts/git-warp/issues/1478) fix(admission): enforce stateless add-dot writer ownership and derived-basis admission epoch gate — no resources
- [git-stunts/plumbing#70](https://github.com/git-stunts/plumbing/issues/70) plumbing errors carry a stable code that is recognised across package copies — no resources
- [git-stunts/plumbing#46](https://github.com/git-stunts/plumbing/issues/46) GitTree.toMktreeFormat() labels a mode-160000 gitlink entry commit, not blob — no resources
- [git-stunts/plumbing#48](https://github.com/git-stunts/plumbing/issues/48) prependListener('data') and prependOnceListener('data') resume a view paused for nobody — no resources
- [git-stunts/plumbing#88](https://github.com/git-stunts/plumbing/issues/88) The object-format refusal names the answer git gave instead of printing "object format is ;" — no resources
- [git-stunts/plumbing#89](https://github.com/git-stunts/plumbing/issues/89) docs/CUSTOM_RUNNERS.md explains the object-format read a custom runner receives — no resources
- [git-stunts/git-warp#1245](https://github.com/git-stunts/git-warp/issues/1245) chore(labels): retire the domain:* labels and keep a record of them — no resources
- [git-stunts/git-warp#484](https://github.com/git-stunts/git-warp/issues/484) First-class Witness type — no resources
- [git-stunts/git-warp#1334](https://github.com/git-stunts/git-warp/issues/1334) Record the previous version of each written property value — no resources
- [git-stunts/git-warp#1165](https://github.com/git-stunts/git-warp/issues/1165) feat(sync): key the peer admission limit by IPv6 /64 prefix — no resources
- [git-stunts/git-warp#1320](https://github.com/git-stunts/git-warp/issues/1320) perf(runtime): measure 100,000 Warp writes for ref growth, bytes and latency — no resources
- [git-stunts/git-warp#821](https://github.com/git-stunts/git-warp/issues/821) Retain and diagnose recursive graph references across CAS boundaries — no resources
- [git-stunts/plumbing#93](https://github.com/git-stunts/plumbing/issues/93) A command's stdout stream fails with a typed timeout error at its deadline instead of ending cleanly — no resources
- [git-stunts/git-warp#437](https://github.com/git-stunts/git-warp/issues/437) SSTS Conformance Suite — no resources
- [git-stunts/git-warp#1437](https://github.com/git-stunts/git-warp/issues/1437) Restore restricted traversal after noninterference verification — no resources
- [git-stunts/git-warp#441](https://github.com/git-stunts/git-warp/issues/441) \`touched-files-status\` — one command to show every file changed on a branch — no resources
- [git-stunts/git-warp#517](https://github.com/git-stunts/git-warp/issues/517) Extract warp-orset as a real published workspace package — no resources
- [git-stunts/plumbing#95](https://github.com/git-stunts/plumbing/issues/95) A tree entry's mode and object id are validated at the moment the tree is written — no resources
- [git-stunts/plumbing#96](https://github.com/git-stunts/plumbing/issues/96) createCommitFromFiles() with no files is refused up front with ValidationError — no resources
- [git-stunts/plumbing#97](https://github.com/git-stunts/plumbing/issues/97) GitStream.getReader() reports a destroyed Node stream as an error, not a normal end — no resources
- [git-stunts/plumbing#98](https://github.com/git-stunts/plumbing/issues/98) execute() treats a runner result with timedOut as a timeout even when the exit code is 0 — no resources
- [git-stunts/git-warp#464](https://github.com/git-stunts/git-warp/issues/464) Capability ports as a first-class protocol — no resources
- [git-stunts/git-warp#1041](https://github.com/git-stunts/git-warp/issues/1041) Bound pack count for WARP repositories (save cost grows with packs left by bulk loads) — no resources
- [git-stunts/git-warp#1271](https://github.com/git-stunts/git-warp/issues/1271) fix(hooks): pre-commit lint and ts-policy-check select no TypeScript files — no resources
- [git-stunts/git-warp#1389](https://github.com/git-stunts/git-warp/issues/1389) Recover ownership of git-warp #65 Inspector review findings — no resources
- [git-stunts/git-warp#265](https://github.com/git-stunts/git-warp/issues/265) Error code naming inconsistency across throw sites — no resources
- [git-stunts/git-warp#391](https://github.com/git-stunts/git-warp/issues/391) NO GODS CI Report — no resources
- [git-stunts/git-warp#392](https://github.com/git-stunts/git-warp/issues/392) Observer Query Coordinate Language — no resources
- [git-stunts/git-warp#414](https://github.com/git-stunts/git-warp/issues/414) Controller test harness — mock host with typed capability surface — no resources
- [git-stunts/git-warp#684](https://github.com/git-stunts/git-warp/issues/684) COOL IDEA: deterministic multi-writer scenario corpus — no resources
- [git-stunts/git-warp#1037](https://github.com/git-stunts/git-warp/issues/1037) Lane.write(edge.remove) always obstructs with git-warp.write.missing-bounded-basis — no resources
- [git-stunts/git-warp#1096](https://github.com/git-stunts/git-warp/issues/1096) WriteRace cannot distinguish a node named \`a&gt;b:l\` from edge \`a→b:l\` — no resources
- [git-stunts/git-warp#1098](https://github.com/git-stunts/git-warp/issues/1098) Stable unit runner: close targeted directory, non-unit, and coverage-include drift gaps — no resources
- [git-stunts/git-warp#1102](https://github.com/git-stunts/git-warp/issues/1102) test(scripts): kill the whole build process group when the release-artifact build times out — no resources
- [git-stunts/git-warp#1107](https://github.com/git-stunts/git-warp/issues/1107) feat(runtime): report retired write-attempt refs and store-unavailable causes through the injected logger — no resources
- [git-stunts/git-warp#1111](https://github.com/git-stunts/git-warp/issues/1111) feat(api): let callers tell corruption from transient rejections of execute() — no resources
- [git-stunts/git-warp#1114](https://github.com/git-stunts/git-warp/issues/1114) Mint attempt ids, recovery nonces and the sweep start through RandomPort — no resources
- [git-stunts/git-warp#1117](https://github.com/git-stunts/git-warp/issues/1117) ConflictTargetResolver keeps unreachable structural anchor branches — no resources
- [git-stunts/git-warp#112](https://github.com/git-stunts/git-warp/issues/112) API Examples Review Checklist — no resources
- [git-stunts/git-warp#1120](https://github.com/git-stunts/git-warp/issues/1120) fix(crdt): a remove that lists another node's dots is accepted, and the two reducers disagree — no resources
- [git-stunts/git-warp#1123](https://github.com/git-stunts/git-warp/issues/1123) feat(materialize): replay patches and list receipts in a stable causal order — no resources
- [git-stunts/git-warp#1134](https://github.com/git-stunts/git-warp/issues/1134) investigation(custody): should a paused prepare re-inspect and recover evidence already prepared? — no resources
- [git-stunts/git-warp#1147](https://github.com/git-stunts/git-warp/issues/1147) test(codec): compare every baseline-accepted CBOR fixture object — no resources
- [git-stunts/git-warp#1152](https://github.com/git-stunts/git-warp/issues/1152) feat(sync): measure nonce retention with the injected clock — no resources
- [git-stunts/git-warp#1157](https://github.com/git-stunts/git-warp/issues/1157) decision(api): decide the v21 write route for binary and streamed attachments — no resources
- [git-stunts/git-warp#1158](https://github.com/git-stunts/git-warp/issues/1158) fix(runtime): resolve or release write attempts that the publication probe cannot reach — no resources
- [git-stunts/git-warp#116](https://github.com/git-stunts/git-warp/issues/116) Consumer Test Type-Only Import Coverage — no resources
- [git-stunts/git-warp#1160](https://github.com/git-stunts/git-warp/issues/1160) docs(migrations): close the gaps in the v18-to-v19 guide drift checks and wording — no resources
- [git-stunts/git-warp#1161](https://github.com/git-stunts/git-warp/issues/1161) fix(runtime): follow-ups from the Warp.open and clone-local write-attempt review — no resources
- [git-stunts/git-warp#1164](https://github.com/git-stunts/git-warp/issues/1164) feat(sync): let a syncWith caller tell a rate limit from a protocol fault, and bound a global flood — no resources
- [git-stunts/git-warp#1168](https://github.com/git-stunts/git-warp/issues/1168) test(bench): close the cone-showcase witness review follow-ups — no resources
- [git-stunts/git-warp#117](https://github.com/git-stunts/git-warp/issues/117) Contributor Review-Loop Hygiene Guide — no resources
- [git-stunts/git-warp#1171](https://github.com/git-stunts/git-warp/issues/1171) test(tooling): record the startup witness runs and test a twelfth route move — no resources
- [git-stunts/git-warp#119](https://github.com/git-stunts/git-warp/issues/119) Docs Consistency Preflight — no resources
- [git-stunts/git-warp#1191](https://github.com/git-stunts/git-warp/issues/1191) test(benchmark): prove trace refusals during file sampling — no resources
- [git-stunts/git-warp#1199](https://github.com/git-stunts/git-warp/issues/1199) A materialize batch can keep a removed node or edge alive in the incremental index — no resources
- [git-stunts/git-warp#120](https://github.com/git-stunts/git-warp/issues/120) Docs-Version-Sync Pre-Commit Check — no resources
- [git-stunts/git-warp#122](https://github.com/git-stunts/git-warp/issues/122) \`scripts/pr-ready\` Merge-Readiness CLI — no resources
- [git-stunts/git-warp#1226](https://github.com/git-stunts/git-warp/issues/1226) NodeHttpAdapter 413 test accepts too few socket error codes — no resources
- [git-stunts/git-warp#1227](https://github.com/git-stunts/git-warp/issues/1227) Test image builds fail when GitHub release downloads fail — no resources
- [git-stunts/git-warp#1228](https://github.com/git-stunts/git-warp/issues/1228) WriterFrontierConvergence setup takes most of its 960 s limit — no resources
- [git-stunts/git-warp#1229](https://github.com/git-stunts/git-warp/issues/1229) Passing unit runs print FAIL banners from quarantine-graduate-check — no resources
- [git-stunts/git-warp#1231](https://github.com/git-stunts/git-warp/issues/1231) Use a GitHub merge queue for main — no resources
- [git-stunts/git-warp#1232](https://github.com/git-stunts/git-warp/issues/1232) Compile CHANGELOG entries from per-PR fragments — no resources
- [git-stunts/git-warp#1233](https://github.com/git-stunts/git-warp/issues/1233) Find flaky tests with a retry ledger — no resources
- [git-stunts/git-warp#1236](https://github.com/git-stunts/git-warp/issues/1236) Enforce the Optic read work budget, including the cone advance a read starts — no resources
- [git-stunts/git-warp#1241](https://github.com/git-stunts/git-warp/issues/1241) Writer pool import must change only writer fields — no resources
- [git-stunts/git-warp#1244](https://github.com/git-stunts/git-warp/issues/1244) ci: tell open pull requests when a push to main makes them conflict — no resources
- [git-stunts/git-warp#1252](https://github.com/git-stunts/git-warp/issues/1252) fix(storage): two concurrent first writes of the same frontier anchors can fail under a lowered unpack limit — no resources
- [git-stunts/git-warp#1259](https://github.com/git-stunts/git-warp/issues/1259) fix(release): maintenance releases take GitHub's Latest release badge — no resources
- [git-stunts/git-warp#1270](https://github.com/git-stunts/git-warp/issues/1270) fix(arch): SyncController imports infrastructure adapters from domain code — no resources
- [git-stunts/git-warp#1276](https://github.com/git-stunts/git-warp/issues/1276) ci(coverage): publish the coverage-threshold clover report as an artifact — no resources
- [git-stunts/git-warp#1281](https://github.com/git-stunts/git-warp/issues/1281) Spike: shared writer-ordinal namespace for the selection plane — no resources
- [git-stunts/git-warp#1284](https://github.com/git-stunts/git-warp/issues/1284) feat(checkpoint): checkpoint fact stream emits graph-reference facts (#819 decision 4) — no resources
- [git-stunts/git-warp#1288](https://github.com/git-stunts/git-warp/issues/1288) Spike: record edge re-add dots without rewriting selection indexes — no resources
- [git-stunts/git-warp#129](https://github.com/git-stunts/git-warp/issues/129) Docs: SECURITY_SYNC.md — no resources
- [git-stunts/git-warp#1290](https://github.com/git-stunts/git-warp/issues/1290) Decision: should RegisterPlurality overflow count writes a clear made stale? — no resources
- [git-stunts/git-warp#1291](https://github.com/git-stunts/git-warp/issues/1291) chore(deps): bundled DOMPurify in mermaid browser bundles is below 3.4.18 — no resources
- [git-stunts/git-warp#1299](https://github.com/git-stunts/git-warp/issues/1299) test(scripts): storage-ownership whole-tree check times out under host load — no resources
- [git-stunts/git-warp#130](https://github.com/git-stunts/git-warp/issues/130) Test-File Wildcard Ratchet — no resources
- [git-stunts/git-warp#1302](https://github.com/git-stunts/git-warp/issues/1302) test(scripts): cover RunCoverageTests failure paths in process — no resources
- [git-stunts/git-warp#1303](https://github.com/git-stunts/git-warp/issues/1303) Decision: which writers may a property reading's LifecyclePlurality name? — no resources
- [git-stunts/git-warp#1304](https://github.com/git-stunts/git-warp/issues/1304) Coverage evidence commands: verified diff base and report root, documented preconditions — no resources
- [git-stunts/git-warp#1305](https://github.com/git-stunts/git-warp/issues/1305) lint:mermaid renders untracked worktree copies and times out in a main checkout — no resources
- [git-stunts/git-warp#1306](https://github.com/git-stunts/git-warp/issues/1306) Spike: establish a write settlement conflict from custody evidence — no resources
- [git-stunts/git-warp#1311](https://github.com/git-stunts/git-warp/issues/1311) Spike: reuse dist/ across local Docker runs — no resources
- [git-stunts/git-warp#1313](https://github.com/git-stunts/git-warp/issues/1313) Run owned-reference admission in one admission step — no resources
- [git-stunts/git-warp#1314](https://github.com/git-stunts/git-warp/issues/1314) Admit other writers' patches in a sync response that holds an owned patch — no resources
- [git-stunts/git-warp#1315](https://github.com/git-stunts/git-warp/issues/1315) Optional local quarantine for sync patches that admission refused — no resources
- [git-stunts/git-warp#1316](https://github.com/git-stunts/git-warp/issues/1316) Repair the LOW review findings of PR #1272 — no resources
- [git-stunts/git-warp#1317](https://github.com/git-stunts/git-warp/issues/1317) Cone fold accepts a block change when the block record and directory are both lost — no resources
- [git-stunts/git-warp#1318](https://github.com/git-stunts/git-warp/issues/1318) Dependency image lock: prove ownership with a per-job flag, not a PID — no resources
- [git-stunts/git-warp#1319](https://github.com/git-stunts/git-warp/issues/1319) investigation(runtime): power-loss durability of Warp writes — no resources
- [git-stunts/git-warp#1321](https://github.com/git-stunts/git-warp/issues/1321) investigation(runtime): why a Warp write takes about 819 ms — no resources
- [git-stunts/git-warp#1322](https://github.com/git-stunts/git-warp/issues/1322) bug(api): a single intent skips the 16 MiB descriptor ceiling — no resources
- [git-stunts/git-warp#1323](https://github.com/git-stunts/git-warp/issues/1323) Docker deps lock from #1309 can delete a live job's lock (stale-lock takeover race) — no resources
- [git-stunts/git-warp#1324](https://github.com/git-stunts/git-warp/issues/1324) Checkpoint-tail admission binding: refuse unbound sources and rebinds; one policy holder — no resources
- [git-stunts/git-warp#1325](https://github.com/git-stunts/git-warp/issues/1325) test(write): deterministic witness of the outcome-ledger compare-and-swap — no resources
- [git-stunts/git-warp#1326](https://github.com/git-stunts/git-warp/issues/1326) Repair the PR #1280 review follow-ups for Optic edge reads — no resources
- [git-stunts/git-warp#1331](https://github.com/git-stunts/git-warp/issues/1331) test: restore a per-writer Git process guard for one write, lost in #1330 — no resources
- [git-stunts/git-warp#1341](https://github.com/git-stunts/git-warp/issues/1341) Apply the 2026-12-04 CI-speed rulings: smallest falsifying scale — no resources
- [git-stunts/git-warp#1342](https://github.com/git-stunts/git-warp/issues/1342) Paged Optic reads retain their first page's basis until the session ends — no resources
- [git-stunts/git-warp#1343](https://github.com/git-stunts/git-warp/issues/1343) Measure the edgesAround pager's per-edge rebuild of centre node properties — no resources
- [git-stunts/git-warp#1346](https://github.com/git-stunts/git-warp/issues/1346) test: cover the older uncovered lines in the cone test-support files — no resources
- [git-stunts/git-warp#1348](https://github.com/git-stunts/git-warp/issues/1348) Cover older failure-only branches in test helpers touched by #1345 — no resources
- [git-stunts/git-warp#1351](https://github.com/git-stunts/git-warp/issues/1351) Public-surface walk treats no-default-lib dependencies as the standard library — no resources
- [git-stunts/git-warp#1352](https://github.com/git-stunts/git-warp/issues/1352) Retained-basis readers skip the owned-references mark check — no resources
- [git-stunts/git-warp#1356](https://github.com/git-stunts/git-warp/issues/1356) RetentionCost read witness uses random attempt ids; make it deterministic like the write witness — no resources
- [git-stunts/git-warp#1357](https://github.com/git-stunts/git-warp/issues/1357) Spike: traversal under a label-restricted grant must not reveal hidden adjacency — no resources
- [git-stunts/git-warp#1361](https://github.com/git-stunts/git-warp/issues/1361) Decide how git-warp publishes workspace packages to JSR — no resources
- [git-stunts/git-warp#1369](https://github.com/git-stunts/git-warp/issues/1369) Require the Frontier codec in the public serialization signature — no resources
- [git-stunts/git-warp#137](https://github.com/git-stunts/git-warp/issues/137) Recursive tree path edge-case benchmark — no resources
- [git-stunts/git-warp#1370](https://github.com/git-stunts/git-warp/issues/1370) Catch default-port imports outside git-warp’s domain directories — no resources
- [git-stunts/git-warp#1371](https://github.com/git-stunts/git-warp/issues/1371) Describe git-warp streamed sync response limits at the read boundary — no resources
- [git-stunts/git-warp#1372](https://github.com/git-stunts/git-warp/issues/1372) Expose expected Continuum artifact admission refusals as typed outcomes — no resources
- [git-stunts/git-warp#1373](https://github.com/git-stunts/git-warp/issues/1373) Return the domain diagnostic for a missing checkpoint-tail source — no resources
- [git-stunts/git-warp#1374](https://github.com/git-stunts/git-warp/issues/1374) Validate resolved git-warp host ports before use — no resources
- [git-stunts/git-warp#1375](https://github.com/git-stunts/git-warp/issues/1375) Declare state serialization ports as required in git-warp types — no resources
- [git-stunts/git-warp#1376](https://github.com/git-stunts/git-warp/issues/1376) Make git-warp queued-intent lookup use explicit owner identity — no resources
- [git-stunts/git-warp#1377](https://github.com/git-stunts/git-warp/issues/1377) Match git-warp fake codec value admission to the production contract — no resources
- [git-stunts/git-warp#1378](https://github.com/git-stunts/git-warp/issues/1378) Make git-warp JSR validation and publication agree on manifest format — no resources
- [git-stunts/git-warp#1379](https://github.com/git-stunts/git-warp/issues/1379) Validate git-warp coordinate frontier container shapes — no resources
- [git-stunts/git-warp#1380](https://github.com/git-stunts/git-warp/issues/1380) Restrict git-warp worldline dispatch to registered selector kinds — no resources
- [git-stunts/git-warp#1381](https://github.com/git-stunts/git-warp/issues/1381) Cover nested codec receivers in git-warp boundary checks — no resources
- [git-stunts/git-warp#1382](https://github.com/git-stunts/git-warp/issues/1382) Validate git-warp logical shard payloads at construction — no resources
- [git-stunts/git-warp#1383](https://github.com/git-stunts/git-warp/issues/1383) Make git-warp logical index stream shard production lazy — no resources
- [git-stunts/git-warp#1384](https://github.com/git-stunts/git-warp/issues/1384) Align WarpStream constructor admission with its iterable contract — no resources
- [git-stunts/git-warp#1385](https://github.com/git-stunts/git-warp/issues/1385) Close WarpStream mux inputs on early exit and failure — no resources
- [git-stunts/git-warp#1386](https://github.com/git-stunts/git-warp/issues/1386) Release WarpStream tee branches when consumers stop — no resources
- [git-stunts/git-warp#1387](https://github.com/git-stunts/git-warp/issues/1387) Deliver buffered WarpStream demux values before source errors — no resources
- [git-stunts/git-warp#1388](https://github.com/git-stunts/git-warp/issues/1388) Keep git-warp provenance entry patch evidence stable — no resources
- [git-stunts/git-warp#1390](https://github.com/git-stunts/git-warp/issues/1390) Validate in-memory tree entry OIDs before hashing — no resources
- [git-stunts/git-warp#1391](https://github.com/git-stunts/git-warp/issues/1391) Validate the Ed25519 trust signature encoding before verification — no resources
- [git-stunts/git-warp#1393](https://github.com/git-stunts/git-warp/issues/1393) Scope default git-warp ports to runtime composition — no resources
- [git-stunts/git-warp#1394](https://github.com/git-stunts/git-warp/issues/1394) Remove the unused crypto option from WarpStateIndexBuilder — no resources
- [git-stunts/git-warp#1395](https://github.com/git-stunts/git-warp/issues/1395) Preserve the default state codec in BTR test helpers — no resources
- [git-stunts/git-warp#1396](https://github.com/git-stunts/git-warp/issues/1396) Exercise the typed WarpWorldline admitIntent API in its tests — no resources
- [git-stunts/git-warp#1397](https://github.com/git-stunts/git-warp/issues/1397) Validate git-warp intent descriptors at the compatibility boundary — no resources
- [git-stunts/git-warp#1398](https://github.com/git-stunts/git-warp/issues/1398) Make the compatibility admission verifier policy explicit — no resources
- [git-stunts/git-warp#1399](https://github.com/git-stunts/git-warp/issues/1399) Keep missing bitmap reader codecs distinct from corrupt shards — no resources
- [git-stunts/git-warp#1400](https://github.com/git-stunts/git-warp/issues/1400) Require codec options in checkpoint and provenance serialization APIs — no resources
- [git-stunts/git-warp#1401](https://github.com/git-stunts/git-warp/issues/1401) Distinguish missing trust crypto from invalid trust records — no resources
- [git-stunts/git-warp#1402](https://github.com/git-stunts/git-warp/issues/1402) Require the crypto port in trust record hashing signatures — no resources
- [git-stunts/git-warp#1403](https://github.com/git-stunts/git-warp/issues/1403) Distinguish Strand descriptor graph mismatch from malformed encoding — no resources
- [git-stunts/git-warp#1404](https://github.com/git-stunts/git-warp/issues/1404) Set one empty-pattern contract for git-warp observers and subscriptions — no resources
- [git-stunts/git-warp#1405](https://github.com/git-stunts/git-warp/issues/1405) Assert nested state isolation when git-warp discards compaction — no resources
- [git-stunts/git-warp#1406](https://github.com/git-stunts/git-warp/issues/1406) Wait for Bun shutdown before completing the HTTP adapter close callback — no resources
- [git-stunts/git-warp#1407](https://github.com/git-stunts/git-warp/issues/1407) Refuse invalid git-warp type policy configuration and incomplete scans — no resources
- [git-stunts/git-warp#1409](https://github.com/git-stunts/git-warp/issues/1409) Correct git-warp 11.3.1 type-cleanup and sync path release notes — no resources
- [git-stunts/git-warp#1410](https://github.com/git-stunts/git-warp/issues/1410) Let git-warp subscribers unsubscribe from their first replay callback — no resources
- [git-stunts/git-warp#1411](https://github.com/git-stunts/git-warp/issues/1411) Use one live frontier for git-warp transfer planning and its comparison digest — no resources
- [git-stunts/git-warp#1412](https://github.com/git-stunts/git-warp/issues/1412) Remove the duplicate 15.0.0 heading from the git-warp changelog — no resources
- [git-stunts/git-warp#1413](https://github.com/git-stunts/git-warp/issues/1413) Reconcile git-warp 10.2.0 changelog test totals — no resources
- [git-stunts/git-warp#1414](https://github.com/git-stunts/git-warp/issues/1414) Reject invalid listRefs limits consistently across git-warp adapters — no resources
- [git-stunts/git-warp#1415](https://github.com/git-stunts/git-warp/issues/1415) Emit only changed shards from incremental index updates — no resources
- [git-stunts/git-warp#1416](https://github.com/git-stunts/git-warp/issues/1416) Reject unknown edge directions at the logical index boundary — no resources
- [git-stunts/git-warp#1417](https://github.com/git-stunts/git-warp/issues/1417) Validate tombstone collections when constructing graph fixtures — no resources
- [git-stunts/git-warp#1418](https://github.com/git-stunts/git-warp/issues/1418) Distinguish thrown values from returned values in provider equivalence tests — no resources
- [git-stunts/git-warp#1419](https://github.com/git-stunts/git-warp/issues/1419) Detect extra live nodes in full logical index verification — no resources
- [git-stunts/git-warp#1420](https://github.com/git-stunts/git-warp/issues/1420) Verify a start node exists before shortcutting self-reachability — no resources
- [git-stunts/git-warp#1421](https://github.com/git-stunts/git-warp/issues/1421) Include discovery work in weighted longest-path statistics — no resources
- [git-stunts/git-warp#1422](https://github.com/git-stunts/git-warp/issues/1422) Remove empty owner bitmaps during incremental edge removal — no resources
- [git-stunts/git-warp#1423](https://github.com/git-stunts/git-warp/issues/1423) Assert indexed query failures are reached before linear fallback — no resources
- [git-stunts/git-warp#1424](https://github.com/git-stunts/git-warp/issues/1424) Forward neighbor filters through the async traversal test provider — no resources
- [git-stunts/git-warp#1425](https://github.com/git-stunts/git-warp/issues/1425) Assert git-warp’s typed missing-observation refusal in removal tests — no resources
- [git-stunts/git-warp#1427](https://github.com/git-stunts/git-warp/issues/1427) Include topology discovery in git-warp reduction metrics — no resources
- [git-stunts/git-warp#1428](https://github.com/git-stunts/git-warp/issues/1428) Honor the internal git-warp transitive closure node limit in both phases — no resources
- [git-stunts/git-warp#1429](https://github.com/git-stunts/git-warp/issues/1429) Apply git-warp sync deadlines to direct peer requests — no resources
- [git-stunts/git-warp#1430](https://github.com/git-stunts/git-warp/issues/1430) Reconcile git-warp’s 10.4.0 changelog date with release evidence — no resources
- [git-stunts/git-warp#1431](https://github.com/git-stunts/git-warp/issues/1431) Report elapsed time when a git-warp Doctor check throws — no resources
- [git-stunts/git-warp#1432](https://github.com/git-stunts/git-warp/issues/1432) Verify metadata ownership after repeated legacy attachment writes in one patch — no resources
- [git-stunts/git-warp#1433](https://github.com/git-stunts/git-warp/issues/1433) Check git-warp’s migration boundary across retired patch ancestry — no resources
- [git-stunts/git-warp#1434](https://github.com/git-stunts/git-warp/issues/1434) Normalize missing writer refs consistently in git-warp parent selection — no resources
- [git-stunts/git-warp#1444](https://github.com/git-stunts/git-warp/issues/1444) Does an observer read write the substrate marker on an empty graph? — no resources
- [git-stunts/git-warp#1445](https://github.com/git-stunts/git-warp/issues/1445) Can Warp.close() finish while read authorization is pending? — no resources
- [git-stunts/git-warp#146](https://github.com/git-stunts/git-warp/issues/146) Decide whether policy is an architecture layer — no resources
- [git-stunts/git-warp#1467](https://github.com/git-stunts/git-warp/issues/1467) Harden OpticObservation dual-failure cleanup and pinReadRoot timeout reconciliation — no resources
- [git-stunts/git-warp#1468](https://github.com/git-stunts/git-warp/issues/1468) Restore restricted structural folds after noninterference verification — no resources
- [git-stunts/git-warp#1469](https://github.com/git-stunts/git-warp/issues/1469) Reclaim or recover indeterminate retained-read custody reservations — no resources
- [git-stunts/git-warp#149](https://github.com/git-stunts/git-warp/issues/149) Checkpoint schema support contract has drifted — no resources
- [git-stunts/git-warp#161](https://github.com/git-stunts/git-warp/issues/161) PROTO_roaring-loader-fallback-opacity — no resources
- [git-stunts/git-warp#164](https://github.com/git-stunts/git-warp/issues/164) PROTO_wormhole-service-defensive-tail-branches — no resources
- [git-stunts/git-warp#171](https://github.com/git-stunts/git-warp/issues/171) Adapter and native bindings living in src/domain/utils/ — no resources
- [git-stunts/git-warp#175](https://github.com/git-stunts/git-warp/issues/175) Repo maintenance scripts still shell out to raw git instead of plumbing — no resources
- [git-stunts/git-warp#179](https://github.com/git-stunts/git-warp/issues/179) HTTP sync server has no graceful shutdown — no resources
- [git-stunts/git-warp#180](https://github.com/git-stunts/git-warp/issues/180) SyncAuthService uses crypto.randomUUID for HMAC nonce — no resources
- [git-stunts/git-warp#188](https://github.com/git-stunts/git-warp/issues/188) CoordinateFactExport has 11 typedef-only domain concepts — no resources
- [git-stunts/git-warp#190](https://github.com/git-stunts/git-warp/issues/190) Frontier is a typedef alias for Map with 9 free functions — no resources
- [git-stunts/git-warp#200](https://github.com/git-stunts/git-warp/issues/200) strandPublicShape.js is a complex identity transform — no resources
- [git-stunts/git-warp#201](https://github.com/git-stunts/git-warp/issues/201) Strand model still lives as a typedef corridor across collaborator files — no resources
- [git-stunts/git-warp#207](https://github.com/git-stunts/git-warp/issues/207) WormholeEdge is a typedef with external serialize behavior — no resources
- [git-stunts/git-warp#209](https://github.com/git-stunts/git-warp/issues/209) Always-true null/undefined checks on non-nullable values — no resources
- [git-stunts/git-warp#211](https://github.com/git-stunts/git-warp/issues/211) CheckpointController mixes checkpoint, GC, and migration — no resources
- [git-stunts/git-warp#212](https://github.com/git-stunts/git-warp/issues/212) ComparisonController contains 4 shadow selector classes — no resources
- [git-stunts/git-warp#215](https://github.com/git-stunts/git-warp/issues/215) CC_dead-exports-182 — no resources
- [git-stunts/git-warp#223](https://github.com/git-stunts/git-warp/issues/223) CC_joinreducer-coupling-hotspot — no resources
- [git-stunts/git-warp#225](https://github.com/git-stunts/git-warp/issues/225) LogicalTraversal is a deprecated facade with a broad materialization seam — no resources
- [git-stunts/git-warp#231](https://github.com/git-stunts/git-warp/issues/231) QueryController.hasNode assigned via external prototype mutation — no resources
- [git-stunts/git-warp#233](https://github.com/git-stunts/git-warp/issues/233) 49 silent catch blocks across the codebase — no resources
- [git-stunts/git-warp#236](https://github.com/git-stunts/git-warp/issues/236) TrustRecordService has multiple code smells — no resources
- [git-stunts/git-warp#237](https://github.com/git-stunts/git-warp/issues/237) PROTO_trust-record-service-unreachable-exhausted-tails — no resources
- [git-stunts/git-warp#238](https://github.com/git-stunts/git-warp/issues/238) git-stunts ecosystem packages are underused — no resources
- [git-stunts/git-warp#241](https://github.com/git-stunts/git-warp/issues/241) CborCodec.js exports bare functions, class, and singleton — no resources
- [git-stunts/git-warp#242](https://github.com/git-stunts/git-warp/issues/242) CLI persistence shape leaks plumbing into application wiring — no resources
- [git-stunts/git-warp#243](https://github.com/git-stunts/git-warp/issues/243) CommitPort has 10 methods mixing 4 concerns — no resources
- [git-stunts/git-warp#247](https://github.com/git-stunts/git-warp/issues/247) GraphPersistencePort drops ConfigPort capability and forces side channels — no resources
- [git-stunts/git-warp#262](https://github.com/git-stunts/git-warp/issues/262) DagPathFinding.js (705 LOC) has zero tests and 5 functions &gt;50 LOC — no resources
- [git-stunts/git-warp#274](https://github.com/git-stunts/git-warp/issues/274) No observability for CRDT conflict resolution rates — no resources
- [git-stunts/git-warp#276](https://github.com/git-stunts/git-warp/issues/276) QueryBuilder tests exist but still carry legacy scaffolding sludge — no resources
- [git-stunts/git-warp#365](https://github.com/git-stunts/git-warp/issues/365) Test helper overlap — consolidate fixture DSLs — no resources
- [git-stunts/git-warp#366](https://github.com/git-stunts/git-warp/issues/366) 20+ test files create incomplete persistence mocks — no resources
- [git-stunts/git-warp#388](https://github.com/git-stunts/git-warp/issues/388) topologicalSort always materializes full adjacency — no resources
- [git-stunts/git-warp#390](https://github.com/git-stunts/git-warp/issues/390) Source-change guard for doc-only cycles — no resources
- [git-stunts/git-warp#393](https://github.com/git-stunts/git-warp/issues/393) Precommit Sludge Guillotine — no resources
- [git-stunts/git-warp#394](https://github.com/git-stunts/git-warp/issues/394) Query Cursor Fuzzer — no resources
- [git-stunts/git-warp#399](https://github.com/git-stunts/git-warp/issues/399) Canonical byte nouns for hash and signature boundaries — no resources
- [git-stunts/git-warp#401](https://github.com/git-stunts/git-warp/issues/401) Expand ADVANCED_GUIDE.md with trust and performance — no resources
- [git-stunts/git-warp#404](https://github.com/git-stunts/git-warp/issues/404) Agent ratchet telemetry — per-commit snapshot of tsc/lint/tests — no resources
- [git-stunts/git-warp#406](https://github.com/git-stunts/git-warp/issues/406) User-Supplied Resilience Policies via Alfred — no resources
- [git-stunts/git-warp#416](https://github.com/git-stunts/git-warp/issues/416) Dead code cemetery — automated detection — no resources
- [git-stunts/git-warp#417](https://github.com/git-stunts/git-warp/issues/417) DX_dead-export-ratchet — no resources
- [git-stunts/git-warp#418](https://github.com/git-stunts/git-warp/issues/418) Full discriminated unions for RawOpV2 / CanonicalOpV2 with typed fields — no resources
- [git-stunts/git-warp#419](https://github.com/git-stunts/git-warp/issues/419) Documentation freshness ratchet — no resources
- [git-stunts/git-warp#422](https://github.com/git-stunts/git-warp/issues/422) Golden Blob Museum — no resources
- [git-stunts/git-warp#424](https://github.com/git-stunts/git-warp/issues/424) Hex Tripwire Test — no resources
- [git-stunts/git-warp#425](https://github.com/git-stunts/git-warp/issues/425) CI gate that audits all invariants on every PR — no resources
- [git-stunts/git-warp#428](https://github.com/git-stunts/git-warp/issues/428) Mutation testing to find tests that bless bugs — no resources
- [git-stunts/git-warp#430](https://github.com/git-stunts/git-warp/issues/430) Op hydration at the CBOR decode boundary — no resources
- [git-stunts/git-warp#439](https://github.com/git-stunts/git-warp/issues/439) ESLint rule for vacuous test assertions — no resources
- [git-stunts/git-warp#440](https://github.com/git-stunts/git-warp/issues/440) Test oracle invariants — assert what MUST be true, not what IS true — no resources
- [git-stunts/git-warp#444](https://github.com/git-stunts/git-warp/issues/444) Doc-as-test pipeline: run code snippets from docs as tests — no resources
- [git-stunts/git-warp#450](https://github.com/git-stunts/git-warp/issues/450) Use @​git-stunts/vault for trust signing keys — no resources
- [git-stunts/git-warp#451](https://github.com/git-stunts/git-warp/issues/451) CI alert when change-coupling score increases — no resources
- [git-stunts/git-warp#452](https://github.com/git-stunts/git-warp/issues/452) Switch encrypted stores to fixed chunking — no resources
- [git-stunts/git-warp#453](https://github.com/git-stunts/git-warp/issues/453) Lazy adapter construction for cold-start optimization — no resources
- [git-stunts/git-warp#455](https://github.com/git-stunts/git-warp/issues/455) Native vs WASM Roaring Benchmark Pack — no resources
- [git-stunts/git-warp#460](https://github.com/git-stunts/git-warp/issues/460) Aperture-relative merge — no resources
- [git-stunts/git-warp#463](https://github.com/git-stunts/git-warp/issues/463) Capability-based security via TypeScript narrowing — no resources
- [git-stunts/git-warp#465](https://github.com/git-stunts/git-warp/issues/465) PROTO_change-coupling-breaker — no resources
- [git-stunts/git-warp#466](https://github.com/git-stunts/git-warp/issues/466) Common-basis braid explainer — no resources
- [git-stunts/git-warp#467](https://github.com/git-stunts/git-warp/issues/467) Conflict distance — no resources
- [git-stunts/git-warp#468](https://github.com/git-stunts/git-warp/issues/468) Align BTR shells with Continuum receipt families — no resources
- [git-stunts/git-warp#472](https://github.com/git-stunts/git-warp/issues/472) Incremental History Backfill for Git Mirror Use Cases — no resources
- [git-stunts/git-warp#475](https://github.com/git-stunts/git-warp/issues/475) Plan → Validate → Execute → Observe pipeline — no resources
- [git-stunts/git-warp#477](https://github.com/git-stunts/git-warp/issues/477) WARP provenance layer for safe-context — no resources
- [git-stunts/git-warp#478](https://github.com/git-stunts/git-warp/issues/478) Safe path-map materialization pattern — no resources
- [git-stunts/git-warp#483](https://github.com/git-stunts/git-warp/issues/483) WarpRuntime.open() as a Builder pattern — no resources
- [git-stunts/git-warp#485](https://github.com/git-stunts/git-warp/issues/485) Writer-isolated bisect mode — no resources
- [git-stunts/git-warp#486](https://github.com/git-stunts/git-warp/issues/486) Merge geometry open questions — no resources
- [git-stunts/git-warp#487](https://github.com/git-stunts/git-warp/issues/487) Content-addressed witnesses in git-cas — no resources
- [git-stunts/git-warp#488](https://github.com/git-stunts/git-warp/issues/488) Per-writer key envelope encryption (KEK wrapping) — no resources
- [git-stunts/git-warp#528](https://github.com/git-stunts/git-warp/issues/528) Remove per-artifact ports + defaultCodec — no resources
- [git-stunts/git-warp#578](https://github.com/git-stunts/git-warp/issues/578) COOL: generate first-use docs guards from the public API cost inventory — no resources
- [git-stunts/git-warp#601](https://github.com/git-stunts/git-warp/issues/601) COOL IDEA: repository inventory witness command — no resources
- [git-stunts/git-warp#602](https://github.com/git-stunts/git-warp/issues/602) COOL IDEA: batch PR witness dashboard — no resources
- [git-stunts/git-warp#603](https://github.com/git-stunts/git-warp/issues/603) COOL IDEA: issue completion scanner — no resources
- [git-stunts/git-warp#619](https://github.com/git-stunts/git-warp/issues/619) Generate an issue triage report for bad-code batch planning — no resources
- [git-stunts/git-warp#625](https://github.com/git-stunts/git-warp/issues/625) Decide native vs translated continuum.debug.hello.v1 posture — no resources
- [git-stunts/git-warp#668](https://github.com/git-stunts/git-warp/issues/668) Refactor strand tests off the private-member mega-harness — no resources
- [git-stunts/git-warp#671](https://github.com/git-stunts/git-warp/issues/671) Remove stale source comments that cite retired design/spec docs — no resources
- [git-stunts/git-warp#690](https://github.com/git-stunts/git-warp/issues/690) COOL IDEA: generate post-release retrospective scaffolds — no resources
- [git-stunts/git-warp#691](https://github.com/git-stunts/git-warp/issues/691) COOL IDEA: validate the release state machine — no resources
- [git-stunts/git-warp#704](https://github.com/git-stunts/git-warp/issues/704) Follow-on generated codec pilot: checkpoint fact/shard transport — no resources
- [git-stunts/git-warp#707](https://github.com/git-stunts/git-warp/issues/707) cool-ideas: Stigmergic hint pre-warm cache for unmaterialized intents — no resources
- [git-stunts/git-warp#812](https://github.com/git-stunts/git-warp/issues/812) Reuse an explicitly verified migration rehearsal — no resources
- [git-stunts/git-warp#828](https://github.com/git-stunts/git-warp/issues/828) COOL IDEA™: publish a reusable Wesley target for generated domain SDKs — no resources
- [git-stunts/git-warp#841](https://github.com/git-stunts/git-warp/issues/841) COOL IDEA™: extend machine-local path hygiene to GitHub metadata — no resources
- [git-stunts/git-warp#856](https://github.com/git-stunts/git-warp/issues/856) BAD CODE™: make the formatter contract match checked-in TypeScript — no resources
- [git-stunts/git-warp#861](https://github.com/git-stunts/git-warp/issues/861) BAD CODE™: retire the shell-based JSR npm publication shim — no resources
- [git-stunts/git-warp#896](https://github.com/git-stunts/git-warp/issues/896) JoinReducerSession exceeds the 500-line source cap under a size relaxation — no resources
- [git-stunts/git-warp#974](https://github.com/git-stunts/git-warp/issues/974) Reduce small-write process and storage overhead with measured evidence — no resources
- [git-stunts/git-warp#999](https://github.com/git-stunts/git-warp/issues/999) Define safe Git transfer for strand, intent, audit, and trust refs — no resources

## Task Checklist by Wave

### Wave 0

- [ ] [git-stunts/git-warp#1478](https://github.com/git-stunts/git-warp/issues/1478) fix(admission): enforce stateless add-dot writer ownership and derived-basis admission epoch gate (wip)
- [ ] [git-stunts/plumbing#70](https://github.com/git-stunts/plumbing/issues/70) plumbing errors carry a stable code that is recognised across package copies (wip)
- [ ] [git-stunts/plumbing#46](https://github.com/git-stunts/plumbing/issues/46) GitTree.toMktreeFormat() labels a mode-160000 gitlink entry commit, not blob (in-review)
- [ ] [git-stunts/plumbing#48](https://github.com/git-stunts/plumbing/issues/48) prependListener('data') and prependOnceListener('data') resume a view paused for nobody (wip)
- [ ] [git-stunts/plumbing#88](https://github.com/git-stunts/plumbing/issues/88) The object-format refusal names the answer git gave instead of printing "object format is ;" (in-review)
- [ ] [git-stunts/plumbing#89](https://github.com/git-stunts/plumbing/issues/89) docs/CUSTOM_RUNNERS.md explains the object-format read a custom runner receives (in-review)
- [ ] [git-stunts/git-warp#1245](https://github.com/git-stunts/git-warp/issues/1245) chore(labels): retire the domain:* labels and keep a record of them (in-progress)
- [ ] [git-stunts/git-warp#484](https://github.com/git-stunts/git-warp/issues/484) First-class Witness type (open)
- [ ] [git-stunts/git-warp#1334](https://github.com/git-stunts/git-warp/issues/1334) Record the previous version of each written property value (open)
- [ ] [git-stunts/git-warp#1165](https://github.com/git-stunts/git-warp/issues/1165) feat(sync): key the peer admission limit by IPv6 /64 prefix (parked)
- [ ] [git-stunts/git-warp#1320](https://github.com/git-stunts/git-warp/issues/1320) perf(runtime): measure 100,000 Warp writes for ref growth, bytes and latency (open)
- [ ] [git-stunts/git-warp#821](https://github.com/git-stunts/git-warp/issues/821) Retain and diagnose recursive graph references across CAS boundaries (open)
- [ ] [git-stunts/plumbing#93](https://github.com/git-stunts/plumbing/issues/93) A command's stdout stream fails with a typed timeout error at its deadline instead of ending cleanly (open)
- [ ] [git-stunts/git-warp#437](https://github.com/git-stunts/git-warp/issues/437) SSTS Conformance Suite (open)
- [ ] [git-stunts/git-warp#1437](https://github.com/git-stunts/git-warp/issues/1437) Restore restricted traversal after noninterference verification (open)
- [ ] [git-stunts/git-warp#441](https://github.com/git-stunts/git-warp/issues/441) \`touched-files-status\` — one command to show every file changed on a branch (open)
- [ ] [git-stunts/git-warp#517](https://github.com/git-stunts/git-warp/issues/517) Extract warp-orset as a real published workspace package (open)
- [ ] [git-stunts/plumbing#95](https://github.com/git-stunts/plumbing/issues/95) A tree entry's mode and object id are validated at the moment the tree is written (open)
- [ ] [git-stunts/plumbing#96](https://github.com/git-stunts/plumbing/issues/96) createCommitFromFiles() with no files is refused up front with ValidationError (open)
- [ ] [git-stunts/plumbing#97](https://github.com/git-stunts/plumbing/issues/97) GitStream.getReader() reports a destroyed Node stream as an error, not a normal end (open)
- [ ] [git-stunts/plumbing#98](https://github.com/git-stunts/plumbing/issues/98) execute() treats a runner result with timedOut as a timeout even when the exit code is 0 (open)
- [ ] [git-stunts/git-warp#464](https://github.com/git-stunts/git-warp/issues/464) Capability ports as a first-class protocol (open)
- [ ] [git-stunts/git-cas#144](https://github.com/git-stunts/git-cas/issues/144) Slice 10: release train v8.0.0 Cleave (blocked)
- [ ] [git-stunts/git-cas#179](https://github.com/git-stunts/git-cas/issues/179) v8.0.0: Verify extra refs in the same ref transaction as a publication (blocked)
- [ ] [git-stunts/git-warp#1041](https://github.com/git-stunts/git-warp/issues/1041) Bound pack count for WARP repositories (save cost grows with packs left by bulk loads) (open)
- [ ] [git-stunts/git-warp#1271](https://github.com/git-stunts/git-warp/issues/1271) fix(hooks): pre-commit lint and ts-policy-check select no TypeScript files (open)
- [ ] [git-stunts/git-warp#1389](https://github.com/git-stunts/git-warp/issues/1389) Recover ownership of git-warp #65 Inspector review findings (open)
- [ ] [git-stunts/git-warp#265](https://github.com/git-stunts/git-warp/issues/265) Error code naming inconsistency across throw sites (open)
- [ ] [git-stunts/git-warp#391](https://github.com/git-stunts/git-warp/issues/391) NO GODS CI Report (open)
- [ ] [git-stunts/git-warp#392](https://github.com/git-stunts/git-warp/issues/392) Observer Query Coordinate Language (open)
- [ ] [git-stunts/git-warp#414](https://github.com/git-stunts/git-warp/issues/414) Controller test harness — mock host with typed capability surface (open)
- [ ] [git-stunts/git-warp#684](https://github.com/git-stunts/git-warp/issues/684) COOL IDEA: deterministic multi-writer scenario corpus (open)
- [ ] [git-stunts/git-warp#1037](https://github.com/git-stunts/git-warp/issues/1037) Lane.write(edge.remove) always obstructs with git-warp.write.missing-bounded-basis (open)
- [ ] [git-stunts/git-warp#1076](https://github.com/git-stunts/git-warp/issues/1076) refactor(api): typed write causes and receipts callers can't create (blocked)
- [ ] [git-stunts/git-warp#1096](https://github.com/git-stunts/git-warp/issues/1096) WriteRace cannot distinguish a node named \`a&gt;b:l\` from edge \`a→b:l\` (open)
- [ ] [git-stunts/git-warp#1098](https://github.com/git-stunts/git-warp/issues/1098) Stable unit runner: close targeted directory, non-unit, and coverage-include drift gaps (open)
- [ ] [git-stunts/git-warp#1101](https://github.com/git-stunts/git-warp/issues/1101) perf(storage): write git-cas ledger objects as packs instead of loose objects (blocked)
- [ ] [git-stunts/git-warp#1102](https://github.com/git-stunts/git-warp/issues/1102) test(scripts): kill the whole build process group when the release-artifact build times out (open)
- [ ] [git-stunts/git-warp#1107](https://github.com/git-stunts/git-warp/issues/1107) feat(runtime): report retired write-attempt refs and store-unavailable causes through the injected logger (open)
- [ ] [git-stunts/git-warp#1111](https://github.com/git-stunts/git-warp/issues/1111) feat(api): let callers tell corruption from transient rejections of execute() (open)
- [ ] [git-stunts/git-warp#1112](https://github.com/git-stunts/git-warp/issues/1112) test(coverage): close pre-existing coverage gaps in files that #184 touched (blocked)
- [ ] [git-stunts/git-warp#1114](https://github.com/git-stunts/git-warp/issues/1114) Mint attempt ids, recovery nonces and the sweep start through RandomPort (open)
- [ ] [git-stunts/git-warp#1117](https://github.com/git-stunts/git-warp/issues/1117) ConflictTargetResolver keeps unreachable structural anchor branches (open)
- [ ] [git-stunts/git-warp#112](https://github.com/git-stunts/git-warp/issues/112) API Examples Review Checklist (open)
- [ ] [git-stunts/git-warp#1120](https://github.com/git-stunts/git-warp/issues/1120) fix(crdt): a remove that lists another node's dots is accepted, and the two reducers disagree (open)
- [ ] [git-stunts/git-warp#1123](https://github.com/git-stunts/git-warp/issues/1123) feat(materialize): replay patches and list receipts in a stable causal order (open)
- [ ] [git-stunts/git-warp#1134](https://github.com/git-stunts/git-warp/issues/1134) investigation(custody): should a paused prepare re-inspect and recover evidence already prepared? (open)
- [ ] [git-stunts/git-warp#1147](https://github.com/git-stunts/git-warp/issues/1147) test(codec): compare every baseline-accepted CBOR fixture object (open)
- [ ] [git-stunts/git-warp#1152](https://github.com/git-stunts/git-warp/issues/1152) feat(sync): measure nonce retention with the injected clock (open)
- [ ] [git-stunts/git-warp#1157](https://github.com/git-stunts/git-warp/issues/1157) decision(api): decide the v21 write route for binary and streamed attachments (open)
- [ ] [git-stunts/git-warp#1158](https://github.com/git-stunts/git-warp/issues/1158) fix(runtime): resolve or release write attempts that the publication probe cannot reach (open)
- [ ] [git-stunts/git-warp#116](https://github.com/git-stunts/git-warp/issues/116) Consumer Test Type-Only Import Coverage (open)
- [ ] [git-stunts/git-warp#1160](https://github.com/git-stunts/git-warp/issues/1160) docs(migrations): close the gaps in the v18-to-v19 guide drift checks and wording (open)
- [ ] [git-stunts/git-warp#1161](https://github.com/git-stunts/git-warp/issues/1161) fix(runtime): follow-ups from the Warp.open and clone-local write-attempt review (open)
- [ ] [git-stunts/git-warp#1164](https://github.com/git-stunts/git-warp/issues/1164) feat(sync): let a syncWith caller tell a rate limit from a protocol fault, and bound a global flood (open)
- [ ] [git-stunts/git-warp#1168](https://github.com/git-stunts/git-warp/issues/1168) test(bench): close the cone-showcase witness review follow-ups (open)
- [ ] [git-stunts/git-warp#117](https://github.com/git-stunts/git-warp/issues/117) Contributor Review-Loop Hygiene Guide (open)
- [ ] [git-stunts/git-warp#1171](https://github.com/git-stunts/git-warp/issues/1171) test(tooling): record the startup witness runs and test a twelfth route move (open)
- [ ] [git-stunts/git-warp#119](https://github.com/git-stunts/git-warp/issues/119) Docs Consistency Preflight (open)
- [ ] [git-stunts/git-warp#1191](https://github.com/git-stunts/git-warp/issues/1191) test(benchmark): prove trace refusals during file sampling (open)
- [ ] [git-stunts/git-warp#1199](https://github.com/git-stunts/git-warp/issues/1199) A materialize batch can keep a removed node or edge alive in the incremental index (open)
- [ ] [git-stunts/git-warp#120](https://github.com/git-stunts/git-warp/issues/120) Docs-Version-Sync Pre-Commit Check (open)
- [ ] [git-stunts/git-warp#122](https://github.com/git-stunts/git-warp/issues/122) \`scripts/pr-ready\` Merge-Readiness CLI (open)
- [ ] [git-stunts/git-warp#1226](https://github.com/git-stunts/git-warp/issues/1226) NodeHttpAdapter 413 test accepts too few socket error codes (open)
- [ ] [git-stunts/git-warp#1227](https://github.com/git-stunts/git-warp/issues/1227) Test image builds fail when GitHub release downloads fail (open)
- [ ] [git-stunts/git-warp#1228](https://github.com/git-stunts/git-warp/issues/1228) WriterFrontierConvergence setup takes most of its 960 s limit (open)
- [ ] [git-stunts/git-warp#1229](https://github.com/git-stunts/git-warp/issues/1229) Passing unit runs print FAIL banners from quarantine-graduate-check (open)
- [ ] [git-stunts/git-warp#1231](https://github.com/git-stunts/git-warp/issues/1231) Use a GitHub merge queue for main (open)
- [ ] [git-stunts/git-warp#1232](https://github.com/git-stunts/git-warp/issues/1232) Compile CHANGELOG entries from per-PR fragments (open)
- [ ] [git-stunts/git-warp#1233](https://github.com/git-stunts/git-warp/issues/1233) Find flaky tests with a retry ledger (open)
- [ ] [git-stunts/git-warp#1236](https://github.com/git-stunts/git-warp/issues/1236) Enforce the Optic read work budget, including the cone advance a read starts (open)
- [ ] [git-stunts/git-warp#1241](https://github.com/git-stunts/git-warp/issues/1241) Writer pool import must change only writer fields (open)
- [ ] [git-stunts/git-warp#1244](https://github.com/git-stunts/git-warp/issues/1244) ci: tell open pull requests when a push to main makes them conflict (open)
- [ ] [git-stunts/git-warp#1252](https://github.com/git-stunts/git-warp/issues/1252) fix(storage): two concurrent first writes of the same frontier anchors can fail under a lowered unpack limit (open)
- [ ] [git-stunts/git-warp#1259](https://github.com/git-stunts/git-warp/issues/1259) fix(release): maintenance releases take GitHub's Latest release badge (open)
- [ ] [git-stunts/git-warp#1270](https://github.com/git-stunts/git-warp/issues/1270) fix(arch): SyncController imports infrastructure adapters from domain code (open)
- [ ] [git-stunts/git-warp#1276](https://github.com/git-stunts/git-warp/issues/1276) ci(coverage): publish the coverage-threshold clover report as an artifact (open)
- [ ] [git-stunts/git-warp#1281](https://github.com/git-stunts/git-warp/issues/1281) Spike: shared writer-ordinal namespace for the selection plane (open)
- [ ] [git-stunts/git-warp#1284](https://github.com/git-stunts/git-warp/issues/1284) feat(checkpoint): checkpoint fact stream emits graph-reference facts (#819 decision 4) (open)
- [ ] [git-stunts/git-warp#1288](https://github.com/git-stunts/git-warp/issues/1288) Spike: record edge re-add dots without rewriting selection indexes (open)
- [ ] [git-stunts/git-warp#129](https://github.com/git-stunts/git-warp/issues/129) Docs: SECURITY_SYNC.md (open)
- [ ] [git-stunts/git-warp#1290](https://github.com/git-stunts/git-warp/issues/1290) Decision: should RegisterPlurality overflow count writes a clear made stale? (open)
- [ ] [git-stunts/git-warp#1291](https://github.com/git-stunts/git-warp/issues/1291) chore(deps): bundled DOMPurify in mermaid browser bundles is below 3.4.18 (open)
- [ ] [git-stunts/git-warp#1299](https://github.com/git-stunts/git-warp/issues/1299) test(scripts): storage-ownership whole-tree check times out under host load (open)
- [ ] [git-stunts/git-warp#130](https://github.com/git-stunts/git-warp/issues/130) Test-File Wildcard Ratchet (open)
- [ ] [git-stunts/git-warp#1302](https://github.com/git-stunts/git-warp/issues/1302) test(scripts): cover RunCoverageTests failure paths in process (open)
- [ ] [git-stunts/git-warp#1303](https://github.com/git-stunts/git-warp/issues/1303) Decision: which writers may a property reading's LifecyclePlurality name? (open)
- [ ] [git-stunts/git-warp#1304](https://github.com/git-stunts/git-warp/issues/1304) Coverage evidence commands: verified diff base and report root, documented preconditions (open)
- [ ] [git-stunts/git-warp#1305](https://github.com/git-stunts/git-warp/issues/1305) lint:mermaid renders untracked worktree copies and times out in a main checkout (open)
- [ ] [git-stunts/git-warp#1306](https://github.com/git-stunts/git-warp/issues/1306) Spike: establish a write settlement conflict from custody evidence (open)
- [ ] [git-stunts/git-warp#1311](https://github.com/git-stunts/git-warp/issues/1311) Spike: reuse dist/ across local Docker runs (open)
- [ ] [git-stunts/git-warp#1313](https://github.com/git-stunts/git-warp/issues/1313) Run owned-reference admission in one admission step (open)
- [ ] [git-stunts/git-warp#1314](https://github.com/git-stunts/git-warp/issues/1314) Admit other writers' patches in a sync response that holds an owned patch (open)
- [ ] [git-stunts/git-warp#1315](https://github.com/git-stunts/git-warp/issues/1315) Optional local quarantine for sync patches that admission refused (open)
- [ ] [git-stunts/git-warp#1316](https://github.com/git-stunts/git-warp/issues/1316) Repair the LOW review findings of PR #1272 (open)
- [ ] [git-stunts/git-warp#1317](https://github.com/git-stunts/git-warp/issues/1317) Cone fold accepts a block change when the block record and directory are both lost (open)
- [ ] [git-stunts/git-warp#1318](https://github.com/git-stunts/git-warp/issues/1318) Dependency image lock: prove ownership with a per-job flag, not a PID (open)
- [ ] [git-stunts/git-warp#1319](https://github.com/git-stunts/git-warp/issues/1319) investigation(runtime): power-loss durability of Warp writes (open)
- [ ] [git-stunts/git-warp#1321](https://github.com/git-stunts/git-warp/issues/1321) investigation(runtime): why a Warp write takes about 819 ms (open)
- [ ] [git-stunts/git-warp#1322](https://github.com/git-stunts/git-warp/issues/1322) bug(api): a single intent skips the 16 MiB descriptor ceiling (open)
- [ ] [git-stunts/git-warp#1323](https://github.com/git-stunts/git-warp/issues/1323) Docker deps lock from #1309 can delete a live job's lock (stale-lock takeover race) (open)
- [ ] [git-stunts/git-warp#1324](https://github.com/git-stunts/git-warp/issues/1324) Checkpoint-tail admission binding: refuse unbound sources and rebinds; one policy holder (open)
- [ ] [git-stunts/git-warp#1325](https://github.com/git-stunts/git-warp/issues/1325) test(write): deterministic witness of the outcome-ledger compare-and-swap (open)
- [ ] [git-stunts/git-warp#1326](https://github.com/git-stunts/git-warp/issues/1326) Repair the PR #1280 review follow-ups for Optic edge reads (open)
- [ ] [git-stunts/git-warp#1331](https://github.com/git-stunts/git-warp/issues/1331) test: restore a per-writer Git process guard for one write, lost in #1330 (open)
- [ ] [git-stunts/git-warp#1341](https://github.com/git-stunts/git-warp/issues/1341) Apply the 2026-12-04 CI-speed rulings: smallest falsifying scale (open)
- [ ] [git-stunts/git-warp#1342](https://github.com/git-stunts/git-warp/issues/1342) Paged Optic reads retain their first page's basis until the session ends (open)
- [ ] [git-stunts/git-warp#1343](https://github.com/git-stunts/git-warp/issues/1343) Measure the edgesAround pager's per-edge rebuild of centre node properties (open)
- [ ] [git-stunts/git-warp#1346](https://github.com/git-stunts/git-warp/issues/1346) test: cover the older uncovered lines in the cone test-support files (open)
- [ ] [git-stunts/git-warp#1348](https://github.com/git-stunts/git-warp/issues/1348) Cover older failure-only branches in test helpers touched by #1345 (open)
- [ ] [git-stunts/git-warp#1351](https://github.com/git-stunts/git-warp/issues/1351) Public-surface walk treats no-default-lib dependencies as the standard library (open)
- [ ] [git-stunts/git-warp#1352](https://github.com/git-stunts/git-warp/issues/1352) Retained-basis readers skip the owned-references mark check (open)
- [ ] [git-stunts/git-warp#1356](https://github.com/git-stunts/git-warp/issues/1356) RetentionCost read witness uses random attempt ids; make it deterministic like the write witness (open)
- [ ] [git-stunts/git-warp#1357](https://github.com/git-stunts/git-warp/issues/1357) Spike: traversal under a label-restricted grant must not reveal hidden adjacency (open)
- [ ] [git-stunts/git-warp#1361](https://github.com/git-stunts/git-warp/issues/1361) Decide how git-warp publishes workspace packages to JSR (open)
- [ ] [git-stunts/git-warp#1369](https://github.com/git-stunts/git-warp/issues/1369) Require the Frontier codec in the public serialization signature (open)
- [ ] [git-stunts/git-warp#137](https://github.com/git-stunts/git-warp/issues/137) Recursive tree path edge-case benchmark (open)
- [ ] [git-stunts/git-warp#1370](https://github.com/git-stunts/git-warp/issues/1370) Catch default-port imports outside git-warp’s domain directories (open)
- [ ] [git-stunts/git-warp#1371](https://github.com/git-stunts/git-warp/issues/1371) Describe git-warp streamed sync response limits at the read boundary (open)
- [ ] [git-stunts/git-warp#1372](https://github.com/git-stunts/git-warp/issues/1372) Expose expected Continuum artifact admission refusals as typed outcomes (open)
- [ ] [git-stunts/git-warp#1373](https://github.com/git-stunts/git-warp/issues/1373) Return the domain diagnostic for a missing checkpoint-tail source (open)
- [ ] [git-stunts/git-warp#1374](https://github.com/git-stunts/git-warp/issues/1374) Validate resolved git-warp host ports before use (open)
- [ ] [git-stunts/git-warp#1375](https://github.com/git-stunts/git-warp/issues/1375) Declare state serialization ports as required in git-warp types (open)
- [ ] [git-stunts/git-warp#1376](https://github.com/git-stunts/git-warp/issues/1376) Make git-warp queued-intent lookup use explicit owner identity (open)
- [ ] [git-stunts/git-warp#1377](https://github.com/git-stunts/git-warp/issues/1377) Match git-warp fake codec value admission to the production contract (open)
- [ ] [git-stunts/git-warp#1378](https://github.com/git-stunts/git-warp/issues/1378) Make git-warp JSR validation and publication agree on manifest format (open)
- [ ] [git-stunts/git-warp#1379](https://github.com/git-stunts/git-warp/issues/1379) Validate git-warp coordinate frontier container shapes (open)
- [ ] [git-stunts/git-warp#1380](https://github.com/git-stunts/git-warp/issues/1380) Restrict git-warp worldline dispatch to registered selector kinds (open)
- [ ] [git-stunts/git-warp#1381](https://github.com/git-stunts/git-warp/issues/1381) Cover nested codec receivers in git-warp boundary checks (open)
- [ ] [git-stunts/git-warp#1382](https://github.com/git-stunts/git-warp/issues/1382) Validate git-warp logical shard payloads at construction (open)
- [ ] [git-stunts/git-warp#1383](https://github.com/git-stunts/git-warp/issues/1383) Make git-warp logical index stream shard production lazy (open)
- [ ] [git-stunts/git-warp#1384](https://github.com/git-stunts/git-warp/issues/1384) Align WarpStream constructor admission with its iterable contract (open)
- [ ] [git-stunts/git-warp#1385](https://github.com/git-stunts/git-warp/issues/1385) Close WarpStream mux inputs on early exit and failure (open)
- [ ] [git-stunts/git-warp#1386](https://github.com/git-stunts/git-warp/issues/1386) Release WarpStream tee branches when consumers stop (open)
- [ ] [git-stunts/git-warp#1387](https://github.com/git-stunts/git-warp/issues/1387) Deliver buffered WarpStream demux values before source errors (open)
- [ ] [git-stunts/git-warp#1388](https://github.com/git-stunts/git-warp/issues/1388) Keep git-warp provenance entry patch evidence stable (open)
- [ ] [git-stunts/git-warp#1390](https://github.com/git-stunts/git-warp/issues/1390) Validate in-memory tree entry OIDs before hashing (open)
- [ ] [git-stunts/git-warp#1391](https://github.com/git-stunts/git-warp/issues/1391) Validate the Ed25519 trust signature encoding before verification (open)
- [ ] [git-stunts/git-warp#1393](https://github.com/git-stunts/git-warp/issues/1393) Scope default git-warp ports to runtime composition (open)
- [ ] [git-stunts/git-warp#1394](https://github.com/git-stunts/git-warp/issues/1394) Remove the unused crypto option from WarpStateIndexBuilder (open)
- [ ] [git-stunts/git-warp#1395](https://github.com/git-stunts/git-warp/issues/1395) Preserve the default state codec in BTR test helpers (open)
- [ ] [git-stunts/git-warp#1396](https://github.com/git-stunts/git-warp/issues/1396) Exercise the typed WarpWorldline admitIntent API in its tests (open)
- [ ] [git-stunts/git-warp#1397](https://github.com/git-stunts/git-warp/issues/1397) Validate git-warp intent descriptors at the compatibility boundary (open)
- [ ] [git-stunts/git-warp#1398](https://github.com/git-stunts/git-warp/issues/1398) Make the compatibility admission verifier policy explicit (open)
- [ ] [git-stunts/git-warp#1399](https://github.com/git-stunts/git-warp/issues/1399) Keep missing bitmap reader codecs distinct from corrupt shards (open)
- [ ] [git-stunts/git-warp#1400](https://github.com/git-stunts/git-warp/issues/1400) Require codec options in checkpoint and provenance serialization APIs (open)
- [ ] [git-stunts/git-warp#1401](https://github.com/git-stunts/git-warp/issues/1401) Distinguish missing trust crypto from invalid trust records (open)
- [ ] [git-stunts/git-warp#1402](https://github.com/git-stunts/git-warp/issues/1402) Require the crypto port in trust record hashing signatures (open)
- [ ] [git-stunts/git-warp#1403](https://github.com/git-stunts/git-warp/issues/1403) Distinguish Strand descriptor graph mismatch from malformed encoding (open)
- [ ] [git-stunts/git-warp#1404](https://github.com/git-stunts/git-warp/issues/1404) Set one empty-pattern contract for git-warp observers and subscriptions (open)
- [ ] [git-stunts/git-warp#1405](https://github.com/git-stunts/git-warp/issues/1405) Assert nested state isolation when git-warp discards compaction (open)
- [ ] [git-stunts/git-warp#1406](https://github.com/git-stunts/git-warp/issues/1406) Wait for Bun shutdown before completing the HTTP adapter close callback (open)
- [ ] [git-stunts/git-warp#1407](https://github.com/git-stunts/git-warp/issues/1407) Refuse invalid git-warp type policy configuration and incomplete scans (open)
- [ ] [git-stunts/git-warp#1409](https://github.com/git-stunts/git-warp/issues/1409) Correct git-warp 11.3.1 type-cleanup and sync path release notes (open)
- [ ] [git-stunts/git-warp#1410](https://github.com/git-stunts/git-warp/issues/1410) Let git-warp subscribers unsubscribe from their first replay callback (open)
- [ ] [git-stunts/git-warp#1411](https://github.com/git-stunts/git-warp/issues/1411) Use one live frontier for git-warp transfer planning and its comparison digest (open)
- [ ] [git-stunts/git-warp#1412](https://github.com/git-stunts/git-warp/issues/1412) Remove the duplicate 15.0.0 heading from the git-warp changelog (open)
- [ ] [git-stunts/git-warp#1413](https://github.com/git-stunts/git-warp/issues/1413) Reconcile git-warp 10.2.0 changelog test totals (open)
- [ ] [git-stunts/git-warp#1414](https://github.com/git-stunts/git-warp/issues/1414) Reject invalid listRefs limits consistently across git-warp adapters (open)
- [ ] [git-stunts/git-warp#1415](https://github.com/git-stunts/git-warp/issues/1415) Emit only changed shards from incremental index updates (open)
- [ ] [git-stunts/git-warp#1416](https://github.com/git-stunts/git-warp/issues/1416) Reject unknown edge directions at the logical index boundary (open)
- [ ] [git-stunts/git-warp#1417](https://github.com/git-stunts/git-warp/issues/1417) Validate tombstone collections when constructing graph fixtures (open)
- [ ] [git-stunts/git-warp#1418](https://github.com/git-stunts/git-warp/issues/1418) Distinguish thrown values from returned values in provider equivalence tests (open)
- [ ] [git-stunts/git-warp#1419](https://github.com/git-stunts/git-warp/issues/1419) Detect extra live nodes in full logical index verification (open)
- [ ] [git-stunts/git-warp#1420](https://github.com/git-stunts/git-warp/issues/1420) Verify a start node exists before shortcutting self-reachability (open)
- [ ] [git-stunts/git-warp#1421](https://github.com/git-stunts/git-warp/issues/1421) Include discovery work in weighted longest-path statistics (open)
- [ ] [git-stunts/git-warp#1422](https://github.com/git-stunts/git-warp/issues/1422) Remove empty owner bitmaps during incremental edge removal (open)
- [ ] [git-stunts/git-warp#1423](https://github.com/git-stunts/git-warp/issues/1423) Assert indexed query failures are reached before linear fallback (open)
- [ ] [git-stunts/git-warp#1424](https://github.com/git-stunts/git-warp/issues/1424) Forward neighbor filters through the async traversal test provider (open)
- [ ] [git-stunts/git-warp#1425](https://github.com/git-stunts/git-warp/issues/1425) Assert git-warp’s typed missing-observation refusal in removal tests (open)
- [ ] [git-stunts/git-warp#1427](https://github.com/git-stunts/git-warp/issues/1427) Include topology discovery in git-warp reduction metrics (open)
- [ ] [git-stunts/git-warp#1428](https://github.com/git-stunts/git-warp/issues/1428) Honor the internal git-warp transitive closure node limit in both phases (open)
- [ ] [git-stunts/git-warp#1429](https://github.com/git-stunts/git-warp/issues/1429) Apply git-warp sync deadlines to direct peer requests (open)
- [ ] [git-stunts/git-warp#1430](https://github.com/git-stunts/git-warp/issues/1430) Reconcile git-warp’s 10.4.0 changelog date with release evidence (open)
- [ ] [git-stunts/git-warp#1431](https://github.com/git-stunts/git-warp/issues/1431) Report elapsed time when a git-warp Doctor check throws (open)
- [ ] [git-stunts/git-warp#1432](https://github.com/git-stunts/git-warp/issues/1432) Verify metadata ownership after repeated legacy attachment writes in one patch (open)
- [ ] [git-stunts/git-warp#1433](https://github.com/git-stunts/git-warp/issues/1433) Check git-warp’s migration boundary across retired patch ancestry (open)
- [ ] [git-stunts/git-warp#1434](https://github.com/git-stunts/git-warp/issues/1434) Normalize missing writer refs consistently in git-warp parent selection (open)
- [ ] [git-stunts/git-warp#1444](https://github.com/git-stunts/git-warp/issues/1444) Does an observer read write the substrate marker on an empty graph? (open)
- [ ] [git-stunts/git-warp#1445](https://github.com/git-stunts/git-warp/issues/1445) Can Warp.close() finish while read authorization is pending? (open)
- [ ] [git-stunts/git-warp#146](https://github.com/git-stunts/git-warp/issues/146) Decide whether policy is an architecture layer (open)
- [ ] [git-stunts/git-warp#1467](https://github.com/git-stunts/git-warp/issues/1467) Harden OpticObservation dual-failure cleanup and pinReadRoot timeout reconciliation (open)
- [ ] [git-stunts/git-warp#1468](https://github.com/git-stunts/git-warp/issues/1468) Restore restricted structural folds after noninterference verification (open)
- [ ] [git-stunts/git-warp#1469](https://github.com/git-stunts/git-warp/issues/1469) Reclaim or recover indeterminate retained-read custody reservations (open)
- [ ] [git-stunts/git-warp#149](https://github.com/git-stunts/git-warp/issues/149) Checkpoint schema support contract has drifted (open)
- [ ] [git-stunts/git-warp#161](https://github.com/git-stunts/git-warp/issues/161) PROTO_roaring-loader-fallback-opacity (open)
- [ ] [git-stunts/git-warp#164](https://github.com/git-stunts/git-warp/issues/164) PROTO_wormhole-service-defensive-tail-branches (open)
- [ ] [git-stunts/git-warp#171](https://github.com/git-stunts/git-warp/issues/171) Adapter and native bindings living in src/domain/utils/ (open)
- [ ] [git-stunts/git-warp#175](https://github.com/git-stunts/git-warp/issues/175) Repo maintenance scripts still shell out to raw git instead of plumbing (open)
- [ ] [git-stunts/git-warp#179](https://github.com/git-stunts/git-warp/issues/179) HTTP sync server has no graceful shutdown (open)
- [ ] [git-stunts/git-warp#180](https://github.com/git-stunts/git-warp/issues/180) SyncAuthService uses crypto.randomUUID for HMAC nonce (open)
- [ ] [git-stunts/git-warp#188](https://github.com/git-stunts/git-warp/issues/188) CoordinateFactExport has 11 typedef-only domain concepts (open)
- [ ] [git-stunts/git-warp#190](https://github.com/git-stunts/git-warp/issues/190) Frontier is a typedef alias for Map with 9 free functions (open)
- [ ] [git-stunts/git-warp#200](https://github.com/git-stunts/git-warp/issues/200) strandPublicShape.js is a complex identity transform (open)
- [ ] [git-stunts/git-warp#201](https://github.com/git-stunts/git-warp/issues/201) Strand model still lives as a typedef corridor across collaborator files (open)
- [ ] [git-stunts/git-warp#207](https://github.com/git-stunts/git-warp/issues/207) WormholeEdge is a typedef with external serialize behavior (open)
- [ ] [git-stunts/git-warp#209](https://github.com/git-stunts/git-warp/issues/209) Always-true null/undefined checks on non-nullable values (open)
- [ ] [git-stunts/git-warp#211](https://github.com/git-stunts/git-warp/issues/211) CheckpointController mixes checkpoint, GC, and migration (open)
- [ ] [git-stunts/git-warp#212](https://github.com/git-stunts/git-warp/issues/212) ComparisonController contains 4 shadow selector classes (open)
- [ ] [git-stunts/git-warp#215](https://github.com/git-stunts/git-warp/issues/215) CC_dead-exports-182 (open)
- [ ] [git-stunts/git-warp#223](https://github.com/git-stunts/git-warp/issues/223) CC_joinreducer-coupling-hotspot (open)
- [ ] [git-stunts/git-warp#225](https://github.com/git-stunts/git-warp/issues/225) LogicalTraversal is a deprecated facade with a broad materialization seam (open)
- [ ] [git-stunts/git-warp#231](https://github.com/git-stunts/git-warp/issues/231) QueryController.hasNode assigned via external prototype mutation (open)
- [ ] [git-stunts/git-warp#233](https://github.com/git-stunts/git-warp/issues/233) 49 silent catch blocks across the codebase (open)
- [ ] [git-stunts/git-warp#236](https://github.com/git-stunts/git-warp/issues/236) TrustRecordService has multiple code smells (open)
- [ ] [git-stunts/git-warp#237](https://github.com/git-stunts/git-warp/issues/237) PROTO_trust-record-service-unreachable-exhausted-tails (open)
- [ ] [git-stunts/git-warp#238](https://github.com/git-stunts/git-warp/issues/238) git-stunts ecosystem packages are underused (open)
- [ ] [git-stunts/git-warp#241](https://github.com/git-stunts/git-warp/issues/241) CborCodec.js exports bare functions, class, and singleton (open)
- [ ] [git-stunts/git-warp#242](https://github.com/git-stunts/git-warp/issues/242) CLI persistence shape leaks plumbing into application wiring (open)
- [ ] [git-stunts/git-warp#243](https://github.com/git-stunts/git-warp/issues/243) CommitPort has 10 methods mixing 4 concerns (open)
- [ ] [git-stunts/git-warp#247](https://github.com/git-stunts/git-warp/issues/247) GraphPersistencePort drops ConfigPort capability and forces side channels (open)
- [ ] [git-stunts/git-warp#262](https://github.com/git-stunts/git-warp/issues/262) DagPathFinding.js (705 LOC) has zero tests and 5 functions &gt;50 LOC (open)
- [ ] [git-stunts/git-warp#274](https://github.com/git-stunts/git-warp/issues/274) No observability for CRDT conflict resolution rates (open)
- [ ] [git-stunts/git-warp#276](https://github.com/git-stunts/git-warp/issues/276) QueryBuilder tests exist but still carry legacy scaffolding sludge (open)
- [ ] [git-stunts/git-warp#365](https://github.com/git-stunts/git-warp/issues/365) Test helper overlap — consolidate fixture DSLs (open)
- [ ] [git-stunts/git-warp#366](https://github.com/git-stunts/git-warp/issues/366) 20+ test files create incomplete persistence mocks (open)
- [ ] [git-stunts/git-warp#388](https://github.com/git-stunts/git-warp/issues/388) topologicalSort always materializes full adjacency (open)
- [ ] [git-stunts/git-warp#390](https://github.com/git-stunts/git-warp/issues/390) Source-change guard for doc-only cycles (open)
- [ ] [git-stunts/git-warp#393](https://github.com/git-stunts/git-warp/issues/393) Precommit Sludge Guillotine (open)
- [ ] [git-stunts/git-warp#394](https://github.com/git-stunts/git-warp/issues/394) Query Cursor Fuzzer (open)
- [ ] [git-stunts/git-warp#399](https://github.com/git-stunts/git-warp/issues/399) Canonical byte nouns for hash and signature boundaries (open)
- [ ] [git-stunts/git-warp#401](https://github.com/git-stunts/git-warp/issues/401) Expand ADVANCED_GUIDE.md with trust and performance (open)
- [ ] [git-stunts/git-warp#404](https://github.com/git-stunts/git-warp/issues/404) Agent ratchet telemetry — per-commit snapshot of tsc/lint/tests (open)
- [ ] [git-stunts/git-warp#406](https://github.com/git-stunts/git-warp/issues/406) User-Supplied Resilience Policies via Alfred (open)
- [ ] [git-stunts/git-warp#416](https://github.com/git-stunts/git-warp/issues/416) Dead code cemetery — automated detection (open)
- [ ] [git-stunts/git-warp#417](https://github.com/git-stunts/git-warp/issues/417) DX_dead-export-ratchet (open)
- [ ] [git-stunts/git-warp#418](https://github.com/git-stunts/git-warp/issues/418) Full discriminated unions for RawOpV2 / CanonicalOpV2 with typed fields (open)
- [ ] [git-stunts/git-warp#419](https://github.com/git-stunts/git-warp/issues/419) Documentation freshness ratchet (open)
- [ ] [git-stunts/git-warp#422](https://github.com/git-stunts/git-warp/issues/422) Golden Blob Museum (open)
- [ ] [git-stunts/git-warp#424](https://github.com/git-stunts/git-warp/issues/424) Hex Tripwire Test (open)
- [ ] [git-stunts/git-warp#425](https://github.com/git-stunts/git-warp/issues/425) CI gate that audits all invariants on every PR (open)
- [ ] [git-stunts/git-warp#428](https://github.com/git-stunts/git-warp/issues/428) Mutation testing to find tests that bless bugs (open)
- [ ] [git-stunts/git-warp#430](https://github.com/git-stunts/git-warp/issues/430) Op hydration at the CBOR decode boundary (open)
- [ ] [git-stunts/git-warp#439](https://github.com/git-stunts/git-warp/issues/439) ESLint rule for vacuous test assertions (open)
- [ ] [git-stunts/git-warp#440](https://github.com/git-stunts/git-warp/issues/440) Test oracle invariants — assert what MUST be true, not what IS true (open)
- [ ] [git-stunts/git-warp#444](https://github.com/git-stunts/git-warp/issues/444) Doc-as-test pipeline: run code snippets from docs as tests (open)
- [ ] [git-stunts/git-warp#450](https://github.com/git-stunts/git-warp/issues/450) Use @​git-stunts/vault for trust signing keys (open)
- [ ] [git-stunts/git-warp#451](https://github.com/git-stunts/git-warp/issues/451) CI alert when change-coupling score increases (open)
- [ ] [git-stunts/git-warp#452](https://github.com/git-stunts/git-warp/issues/452) Switch encrypted stores to fixed chunking (open)
- [ ] [git-stunts/git-warp#453](https://github.com/git-stunts/git-warp/issues/453) Lazy adapter construction for cold-start optimization (open)
- [ ] [git-stunts/git-warp#455](https://github.com/git-stunts/git-warp/issues/455) Native vs WASM Roaring Benchmark Pack (open)
- [ ] [git-stunts/git-warp#460](https://github.com/git-stunts/git-warp/issues/460) Aperture-relative merge (open)
- [ ] [git-stunts/git-warp#463](https://github.com/git-stunts/git-warp/issues/463) Capability-based security via TypeScript narrowing (open)
- [ ] [git-stunts/git-warp#465](https://github.com/git-stunts/git-warp/issues/465) PROTO_change-coupling-breaker (open)
- [ ] [git-stunts/git-warp#466](https://github.com/git-stunts/git-warp/issues/466) Common-basis braid explainer (open)
- [ ] [git-stunts/git-warp#467](https://github.com/git-stunts/git-warp/issues/467) Conflict distance (open)
- [ ] [git-stunts/git-warp#468](https://github.com/git-stunts/git-warp/issues/468) Align BTR shells with Continuum receipt families (open)
- [ ] [git-stunts/git-warp#472](https://github.com/git-stunts/git-warp/issues/472) Incremental History Backfill for Git Mirror Use Cases (open)
- [ ] [git-stunts/git-warp#475](https://github.com/git-stunts/git-warp/issues/475) Plan → Validate → Execute → Observe pipeline (open)
- [ ] [git-stunts/git-warp#477](https://github.com/git-stunts/git-warp/issues/477) WARP provenance layer for safe-context (open)
- [ ] [git-stunts/git-warp#478](https://github.com/git-stunts/git-warp/issues/478) Safe path-map materialization pattern (open)
- [ ] [git-stunts/git-warp#483](https://github.com/git-stunts/git-warp/issues/483) WarpRuntime.open() as a Builder pattern (open)
- [ ] [git-stunts/git-warp#485](https://github.com/git-stunts/git-warp/issues/485) Writer-isolated bisect mode (open)
- [ ] [git-stunts/git-warp#486](https://github.com/git-stunts/git-warp/issues/486) Merge geometry open questions (open)
- [ ] [git-stunts/git-warp#487](https://github.com/git-stunts/git-warp/issues/487) Content-addressed witnesses in git-cas (open)
- [ ] [git-stunts/git-warp#488](https://github.com/git-stunts/git-warp/issues/488) Per-writer key envelope encryption (KEK wrapping) (open)
- [ ] [git-stunts/git-warp#528](https://github.com/git-stunts/git-warp/issues/528) Remove per-artifact ports + defaultCodec (open)
- [ ] [git-stunts/git-warp#578](https://github.com/git-stunts/git-warp/issues/578) COOL: generate first-use docs guards from the public API cost inventory (open)
- [ ] [git-stunts/git-warp#601](https://github.com/git-stunts/git-warp/issues/601) COOL IDEA: repository inventory witness command (open)
- [ ] [git-stunts/git-warp#602](https://github.com/git-stunts/git-warp/issues/602) COOL IDEA: batch PR witness dashboard (open)
- [ ] [git-stunts/git-warp#603](https://github.com/git-stunts/git-warp/issues/603) COOL IDEA: issue completion scanner (open)
- [ ] [git-stunts/git-warp#619](https://github.com/git-stunts/git-warp/issues/619) Generate an issue triage report for bad-code batch planning (open)
- [ ] [git-stunts/git-warp#625](https://github.com/git-stunts/git-warp/issues/625) Decide native vs translated continuum.debug.hello.v1 posture (open)
- [ ] [git-stunts/git-warp#668](https://github.com/git-stunts/git-warp/issues/668) Refactor strand tests off the private-member mega-harness (open)
- [ ] [git-stunts/git-warp#671](https://github.com/git-stunts/git-warp/issues/671) Remove stale source comments that cite retired design/spec docs (open)
- [ ] [git-stunts/git-warp#690](https://github.com/git-stunts/git-warp/issues/690) COOL IDEA: generate post-release retrospective scaffolds (open)
- [ ] [git-stunts/git-warp#691](https://github.com/git-stunts/git-warp/issues/691) COOL IDEA: validate the release state machine (open)
- [ ] [git-stunts/git-warp#704](https://github.com/git-stunts/git-warp/issues/704) Follow-on generated codec pilot: checkpoint fact/shard transport (open)
- [ ] [git-stunts/git-warp#707](https://github.com/git-stunts/git-warp/issues/707) cool-ideas: Stigmergic hint pre-warm cache for unmaterialized intents (open)
- [ ] [git-stunts/git-warp#812](https://github.com/git-stunts/git-warp/issues/812) Reuse an explicitly verified migration rehearsal (open)
- [ ] [git-stunts/git-warp#828](https://github.com/git-stunts/git-warp/issues/828) COOL IDEA™: publish a reusable Wesley target for generated domain SDKs (open)
- [ ] [git-stunts/git-warp#841](https://github.com/git-stunts/git-warp/issues/841) COOL IDEA™: extend machine-local path hygiene to GitHub metadata (open)
- [ ] [git-stunts/git-warp#856](https://github.com/git-stunts/git-warp/issues/856) BAD CODE™: make the formatter contract match checked-in TypeScript (open)
- [ ] [git-stunts/git-warp#861](https://github.com/git-stunts/git-warp/issues/861) BAD CODE™: retire the shell-based JSR npm publication shim (open)
- [ ] [git-stunts/git-warp#896](https://github.com/git-stunts/git-warp/issues/896) JoinReducerSession exceeds the 500-line source cap under a size relaxation (open)
- [ ] [git-stunts/git-warp#974](https://github.com/git-stunts/git-warp/issues/974) Reduce small-write process and storage overhead with measured evidence (open)
- [ ] [git-stunts/git-warp#982](https://github.com/git-stunts/git-warp/issues/982) Remove duplicate schema-library majors from the install graph (blocked)
- [ ] [git-stunts/git-warp#983](https://github.com/git-stunts/git-warp/issues/983) Keep TUI dependencies outside the default library install (blocked)
- [ ] [git-stunts/git-warp#999](https://github.com/git-stunts/git-warp/issues/999) Define safe Git transfer for strand, intent, audit, and trust refs (open)

### Wave 1

- [ ] [git-stunts/git-warp#1479](https://github.com/git-stunts/git-warp/issues/1479) feat(cone): add immutable frontier-relative derivation records and frontier-dominance CAS promotion (in-progress)
- [ ] [git-stunts/git-warp#569](https://github.com/git-stunts/git-warp/issues/569) Merge runtime noun family (open)
- [ ] [git-stunts/plumbing#73](https://github.com/git-stunts/plumbing/issues/73) scripts/check-upgrade-4.js reports a consumer project's 4.0.0 upgrade hazards (open)
- [ ] [git-stunts/git-warp#1336](https://github.com/git-stunts/git-warp/issues/1336) Answer past-basis reads and TemporalQuery always/eventually by walking value versions (open)
- [ ] [git-stunts/plumbing#64](https://github.com/git-stunts/plumbing/issues/64) Document every exported error class in docs/ERROR_CATALOG.md (open)
- [ ] [git-stunts/git-warp#405](https://github.com/git-stunts/git-warp/issues/405) Auto-generate the SSTS scorecard from git diff (open)
- [ ] [git-stunts/git-warp#516](https://github.com/git-stunts/git-warp/issues/516) Extract warp-kernel as a real published workspace package (open)
- [ ] [git-stunts/git-warp#1025](https://github.com/git-stunts/git-warp/issues/1025) feat(storage): fence every publication on the substrate marker in one ref transaction (blocked)
- [ ] [git-stunts/git-warp#1339](https://github.com/git-stunts/git-warp/issues/1339) A cone write records the versions it read, not every writer head (open)
- [ ] [git-stunts/git-warp#1392](https://github.com/git-stunts/git-warp/issues/1392) Reconcile git-warp #65 Inspector findings from the review body (open)
- [ ] [git-stunts/git-warp#1408](https://github.com/git-stunts/git-warp/issues/1408) Scope git-warp type policy checks to actual type tokens (open)
- [ ] [git-stunts/git-warp#363](https://github.com/git-stunts/git-warp/issues/363) SyncController tests mock 3 modules — test only proves wiring (open)
- [ ] [git-stunts/git-warp#395](https://github.com/git-stunts/git-warp/issues/395) Query Hologram Explain Plan (open)
- [ ] [git-stunts/git-warp#397](https://github.com/git-stunts/git-warp/issues/397) Sludge Score Dashboard (open)
- [ ] [git-stunts/git-warp#415](https://github.com/git-stunts/git-warp/issues/415) Cross-path equivalence as a general testing pattern (open)
- [ ] [git-stunts/git-warp#431](https://github.com/git-stunts/git-warp/issues/431) satisfies-based port validation for plain-object adapters (open)
- [ ] [git-stunts/git-warp#433](https://github.com/git-stunts/git-warp/issues/433) requireCapabilities as a universal adapter wiring pattern (open)
- [ ] [git-stunts/git-warp#445](https://github.com/git-stunts/git-warp/issues/445) Error code registry as importable constants (open)

### Wave 2

- [ ] [git-stunts/git-warp#1480](https://github.com/git-stunts/git-warp/issues/1480) feat(cone): separate historical verification from requested-law compatibility (open)
- [ ] [git-stunts/git-warp#1481](https://github.com/git-stunts/git-warp/issues/1481) feat(cone): split CausalClosureWitness from ExactDotMembershipWitness backed by ConeDotPage.owners (open)
- [ ] [git-stunts/plumbing#74](https://github.com/git-stunts/plumbing/issues/74) UPGRADING.md guides a 3.x consumer to 4.0.0 (open)
- [ ] [git-stunts/git-warp#462](https://github.com/git-stunts/git-warp/issues/462) Canonicalization optics (open)
- [ ] [git-stunts/git-warp#438](https://github.com/git-stunts/git-warp/issues/438) Systems-Style Scorecard as pre-commit hook (open)
- [ ] [git-stunts/git-warp#515](https://github.com/git-stunts/git-warp/issues/515) Extract warp-adapters as a real published workspace package (open)
- [ ] [git-stunts/git-warp#571](https://github.com/git-stunts/git-warp/issues/571) Wesley merge contracts (open)

### Wave 3

- [ ] [git-stunts/git-warp#1482](https://github.com/git-stunts/git-warp/issues/1482) feat(cone): add DerivationSupportAssessment separating historical cuts from physical snapshots (open)
- [ ] [git-stunts/plumbing#75](https://github.com/git-stunts/plumbing/issues/75) publish @​git-stunts/plumbing 4.0.0 as latest (open)

### Wave 4

- [ ] [git-stunts/git-warp#1483](https://github.com/git-stunts/git-warp/issues/1483) feat(cone): add bounded incremental coverage extension and maintenance-envelope retention checks (open)

### Wave 5

- [ ] [git-stunts/git-warp#1484](https://github.com/git-stunts/git-warp/issues/1484) feat(read): integrate frontier-relative derivation selection and two-pass monotone current-read acquisition (open)

### Wave 6

- [ ] [git-stunts/git-warp#1132](https://github.com/git-stunts/git-warp/issues/1132) fix(crdt): refuse an add whose dot names a writer other than the patch writer (wip)

### Wave 7

- [ ] [git-stunts/git-warp#1347](https://github.com/git-stunts/git-warp/issues/1347) Recursively bounded selection directory: no record past the codec limits at any cardinality (wip)

### Wave 8

- [ ] [git-stunts/git-warp#1293](https://github.com/git-stunts/git-warp/issues/1293) S3: index property and attachment presence in one shared presence directory (#816 S3, #1281 C3c) (open)

### Wave 9

- [ ] [git-stunts/git-warp#816](https://github.com/git-stunts/git-warp/issues/816) Remix Roaring indexes as the retained-state selection plane (in-progress)

### Wave 10

- [ ] [git-stunts/git-warp#817](https://github.com/git-stunts/git-warp/issues/817) Stream causal reduction and replace state hashes with root commitments (open)
- [ ] [git-stunts/git-warp#820](https://github.com/git-stunts/git-warp/issues/820) Traverse recursive WARP graphs with cycle-safe bounded receipts (open)
- [ ] [git-stunts/git-warp#1286](https://github.com/git-stunts/git-warp/issues/1286) feat(index): declared property values as value-equality bitmaps in the selection plane (v21.x) (open)

### Wave 11

- [ ] [git-stunts/git-warp#1052](https://github.com/git-stunts/git-warp/issues/1052) feat(api): observer-bound Optic reads establish their own cone support (in-progress)
- [ ] [git-stunts/git-warp#822](https://github.com/git-stunts/git-warp/issues/822) Migrate retained substrates directly into indexed graph roots (open)
- [ ] [git-stunts/git-warp#917](https://github.com/git-stunts/git-warp/issues/917) Stream public bulk intents through bounded atomic batches (open)
- [ ] [git-stunts/git-warp#186](https://github.com/git-stunts/git-warp/issues/186) Materialization snapshotting is off by default (open)
- [ ] [git-stunts/git-warp#454](https://github.com/git-stunts/git-warp/issues/454) Materialization budget — O(P) with a ceiling (open)
- [ ] [git-stunts/git-warp#458](https://github.com/git-stunts/git-warp/issues/458) Streaming materialization with progressive state (open)

### Wave 12

- [ ] [git-stunts/git-warp#1053](https://github.com/git-stunts/git-warp/issues/1053) feat(api): receipt-derived observation Coordinate (basis, observer, question, purpose, budget) for replay, re-ask and fork (open)
- [ ] [git-stunts/git-warp#1455](https://github.com/git-stunts/git-warp/issues/1455) Return complete bounded NodeSnapshot values from warp.node(id) (open)
- [ ] [git-stunts/git-warp#1057](https://github.com/git-stunts/git-warp/issues/1057) feat(cli): rewrite doctor and repair as operator tools for the cone, optic-only model (open)
- [ ] [git-stunts/git-warp#1457](https://github.com/git-stunts/git-warp/issues/1457) Scan live nodes by ID prefix through warp.nodes() (open)
- [ ] [git-stunts/git-warp#248](https://github.com/git-stunts/git-warp/issues/248) \`_materializeGraph()\` survives the v17 reading contract (open)
- [ ] [git-stunts/git-warp#473](https://github.com/git-stunts/git-warp/issues/473) Materialization-free provenance readings (open)
- [ ] [git-stunts/git-warp#1073](https://github.com/git-stunts/git-warp/issues/1073) fix(api): make \`derived\` honest across processes (open)
- [ ] [git-stunts/git-warp#1099](https://github.com/git-stunts/git-warp/issues/1099) test(bench): land the cone-showcase witness on main (open)
- [ ] [git-stunts/git-warp#1264](https://github.com/git-stunts/git-warp/issues/1264) feat(testing)!: RuntimeHarness.runtime exposes the supported v21 replacement for legacy Runtime (open)
- [ ] [git-stunts/git-warp#1265](https://github.com/git-stunts/git-warp/issues/1265) feat(diagnostics)!: retarget /diagnostics read inspection to the final v21 observation receipt (open)
- [ ] [git-stunts/git-warp#1035](https://github.com/git-stunts/git-warp/issues/1035) Checkpoint-tail reads rescan the tail for every Reading (and fall back to per-commit git show) (open)
- [ ] [git-stunts/git-warp#1036](https://github.com/git-stunts/git-warp/issues/1036) Per-Observation basis cost grows with graph size (400 ms for one Reading at ~6k nodes) (open)
- [ ] [git-stunts/git-warp#1038](https://github.com/git-stunts/git-warp/issues/1038) Observation on a lane with no writer refs throws "unsupported optic read failure cause" after repair (open)
- [ ] [git-stunts/git-warp#1277](https://github.com/git-stunts/git-warp/issues/1277) feat(api): Optic edgeProperty question after a public edge-property write (open)
- [ ] [git-stunts/git-warp#955](https://github.com/git-stunts/git-warp/issues/955) Configure and prove routine selected-lane Git transfer for public attachments (open)
- [ ] [git-stunts/git-warp#976](https://github.com/git-stunts/git-warp/issues/976) Preserve typed obstruction causes through public Observation diagnostics (open)
- [ ] [git-stunts/git-warp#980](https://github.com/git-stunts/git-warp/issues/980) Allow validated domain decoder results in public Observers (open)

### Wave 13

- [ ] [git-stunts/git-warp#1458](https://github.com/git-stunts/git-warp/issues/1458) Expose race-free transition Coordinates on RetainedWriteReceipt (open)
- [ ] [git-stunts/git-warp#1456](https://github.com/git-stunts/git-warp/issues/1456) Expose property Plurality evidence on node snapshots (open)
- [ ] [git-stunts/git-warp#567](https://github.com/git-stunts/git-warp/issues/567) Strand Collapse Optic For Causal Slicing (open)
- [ ] [git-stunts/git-warp#1337](https://github.com/git-stunts/git-warp/issues/1337) No production code creates a whole-state checkpoint automatically or as a fallback (open)
- [ ] [git-stunts/git-warp#1278](https://github.com/git-stunts/git-warp/issues/1278) feat(api): read-to-write knowledge feed reports derived only for registers read (open)
- [ ] [git-stunts/git-warp#139](https://github.com/git-stunts/git-warp/issues/139) Doctor: Property-Based Fuzz Test (open)
- [ ] [git-stunts/git-warp#421](https://github.com/git-stunts/git-warp/issues/421) \`git warp explain\` — trace a value's admission history (open)
- [ ] [git-stunts/git-warp#489](https://github.com/git-stunts/git-warp/issues/489) \`git warp certify\` — property certificates as CLI output (open)
- [ ] [git-stunts/git-warp#566](https://github.com/git-stunts/git-warp/issues/566) Align Playback-Head And TTD Consumers After Read Nouns Stabilize (open)
- [ ] [git-stunts/git-warp#854](https://github.com/git-stunts/git-warp/issues/854) Expose restart-stable occurrence relation readings (open)
- [ ] [git-stunts/git-warp#968](https://github.com/git-stunts/git-warp/issues/968) Fork a new Strand Lane from an existing Strand Lane (open)
- [ ] [git-stunts/git-warp#969](https://github.com/git-stunts/git-warp/issues/969) Preserve the author identity of Strand overlay patches (open)
- [ ] [git-stunts/git-warp#970](https://github.com/git-stunts/git-warp/issues/970) Prepare lawful Strand settlement after the target advances (open)
- [ ] [git-stunts/git-warp#973](https://github.com/git-stunts/git-warp/issues/973) Read entity support slices without prior whole-graph materialization (open)

### Wave 14

- [ ] [git-stunts/git-warp#814](https://github.com/git-stunts/git-warp/issues/814) Eliminate production full-state materialization contracts (parked)
- [ ] [git-stunts/git-warp#1459](https://github.com/git-stunts/git-warp/issues/1459) Pin historical Coordinates across retention-ring eviction (open)
- [ ] [git-stunts/git-warp#1460](https://github.com/git-stunts/git-warp/issues/1460) Commit declarative Intent batches through warp.as(actor).commit() (open)
- [ ] [git-stunts/git-warp#568](https://github.com/git-stunts/git-warp/issues/568) Local site object for neighborhoods (open)
- [ ] [git-stunts/git-warp#1464](https://github.com/git-stunts/git-warp/issues/1464) Compute bounded node property diffs between two Coordinates through warp.diff() (open)
- [ ] [git-stunts/git-warp#1465](https://github.com/git-stunts/git-warp/issues/1465) Explain causal property provenance through .prop(key).explain() (open)

### Wave 15

- [ ] [git-stunts/git-warp#1461](https://github.com/git-stunts/git-warp/issues/1461) Narrow the package root to five runtime nouns with a /policy subpath (open)
- [ ] [git-stunts/git-warp#1462](https://github.com/git-stunts/git-warp/issues/1462) Verify 100,000-commit retention-ring turnover under git gc (open)
- [ ] [git-stunts/git-warp#570](https://github.com/git-stunts/git-warp/issues/570) Implement collapseBraid() per runtime spec (open)
- [ ] [git-stunts/git-warp#1034](https://github.com/git-stunts/git-warp/issues/1034) Second checkpoint fails with E_CBOR_DECODE_BOUNDS once full state exceeds 5 MiB (open)
- [ ] [git-stunts/git-warp#459](https://github.com/git-stunts/git-warp/issues/459) Agent-first merge surfaces (open)
- [ ] [git-stunts/git-warp#823](https://github.com/git-stunts/git-warp/issues/823) Prove bounded memory across global jobs, attachments, migration, and recursion (open)

### Wave 16

- [ ] [git-stunts/git-warp#1463](https://github.com/git-stunts/git-warp/issues/1463) Enforce packed-artifact execution of all ten First-Use examples in CI (open)
- [ ] [git-stunts/git-warp#402](https://github.com/git-stunts/git-warp/issues/402) Advanced multi-writer workflow documentation (open)
- [ ] [git-stunts/git-warp#481](https://github.com/git-stunts/git-warp/issues/481) Unmerge as first-class (open)

### Wave 17

- [ ] [git-stunts/git-warp#1055](https://github.com/git-stunts/git-warp/issues/1055) docs: optic-only newcomer path, Rust-free scaffold and witness migration (open)
- [ ] [git-stunts/git-warp#1253](https://github.com/git-stunts/git-warp/issues/1253) Release v21.0.0: tracking issue and release checklist (open)

## Task Checklist by Workstream (`area:*`)

### bug

- [ ] [git-stunts/git-warp#179](https://github.com/git-stunts/git-warp/issues/179) HTTP sync server has no graceful shutdown
- [ ] [git-stunts/git-warp#974](https://github.com/git-stunts/git-warp/issues/974) Reduce small-write process and storage overhead with measured evidence
- [ ] [git-stunts/git-warp#1034](https://github.com/git-stunts/git-warp/issues/1034) Second checkpoint fails with E_CBOR_DECODE_BOUNDS once full state exceeds 5 MiB
- [ ] [git-stunts/git-warp#1035](https://github.com/git-stunts/git-warp/issues/1035) Checkpoint-tail reads rescan the tail for every Reading (and fall back to per-commit git show)
- [ ] [git-stunts/git-warp#1036](https://github.com/git-stunts/git-warp/issues/1036) Per-Observation basis cost grows with graph size (400 ms for one Reading at ~6k nodes)
- [ ] [git-stunts/git-warp#1037](https://github.com/git-stunts/git-warp/issues/1037) Lane.write(edge.remove) always obstructs with git-warp.write.missing-bounded-basis
- [ ] [git-stunts/git-warp#1038](https://github.com/git-stunts/git-warp/issues/1038) Observation on a lane with no writer refs throws "unsupported optic read failure cause" after repair
- [ ] [git-stunts/git-warp#1073](https://github.com/git-stunts/git-warp/issues/1073) fix(api): make \`derived\` honest across processes
- [ ] [git-stunts/git-warp#1096](https://github.com/git-stunts/git-warp/issues/1096) WriteRace cannot distinguish a node named \`a&gt;b:l\` from edge \`a→b:l\`
- [ ] [git-stunts/git-warp#1120](https://github.com/git-stunts/git-warp/issues/1120) fix(crdt): a remove that lists another node's dots is accepted, and the two reducers disagree
- [ ] [git-stunts/git-warp#1132](https://github.com/git-stunts/git-warp/issues/1132) fix(crdt): refuse an add whose dot names a writer other than the patch writer
- [ ] [git-stunts/git-warp#1158](https://github.com/git-stunts/git-warp/issues/1158) fix(runtime): resolve or release write attempts that the publication probe cannot reach
- [ ] [git-stunts/git-warp#1161](https://github.com/git-stunts/git-warp/issues/1161) fix(runtime): follow-ups from the Warp.open and clone-local write-attempt review
- [ ] [git-stunts/git-warp#1168](https://github.com/git-stunts/git-warp/issues/1168) test(bench): close the cone-showcase witness review follow-ups
- [ ] [git-stunts/git-warp#1199](https://github.com/git-stunts/git-warp/issues/1199) A materialize batch can keep a removed node or edge alive in the incremental index
- [ ] [git-stunts/git-warp#1226](https://github.com/git-stunts/git-warp/issues/1226) NodeHttpAdapter 413 test accepts too few socket error codes
- [ ] [git-stunts/git-warp#1227](https://github.com/git-stunts/git-warp/issues/1227) Test image builds fail when GitHub release downloads fail
- [ ] [git-stunts/git-warp#1228](https://github.com/git-stunts/git-warp/issues/1228) WriterFrontierConvergence setup takes most of its 960 s limit
- [ ] [git-stunts/git-warp#1252](https://github.com/git-stunts/git-warp/issues/1252) fix(storage): two concurrent first writes of the same frontier anchors can fail under a lowered unpack limit
- [ ] [git-stunts/git-warp#1259](https://github.com/git-stunts/git-warp/issues/1259) fix(release): maintenance releases take GitHub's Latest release badge
- [ ] [git-stunts/git-warp#1270](https://github.com/git-stunts/git-warp/issues/1270) fix(arch): SyncController imports infrastructure adapters from domain code
- [ ] [git-stunts/git-warp#1271](https://github.com/git-stunts/git-warp/issues/1271) fix(hooks): pre-commit lint and ts-policy-check select no TypeScript files
- [ ] [git-stunts/git-warp#1299](https://github.com/git-stunts/git-warp/issues/1299) test(scripts): storage-ownership whole-tree check times out under host load
- [ ] [git-stunts/git-warp#1305](https://github.com/git-stunts/git-warp/issues/1305) lint:mermaid renders untracked worktree copies and times out in a main checkout
- [ ] [git-stunts/git-warp#1317](https://github.com/git-stunts/git-warp/issues/1317) Cone fold accepts a block change when the block record and directory are both lost
- [ ] [git-stunts/git-warp#1318](https://github.com/git-stunts/git-warp/issues/1318) Dependency image lock: prove ownership with a per-job flag, not a PID
- [ ] [git-stunts/git-warp#1322](https://github.com/git-stunts/git-warp/issues/1322) bug(api): a single intent skips the 16 MiB descriptor ceiling
- [ ] [git-stunts/git-warp#1323](https://github.com/git-stunts/git-warp/issues/1323) Docker deps lock from #1309 can delete a live job's lock (stale-lock takeover race)
- [ ] [git-stunts/git-warp#1324](https://github.com/git-stunts/git-warp/issues/1324) Checkpoint-tail admission binding: refuse unbound sources and rebinds; one policy holder
- [ ] [git-stunts/git-warp#1342](https://github.com/git-stunts/git-warp/issues/1342) Paged Optic reads retain their first page's basis until the session ends
- [ ] [git-stunts/git-warp#1351](https://github.com/git-stunts/git-warp/issues/1351) Public-surface walk treats no-default-lib dependencies as the standard library
- [ ] [git-stunts/git-warp#1356](https://github.com/git-stunts/git-warp/issues/1356) RetentionCost read witness uses random attempt ids; make it deterministic like the write witness
- [ ] [git-stunts/git-warp#1369](https://github.com/git-stunts/git-warp/issues/1369) Require the Frontier codec in the public serialization signature
- [ ] [git-stunts/git-warp#1370](https://github.com/git-stunts/git-warp/issues/1370) Catch default-port imports outside git-warp’s domain directories
- [ ] [git-stunts/git-warp#1371](https://github.com/git-stunts/git-warp/issues/1371) Describe git-warp streamed sync response limits at the read boundary
- [ ] [git-stunts/git-warp#1372](https://github.com/git-stunts/git-warp/issues/1372) Expose expected Continuum artifact admission refusals as typed outcomes
- [ ] [git-stunts/git-warp#1373](https://github.com/git-stunts/git-warp/issues/1373) Return the domain diagnostic for a missing checkpoint-tail source
- [ ] [git-stunts/git-warp#1374](https://github.com/git-stunts/git-warp/issues/1374) Validate resolved git-warp host ports before use
- [ ] [git-stunts/git-warp#1375](https://github.com/git-stunts/git-warp/issues/1375) Declare state serialization ports as required in git-warp types
- [ ] [git-stunts/git-warp#1376](https://github.com/git-stunts/git-warp/issues/1376) Make git-warp queued-intent lookup use explicit owner identity
- [ ] [git-stunts/git-warp#1377](https://github.com/git-stunts/git-warp/issues/1377) Match git-warp fake codec value admission to the production contract
- [ ] [git-stunts/git-warp#1378](https://github.com/git-stunts/git-warp/issues/1378) Make git-warp JSR validation and publication agree on manifest format
- [ ] [git-stunts/git-warp#1379](https://github.com/git-stunts/git-warp/issues/1379) Validate git-warp coordinate frontier container shapes
- [ ] [git-stunts/git-warp#1380](https://github.com/git-stunts/git-warp/issues/1380) Restrict git-warp worldline dispatch to registered selector kinds
- [ ] [git-stunts/git-warp#1382](https://github.com/git-stunts/git-warp/issues/1382) Validate git-warp logical shard payloads at construction
- [ ] [git-stunts/git-warp#1384](https://github.com/git-stunts/git-warp/issues/1384) Align WarpStream constructor admission with its iterable contract
- [ ] [git-stunts/git-warp#1385](https://github.com/git-stunts/git-warp/issues/1385) Close WarpStream mux inputs on early exit and failure
- [ ] [git-stunts/git-warp#1386](https://github.com/git-stunts/git-warp/issues/1386) Release WarpStream tee branches when consumers stop
- [ ] [git-stunts/git-warp#1387](https://github.com/git-stunts/git-warp/issues/1387) Deliver buffered WarpStream demux values before source errors
- [ ] [git-stunts/git-warp#1388](https://github.com/git-stunts/git-warp/issues/1388) Keep git-warp provenance entry patch evidence stable
- [ ] [git-stunts/git-warp#1390](https://github.com/git-stunts/git-warp/issues/1390) Validate in-memory tree entry OIDs before hashing
- [ ] [git-stunts/git-warp#1391](https://github.com/git-stunts/git-warp/issues/1391) Validate the Ed25519 trust signature encoding before verification
- [ ] [git-stunts/git-warp#1395](https://github.com/git-stunts/git-warp/issues/1395) Preserve the default state codec in BTR test helpers
- [ ] [git-stunts/git-warp#1397](https://github.com/git-stunts/git-warp/issues/1397) Validate git-warp intent descriptors at the compatibility boundary
- [ ] [git-stunts/git-warp#1399](https://github.com/git-stunts/git-warp/issues/1399) Keep missing bitmap reader codecs distinct from corrupt shards
- [ ] [git-stunts/git-warp#1401](https://github.com/git-stunts/git-warp/issues/1401) Distinguish missing trust crypto from invalid trust records
- [ ] [git-stunts/git-warp#1403](https://github.com/git-stunts/git-warp/issues/1403) Distinguish Strand descriptor graph mismatch from malformed encoding
- [ ] [git-stunts/git-warp#1404](https://github.com/git-stunts/git-warp/issues/1404) Set one empty-pattern contract for git-warp observers and subscriptions
- [ ] [git-stunts/git-warp#1406](https://github.com/git-stunts/git-warp/issues/1406) Wait for Bun shutdown before completing the HTTP adapter close callback
- [ ] [git-stunts/git-warp#1407](https://github.com/git-stunts/git-warp/issues/1407) Refuse invalid git-warp type policy configuration and incomplete scans
- [ ] [git-stunts/git-warp#1408](https://github.com/git-stunts/git-warp/issues/1408) Scope git-warp type policy checks to actual type tokens
- [ ] [git-stunts/git-warp#1409](https://github.com/git-stunts/git-warp/issues/1409) Correct git-warp 11.3.1 type-cleanup and sync path release notes
- [ ] [git-stunts/git-warp#1410](https://github.com/git-stunts/git-warp/issues/1410) Let git-warp subscribers unsubscribe from their first replay callback
- [ ] [git-stunts/git-warp#1411](https://github.com/git-stunts/git-warp/issues/1411) Use one live frontier for git-warp transfer planning and its comparison digest
- [ ] [git-stunts/git-warp#1412](https://github.com/git-stunts/git-warp/issues/1412) Remove the duplicate 15.0.0 heading from the git-warp changelog
- [ ] [git-stunts/git-warp#1425](https://github.com/git-stunts/git-warp/issues/1425) Assert git-warp’s typed missing-observation refusal in removal tests
- [ ] [git-stunts/git-warp#1427](https://github.com/git-stunts/git-warp/issues/1427) Include topology discovery in git-warp reduction metrics
- [ ] [git-stunts/git-warp#1428](https://github.com/git-stunts/git-warp/issues/1428) Honor the internal git-warp transitive closure node limit in both phases
- [ ] [git-stunts/git-warp#1429](https://github.com/git-stunts/git-warp/issues/1429) Apply git-warp sync deadlines to direct peer requests
- [ ] [git-stunts/git-warp#1431](https://github.com/git-stunts/git-warp/issues/1431) Report elapsed time when a git-warp Doctor check throws
- [ ] [git-stunts/git-warp#1433](https://github.com/git-stunts/git-warp/issues/1433) Check git-warp’s migration boundary across retired patch ancestry
- [ ] [git-stunts/git-warp#1434](https://github.com/git-stunts/git-warp/issues/1434) Normalize missing writer refs consistently in git-warp parent selection

### decision

- [ ] [git-stunts/git-warp#130](https://github.com/git-stunts/git-warp/issues/130) Test-File Wildcard Ratchet
- [ ] [git-stunts/git-warp#146](https://github.com/git-stunts/git-warp/issues/146) Decide whether policy is an architecture layer
- [ ] [git-stunts/git-warp#175](https://github.com/git-stunts/git-warp/issues/175) Repo maintenance scripts still shell out to raw git instead of plumbing
- [ ] [git-stunts/git-warp#406](https://github.com/git-stunts/git-warp/issues/406) User-Supplied Resilience Policies via Alfred
- [ ] [git-stunts/git-warp#418](https://github.com/git-stunts/git-warp/issues/418) Full discriminated unions for RawOpV2 / CanonicalOpV2 with typed fields
- [ ] [git-stunts/git-warp#463](https://github.com/git-stunts/git-warp/issues/463) Capability-based security via TypeScript narrowing
- [ ] [git-stunts/git-warp#464](https://github.com/git-stunts/git-warp/issues/464) Capability ports as a first-class protocol
- [ ] [git-stunts/git-warp#468](https://github.com/git-stunts/git-warp/issues/468) Align BTR shells with Continuum receipt families
- [ ] [git-stunts/git-warp#472](https://github.com/git-stunts/git-warp/issues/472) Incremental History Backfill for Git Mirror Use Cases
- [ ] [git-stunts/git-warp#483](https://github.com/git-stunts/git-warp/issues/483) WarpRuntime.open() as a Builder pattern
- [ ] [git-stunts/git-warp#485](https://github.com/git-stunts/git-warp/issues/485) Writer-isolated bisect mode
- [ ] [git-stunts/git-warp#625](https://github.com/git-stunts/git-warp/issues/625) Decide native vs translated continuum.debug.hello.v1 posture
- [ ] [git-stunts/git-warp#1157](https://github.com/git-stunts/git-warp/issues/1157) decision(api): decide the v21 write route for binary and streamed attachments
- [ ] [git-stunts/git-warp#1290](https://github.com/git-stunts/git-warp/issues/1290) Decision: should RegisterPlurality overflow count writes a clear made stale?
- [ ] [git-stunts/git-warp#1303](https://github.com/git-stunts/git-warp/issues/1303) Decision: which writers may a property reading's LifecyclePlurality name?
- [ ] [git-stunts/git-warp#1361](https://github.com/git-stunts/git-warp/issues/1361) Decide how git-warp publishes workspace packages to JSR

### feature

- [ ] [git-stunts/git-warp#116](https://github.com/git-stunts/git-warp/issues/116) Consumer Test Type-Only Import Coverage
- [ ] [git-stunts/git-warp#119](https://github.com/git-stunts/git-warp/issues/119) Docs Consistency Preflight
- [ ] [git-stunts/git-warp#120](https://github.com/git-stunts/git-warp/issues/120) Docs-Version-Sync Pre-Commit Check
- [ ] [git-stunts/git-warp#122](https://github.com/git-stunts/git-warp/issues/122) \`scripts/pr-ready\` Merge-Readiness CLI
- [ ] [git-stunts/git-warp#137](https://github.com/git-stunts/git-warp/issues/137) Recursive tree path edge-case benchmark
- [ ] [git-stunts/git-warp#274](https://github.com/git-stunts/git-warp/issues/274) No observability for CRDT conflict resolution rates
- [ ] [git-stunts/git-warp#390](https://github.com/git-stunts/git-warp/issues/390) Source-change guard for doc-only cycles
- [ ] [git-stunts/git-warp#391](https://github.com/git-stunts/git-warp/issues/391) NO GODS CI Report
- [ ] [git-stunts/git-warp#393](https://github.com/git-stunts/git-warp/issues/393) Precommit Sludge Guillotine
- [ ] [git-stunts/git-warp#394](https://github.com/git-stunts/git-warp/issues/394) Query Cursor Fuzzer
- [ ] [git-stunts/git-warp#395](https://github.com/git-stunts/git-warp/issues/395) Query Hologram Explain Plan
- [ ] [git-stunts/git-warp#397](https://github.com/git-stunts/git-warp/issues/397) Sludge Score Dashboard
- [ ] [git-stunts/git-warp#404](https://github.com/git-stunts/git-warp/issues/404) Agent ratchet telemetry — per-commit snapshot of tsc/lint/tests
- [ ] [git-stunts/git-warp#405](https://github.com/git-stunts/git-warp/issues/405) Auto-generate the SSTS scorecard from git diff
- [ ] [git-stunts/git-warp#414](https://github.com/git-stunts/git-warp/issues/414) Controller test harness — mock host with typed capability surface
- [ ] [git-stunts/git-warp#415](https://github.com/git-stunts/git-warp/issues/415) Cross-path equivalence as a general testing pattern
- [ ] [git-stunts/git-warp#416](https://github.com/git-stunts/git-warp/issues/416) Dead code cemetery — automated detection
- [ ] [git-stunts/git-warp#417](https://github.com/git-stunts/git-warp/issues/417) DX_dead-export-ratchet
- [ ] [git-stunts/git-warp#419](https://github.com/git-stunts/git-warp/issues/419) Documentation freshness ratchet
- [ ] [git-stunts/git-warp#421](https://github.com/git-stunts/git-warp/issues/421) \`git warp explain\` — trace a value's admission history
- [ ] [git-stunts/git-warp#422](https://github.com/git-stunts/git-warp/issues/422) Golden Blob Museum
- [ ] [git-stunts/git-warp#424](https://github.com/git-stunts/git-warp/issues/424) Hex Tripwire Test
- [ ] [git-stunts/git-warp#428](https://github.com/git-stunts/git-warp/issues/428) Mutation testing to find tests that bless bugs
- [ ] [git-stunts/git-warp#431](https://github.com/git-stunts/git-warp/issues/431) satisfies-based port validation for plain-object adapters
- [ ] [git-stunts/git-warp#433](https://github.com/git-stunts/git-warp/issues/433) requireCapabilities as a universal adapter wiring pattern
- [ ] [git-stunts/git-warp#437](https://github.com/git-stunts/git-warp/issues/437) SSTS Conformance Suite
- [ ] [git-stunts/git-warp#438](https://github.com/git-stunts/git-warp/issues/438) Systems-Style Scorecard as pre-commit hook
- [ ] [git-stunts/git-warp#439](https://github.com/git-stunts/git-warp/issues/439) ESLint rule for vacuous test assertions
- [ ] [git-stunts/git-warp#440](https://github.com/git-stunts/git-warp/issues/440) Test oracle invariants — assert what MUST be true, not what IS true
- [ ] [git-stunts/git-warp#441](https://github.com/git-stunts/git-warp/issues/441) \`touched-files-status\` — one command to show every file changed on a branch
- [ ] [git-stunts/git-warp#444](https://github.com/git-stunts/git-warp/issues/444) Doc-as-test pipeline: run code snippets from docs as tests
- [ ] [git-stunts/git-warp#445](https://github.com/git-stunts/git-warp/issues/445) Error code registry as importable constants
- [ ] [git-stunts/git-warp#450](https://github.com/git-stunts/git-warp/issues/450) Use @​git-stunts/vault for trust signing keys
- [ ] [git-stunts/git-warp#451](https://github.com/git-stunts/git-warp/issues/451) CI alert when change-coupling score increases
- [ ] [git-stunts/git-warp#454](https://github.com/git-stunts/git-warp/issues/454) Materialization budget — O(P) with a ceiling
- [ ] [git-stunts/git-warp#458](https://github.com/git-stunts/git-warp/issues/458) Streaming materialization with progressive state
- [ ] [git-stunts/git-warp#459](https://github.com/git-stunts/git-warp/issues/459) Agent-first merge surfaces
- [ ] [git-stunts/git-warp#462](https://github.com/git-stunts/git-warp/issues/462) Canonicalization optics
- [ ] [git-stunts/git-warp#473](https://github.com/git-stunts/git-warp/issues/473) Materialization-free provenance readings
- [ ] [git-stunts/git-warp#481](https://github.com/git-stunts/git-warp/issues/481) Unmerge as first-class
- [ ] [git-stunts/git-warp#484](https://github.com/git-stunts/git-warp/issues/484) First-class Witness type
- [ ] [git-stunts/git-warp#487](https://github.com/git-stunts/git-warp/issues/487) Content-addressed witnesses in git-cas
- [ ] [git-stunts/git-warp#488](https://github.com/git-stunts/git-warp/issues/488) Per-writer key envelope encryption (KEK wrapping)
- [ ] [git-stunts/git-warp#489](https://github.com/git-stunts/git-warp/issues/489) \`git warp certify\` — property certificates as CLI output
- [ ] [git-stunts/git-warp#515](https://github.com/git-stunts/git-warp/issues/515) Extract warp-adapters as a real published workspace package
- [ ] [git-stunts/git-warp#516](https://github.com/git-stunts/git-warp/issues/516) Extract warp-kernel as a real published workspace package
- [ ] [git-stunts/git-warp#517](https://github.com/git-stunts/git-warp/issues/517) Extract warp-orset as a real published workspace package
- [ ] [git-stunts/git-warp#567](https://github.com/git-stunts/git-warp/issues/567) Strand Collapse Optic For Causal Slicing
- [ ] [git-stunts/git-warp#568](https://github.com/git-stunts/git-warp/issues/568) Local site object for neighborhoods
- [ ] [git-stunts/git-warp#569](https://github.com/git-stunts/git-warp/issues/569) Merge runtime noun family
- [ ] [git-stunts/git-warp#570](https://github.com/git-stunts/git-warp/issues/570) Implement collapseBraid() per runtime spec
- [ ] [git-stunts/git-warp#571](https://github.com/git-stunts/git-warp/issues/571) Wesley merge contracts
- [ ] [git-stunts/git-warp#578](https://github.com/git-stunts/git-warp/issues/578) COOL: generate first-use docs guards from the public API cost inventory
- [ ] [git-stunts/git-warp#601](https://github.com/git-stunts/git-warp/issues/601) COOL IDEA: repository inventory witness command
- [ ] [git-stunts/git-warp#602](https://github.com/git-stunts/git-warp/issues/602) COOL IDEA: batch PR witness dashboard
- [ ] [git-stunts/git-warp#603](https://github.com/git-stunts/git-warp/issues/603) COOL IDEA: issue completion scanner
- [ ] [git-stunts/git-warp#619](https://github.com/git-stunts/git-warp/issues/619) Generate an issue triage report for bad-code batch planning
- [ ] [git-stunts/git-warp#684](https://github.com/git-stunts/git-warp/issues/684) COOL IDEA: deterministic multi-writer scenario corpus
- [ ] [git-stunts/git-warp#690](https://github.com/git-stunts/git-warp/issues/690) COOL IDEA: generate post-release retrospective scaffolds
- [ ] [git-stunts/git-warp#691](https://github.com/git-stunts/git-warp/issues/691) COOL IDEA: validate the release state machine
- [ ] [git-stunts/git-warp#704](https://github.com/git-stunts/git-warp/issues/704) Follow-on generated codec pilot: checkpoint fact/shard transport
- [ ] [git-stunts/git-warp#812](https://github.com/git-stunts/git-warp/issues/812) Reuse an explicitly verified migration rehearsal
- [ ] [git-stunts/git-warp#816](https://github.com/git-stunts/git-warp/issues/816) Remix Roaring indexes as the retained-state selection plane
- [ ] [git-stunts/git-warp#817](https://github.com/git-stunts/git-warp/issues/817) Stream causal reduction and replace state hashes with root commitments
- [ ] [git-stunts/git-warp#820](https://github.com/git-stunts/git-warp/issues/820) Traverse recursive WARP graphs with cycle-safe bounded receipts
- [ ] [git-stunts/git-warp#821](https://github.com/git-stunts/git-warp/issues/821) Retain and diagnose recursive graph references across CAS boundaries
- [ ] [git-stunts/git-warp#822](https://github.com/git-stunts/git-warp/issues/822) Migrate retained substrates directly into indexed graph roots
- [ ] [git-stunts/git-warp#828](https://github.com/git-stunts/git-warp/issues/828) COOL IDEA™: publish a reusable Wesley target for generated domain SDKs
- [ ] [git-stunts/git-warp#841](https://github.com/git-stunts/git-warp/issues/841) COOL IDEA™: extend machine-local path hygiene to GitHub metadata
- [ ] [git-stunts/git-warp#854](https://github.com/git-stunts/git-warp/issues/854) Expose restart-stable occurrence relation readings
- [ ] [git-stunts/git-warp#917](https://github.com/git-stunts/git-warp/issues/917) Stream public bulk intents through bounded atomic batches
- [ ] [git-stunts/git-warp#955](https://github.com/git-stunts/git-warp/issues/955) Configure and prove routine selected-lane Git transfer for public attachments
- [ ] [git-stunts/git-warp#968](https://github.com/git-stunts/git-warp/issues/968) Fork a new Strand Lane from an existing Strand Lane
- [ ] [git-stunts/git-warp#969](https://github.com/git-stunts/git-warp/issues/969) Preserve the author identity of Strand overlay patches
- [ ] [git-stunts/git-warp#970](https://github.com/git-stunts/git-warp/issues/970) Prepare lawful Strand settlement after the target advances
- [ ] [git-stunts/git-warp#973](https://github.com/git-stunts/git-warp/issues/973) Read entity support slices without prior whole-graph materialization
- [ ] [git-stunts/git-warp#976](https://github.com/git-stunts/git-warp/issues/976) Preserve typed obstruction causes through public Observation diagnostics
- [ ] [git-stunts/git-warp#980](https://github.com/git-stunts/git-warp/issues/980) Allow validated domain decoder results in public Observers
- [ ] [git-stunts/git-warp#982](https://github.com/git-stunts/git-warp/issues/982) Remove duplicate schema-library majors from the install graph
- [ ] [git-stunts/git-warp#983](https://github.com/git-stunts/git-warp/issues/983) Keep TUI dependencies outside the default library install
- [ ] [git-stunts/git-warp#999](https://github.com/git-stunts/git-warp/issues/999) Define safe Git transfer for strand, intent, audit, and trust refs
- [ ] [git-stunts/git-warp#1025](https://github.com/git-stunts/git-warp/issues/1025) feat(storage): fence every publication on the substrate marker in one ref transaction
- [ ] [git-stunts/git-warp#1041](https://github.com/git-stunts/git-warp/issues/1041) Bound pack count for WARP repositories (save cost grows with packs left by bulk loads)
- [ ] [git-stunts/git-warp#1052](https://github.com/git-stunts/git-warp/issues/1052) feat(api): observer-bound Optic reads establish their own cone support
- [ ] [git-stunts/git-warp#1053](https://github.com/git-stunts/git-warp/issues/1053) feat(api): receipt-derived observation Coordinate (basis, observer, question, purpose, budget) for replay, re-ask and fork
- [ ] [git-stunts/git-warp#1057](https://github.com/git-stunts/git-warp/issues/1057) feat(cli): rewrite doctor and repair as operator tools for the cone, optic-only model
- [ ] [git-stunts/git-warp#1099](https://github.com/git-stunts/git-warp/issues/1099) test(bench): land the cone-showcase witness on main
- [ ] [git-stunts/git-warp#1101](https://github.com/git-stunts/git-warp/issues/1101) perf(storage): write git-cas ledger objects as packs instead of loose objects
- [ ] [git-stunts/git-warp#1107](https://github.com/git-stunts/git-warp/issues/1107) feat(runtime): report retired write-attempt refs and store-unavailable causes through the injected logger
- [ ] [git-stunts/git-warp#1111](https://github.com/git-stunts/git-warp/issues/1111) feat(api): let callers tell corruption from transient rejections of execute()
- [ ] [git-stunts/git-warp#1123](https://github.com/git-stunts/git-warp/issues/1123) feat(materialize): replay patches and list receipts in a stable causal order
- [ ] [git-stunts/git-warp#1147](https://github.com/git-stunts/git-warp/issues/1147) test(codec): compare every baseline-accepted CBOR fixture object
- [ ] [git-stunts/git-warp#1164](https://github.com/git-stunts/git-warp/issues/1164) feat(sync): let a syncWith caller tell a rate limit from a protocol fault, and bound a global flood
- [ ] [git-stunts/git-warp#1165](https://github.com/git-stunts/git-warp/issues/1165) feat(sync): key the peer admission limit by IPv6 /64 prefix
- [ ] [git-stunts/git-warp#1232](https://github.com/git-stunts/git-warp/issues/1232) Compile CHANGELOG entries from per-PR fragments
- [ ] [git-stunts/git-warp#1233](https://github.com/git-stunts/git-warp/issues/1233) Find flaky tests with a retry ledger
- [ ] [git-stunts/git-warp#1236](https://github.com/git-stunts/git-warp/issues/1236) Enforce the Optic read work budget, including the cone advance a read starts
- [ ] [git-stunts/git-warp#1244](https://github.com/git-stunts/git-warp/issues/1244) ci: tell open pull requests when a push to main makes them conflict
- [ ] [git-stunts/git-warp#1264](https://github.com/git-stunts/git-warp/issues/1264) feat(testing)!: RuntimeHarness.runtime exposes the supported v21 replacement for legacy Runtime
- [ ] [git-stunts/git-warp#1265](https://github.com/git-stunts/git-warp/issues/1265) feat(diagnostics)!: retarget /diagnostics read inspection to the final v21 observation receipt
- [ ] [git-stunts/git-warp#1277](https://github.com/git-stunts/git-warp/issues/1277) feat(api): Optic edgeProperty question after a public edge-property write
- [ ] [git-stunts/git-warp#1278](https://github.com/git-stunts/git-warp/issues/1278) feat(api): read-to-write knowledge feed reports derived only for registers read
- [ ] [git-stunts/git-warp#1286](https://github.com/git-stunts/git-warp/issues/1286) feat(index): declared property values as value-equality bitmaps in the selection plane (v21.x)
- [ ] [git-stunts/git-warp#1293](https://github.com/git-stunts/git-warp/issues/1293) S3: index property and attachment presence in one shared presence directory (#816 S3, #1281 C3c)
- [ ] [git-stunts/git-warp#1314](https://github.com/git-stunts/git-warp/issues/1314) Admit other writers' patches in a sync response that holds an owned patch
- [ ] [git-stunts/git-warp#1315](https://github.com/git-stunts/git-warp/issues/1315) Optional local quarantine for sync patches that admission refused
- [ ] [git-stunts/git-warp#1334](https://github.com/git-stunts/git-warp/issues/1334) Record the previous version of each written property value
- [ ] [git-stunts/git-warp#1336](https://github.com/git-stunts/git-warp/issues/1336) Answer past-basis reads and TemporalQuery always/eventually by walking value versions
- [ ] [git-stunts/git-warp#1339](https://github.com/git-stunts/git-warp/issues/1339) A cone write records the versions it read, not every writer head
- [ ] [git-stunts/git-warp#1347](https://github.com/git-stunts/git-warp/issues/1347) Recursively bounded selection directory: no record past the codec limits at any cardinality
- [ ] [git-stunts/git-warp#1437](https://github.com/git-stunts/git-warp/issues/1437) Restore restricted traversal after noninterference verification
- [ ] [git-stunts/git-warp#1455](https://github.com/git-stunts/git-warp/issues/1455) Return complete bounded NodeSnapshot values from warp.node(id)
- [ ] [git-stunts/git-warp#1456](https://github.com/git-stunts/git-warp/issues/1456) Expose property Plurality evidence on node snapshots
- [ ] [git-stunts/git-warp#1457](https://github.com/git-stunts/git-warp/issues/1457) Scan live nodes by ID prefix through warp.nodes()
- [ ] [git-stunts/git-warp#1458](https://github.com/git-stunts/git-warp/issues/1458) Expose race-free transition Coordinates on RetainedWriteReceipt
- [ ] [git-stunts/git-warp#1459](https://github.com/git-stunts/git-warp/issues/1459) Pin historical Coordinates across retention-ring eviction
- [ ] [git-stunts/git-warp#1460](https://github.com/git-stunts/git-warp/issues/1460) Commit declarative Intent batches through warp.as(actor).commit()
- [ ] [git-stunts/git-warp#1461](https://github.com/git-stunts/git-warp/issues/1461) Narrow the package root to five runtime nouns with a /policy subpath
- [ ] [git-stunts/git-warp#1464](https://github.com/git-stunts/git-warp/issues/1464) Compute bounded node property diffs between two Coordinates through warp.diff()
- [ ] [git-stunts/git-warp#1465](https://github.com/git-stunts/git-warp/issues/1465) Explain causal property provenance through .prop(key).explain()
- [ ] [git-stunts/git-warp#1468](https://github.com/git-stunts/git-warp/issues/1468) Restore restricted structural folds after noninterference verification

### investigation

- [ ] [git-stunts/git-warp#215](https://github.com/git-stunts/git-warp/issues/215) CC_dead-exports-182
- [ ] [git-stunts/git-warp#223](https://github.com/git-stunts/git-warp/issues/223) CC_joinreducer-coupling-hotspot
- [ ] [git-stunts/git-warp#233](https://github.com/git-stunts/git-warp/issues/233) 49 silent catch blocks across the codebase
- [ ] [git-stunts/git-warp#238](https://github.com/git-stunts/git-warp/issues/238) git-stunts ecosystem packages are underused
- [ ] [git-stunts/git-warp#365](https://github.com/git-stunts/git-warp/issues/365) Test helper overlap — consolidate fixture DSLs
- [ ] [git-stunts/git-warp#465](https://github.com/git-stunts/git-warp/issues/465) PROTO_change-coupling-breaker
- [ ] [git-stunts/git-warp#475](https://github.com/git-stunts/git-warp/issues/475) Plan → Validate → Execute → Observe pipeline
- [ ] [git-stunts/git-warp#477](https://github.com/git-stunts/git-warp/issues/477) WARP provenance layer for safe-context
- [ ] [git-stunts/git-warp#486](https://github.com/git-stunts/git-warp/issues/486) Merge geometry open questions
- [ ] [git-stunts/git-warp#1134](https://github.com/git-stunts/git-warp/issues/1134) investigation(custody): should a paused prepare re-inspect and recover evidence already prepared?
- [ ] [git-stunts/git-warp#1319](https://github.com/git-stunts/git-warp/issues/1319) investigation(runtime): power-loss durability of Warp writes
- [ ] [git-stunts/git-warp#1321](https://github.com/git-stunts/git-warp/issues/1321) investigation(runtime): why a Warp write takes about 819 ms
- [ ] [git-stunts/git-warp#1432](https://github.com/git-stunts/git-warp/issues/1432) Verify metadata ownership after repeated legacy attachment writes in one patch

### research

- [ ] [git-stunts/git-warp#139](https://github.com/git-stunts/git-warp/issues/139) Doctor: Property-Based Fuzz Test
- [ ] [git-stunts/git-warp#149](https://github.com/git-stunts/git-warp/issues/149) Checkpoint schema support contract has drifted
- [ ] [git-stunts/git-warp#209](https://github.com/git-stunts/git-warp/issues/209) Always-true null/undefined checks on non-nullable values
- [ ] [git-stunts/git-warp#225](https://github.com/git-stunts/git-warp/issues/225) LogicalTraversal is a deprecated facade with a broad materialization seam
- [ ] [git-stunts/git-warp#242](https://github.com/git-stunts/git-warp/issues/242) CLI persistence shape leaks plumbing into application wiring
- [ ] [git-stunts/git-warp#388](https://github.com/git-stunts/git-warp/issues/388) topologicalSort always materializes full adjacency
- [ ] [git-stunts/git-warp#399](https://github.com/git-stunts/git-warp/issues/399) Canonical byte nouns for hash and signature boundaries
- [ ] [git-stunts/git-warp#430](https://github.com/git-stunts/git-warp/issues/430) Op hydration at the CBOR decode boundary
- [ ] [git-stunts/git-warp#455](https://github.com/git-stunts/git-warp/issues/455) Native vs WASM Roaring Benchmark Pack
- [ ] [git-stunts/git-warp#460](https://github.com/git-stunts/git-warp/issues/460) Aperture-relative merge
- [ ] [git-stunts/git-warp#467](https://github.com/git-stunts/git-warp/issues/467) Conflict distance
- [ ] [git-stunts/git-warp#566](https://github.com/git-stunts/git-warp/issues/566) Align Playback-Head And TTD Consumers After Read Nouns Stabilize
- [ ] [git-stunts/git-warp#1444](https://github.com/git-stunts/git-warp/issues/1444) Does an observer read write the substrate marker on an empty graph?
- [ ] [git-stunts/git-warp#1445](https://github.com/git-stunts/git-warp/issues/1445) Can Warp.close() finish while read authorization is pending?

### spike

- [ ] [git-stunts/git-warp#453](https://github.com/git-stunts/git-warp/issues/453) Lazy adapter construction for cold-start optimization
- [ ] [git-stunts/git-warp#707](https://github.com/git-stunts/git-warp/issues/707) cool-ideas: Stigmergic hint pre-warm cache for unmaterialized intents
- [ ] [git-stunts/git-warp#1281](https://github.com/git-stunts/git-warp/issues/1281) Spike: shared writer-ordinal namespace for the selection plane
- [ ] [git-stunts/git-warp#1288](https://github.com/git-stunts/git-warp/issues/1288) Spike: record edge re-add dots without rewriting selection indexes
- [ ] [git-stunts/git-warp#1306](https://github.com/git-stunts/git-warp/issues/1306) Spike: establish a write settlement conflict from custody evidence
- [ ] [git-stunts/git-warp#1311](https://github.com/git-stunts/git-warp/issues/1311) Spike: reuse dist/ across local Docker runs
- [ ] [git-stunts/git-warp#1357](https://github.com/git-stunts/git-warp/issues/1357) Spike: traversal under a label-restricted grant must not reveal hidden adjacency

### task

- [ ] [git-stunts/git-warp#112](https://github.com/git-stunts/git-warp/issues/112) API Examples Review Checklist
- [ ] [git-stunts/git-warp#117](https://github.com/git-stunts/git-warp/issues/117) Contributor Review-Loop Hygiene Guide
- [ ] [git-stunts/git-warp#129](https://github.com/git-stunts/git-warp/issues/129) Docs: SECURITY_SYNC.md
- [ ] [git-stunts/git-warp#161](https://github.com/git-stunts/git-warp/issues/161) PROTO_roaring-loader-fallback-opacity
- [ ] [git-stunts/git-warp#164](https://github.com/git-stunts/git-warp/issues/164) PROTO_wormhole-service-defensive-tail-branches
- [ ] [git-stunts/git-warp#171](https://github.com/git-stunts/git-warp/issues/171) Adapter and native bindings living in src/domain/utils/
- [ ] [git-stunts/git-warp#180](https://github.com/git-stunts/git-warp/issues/180) SyncAuthService uses crypto.randomUUID for HMAC nonce
- [ ] [git-stunts/git-warp#186](https://github.com/git-stunts/git-warp/issues/186) Materialization snapshotting is off by default
- [ ] [git-stunts/git-warp#188](https://github.com/git-stunts/git-warp/issues/188) CoordinateFactExport has 11 typedef-only domain concepts
- [ ] [git-stunts/git-warp#190](https://github.com/git-stunts/git-warp/issues/190) Frontier is a typedef alias for Map with 9 free functions
- [ ] [git-stunts/git-warp#200](https://github.com/git-stunts/git-warp/issues/200) strandPublicShape.js is a complex identity transform
- [ ] [git-stunts/git-warp#201](https://github.com/git-stunts/git-warp/issues/201) Strand model still lives as a typedef corridor across collaborator files
- [ ] [git-stunts/git-warp#207](https://github.com/git-stunts/git-warp/issues/207) WormholeEdge is a typedef with external serialize behavior
- [ ] [git-stunts/git-warp#211](https://github.com/git-stunts/git-warp/issues/211) CheckpointController mixes checkpoint, GC, and migration
- [ ] [git-stunts/git-warp#212](https://github.com/git-stunts/git-warp/issues/212) ComparisonController contains 4 shadow selector classes
- [ ] [git-stunts/git-warp#231](https://github.com/git-stunts/git-warp/issues/231) QueryController.hasNode assigned via external prototype mutation
- [ ] [git-stunts/git-warp#236](https://github.com/git-stunts/git-warp/issues/236) TrustRecordService has multiple code smells
- [ ] [git-stunts/git-warp#237](https://github.com/git-stunts/git-warp/issues/237) PROTO_trust-record-service-unreachable-exhausted-tails
- [ ] [git-stunts/git-warp#241](https://github.com/git-stunts/git-warp/issues/241) CborCodec.js exports bare functions, class, and singleton
- [ ] [git-stunts/git-warp#243](https://github.com/git-stunts/git-warp/issues/243) CommitPort has 10 methods mixing 4 concerns
- [ ] [git-stunts/git-warp#247](https://github.com/git-stunts/git-warp/issues/247) GraphPersistencePort drops ConfigPort capability and forces side channels
- [ ] [git-stunts/git-warp#248](https://github.com/git-stunts/git-warp/issues/248) \`_materializeGraph()\` survives the v17 reading contract
- [ ] [git-stunts/git-warp#262](https://github.com/git-stunts/git-warp/issues/262) DagPathFinding.js (705 LOC) has zero tests and 5 functions &gt;50 LOC
- [ ] [git-stunts/git-warp#265](https://github.com/git-stunts/git-warp/issues/265) Error code naming inconsistency across throw sites
- [ ] [git-stunts/git-warp#276](https://github.com/git-stunts/git-warp/issues/276) QueryBuilder tests exist but still carry legacy scaffolding sludge
- [ ] [git-stunts/git-warp#363](https://github.com/git-stunts/git-warp/issues/363) SyncController tests mock 3 modules — test only proves wiring
- [ ] [git-stunts/git-warp#366](https://github.com/git-stunts/git-warp/issues/366) 20+ test files create incomplete persistence mocks
- [ ] [git-stunts/git-warp#392](https://github.com/git-stunts/git-warp/issues/392) Observer Query Coordinate Language
- [ ] [git-stunts/git-warp#401](https://github.com/git-stunts/git-warp/issues/401) Expand ADVANCED_GUIDE.md with trust and performance
- [ ] [git-stunts/git-warp#402](https://github.com/git-stunts/git-warp/issues/402) Advanced multi-writer workflow documentation
- [ ] [git-stunts/git-warp#425](https://github.com/git-stunts/git-warp/issues/425) CI gate that audits all invariants on every PR
- [ ] [git-stunts/git-warp#452](https://github.com/git-stunts/git-warp/issues/452) Switch encrypted stores to fixed chunking
- [ ] [git-stunts/git-warp#466](https://github.com/git-stunts/git-warp/issues/466) Common-basis braid explainer
- [ ] [git-stunts/git-warp#478](https://github.com/git-stunts/git-warp/issues/478) Safe path-map materialization pattern
- [ ] [git-stunts/git-warp#528](https://github.com/git-stunts/git-warp/issues/528) Remove per-artifact ports + defaultCodec
- [ ] [git-stunts/git-warp#668](https://github.com/git-stunts/git-warp/issues/668) Refactor strand tests off the private-member mega-harness
- [ ] [git-stunts/git-warp#671](https://github.com/git-stunts/git-warp/issues/671) Remove stale source comments that cite retired design/spec docs
- [ ] [git-stunts/git-warp#814](https://github.com/git-stunts/git-warp/issues/814) Eliminate production full-state materialization contracts
- [ ] [git-stunts/git-warp#823](https://github.com/git-stunts/git-warp/issues/823) Prove bounded memory across global jobs, attachments, migration, and recursion
- [ ] [git-stunts/git-warp#856](https://github.com/git-stunts/git-warp/issues/856) BAD CODE™: make the formatter contract match checked-in TypeScript
- [ ] [git-stunts/git-warp#861](https://github.com/git-stunts/git-warp/issues/861) BAD CODE™: retire the shell-based JSR npm publication shim
- [ ] [git-stunts/git-warp#896](https://github.com/git-stunts/git-warp/issues/896) JoinReducerSession exceeds the 500-line source cap under a size relaxation
- [ ] [git-stunts/git-warp#1055](https://github.com/git-stunts/git-warp/issues/1055) docs: optic-only newcomer path, Rust-free scaffold and witness migration
- [ ] [git-stunts/git-warp#1076](https://github.com/git-stunts/git-warp/issues/1076) refactor(api): typed write causes and receipts callers can't create
- [ ] [git-stunts/git-warp#1098](https://github.com/git-stunts/git-warp/issues/1098) Stable unit runner: close targeted directory, non-unit, and coverage-include drift gaps
- [ ] [git-stunts/git-warp#1102](https://github.com/git-stunts/git-warp/issues/1102) test(scripts): kill the whole build process group when the release-artifact build times out
- [ ] [git-stunts/git-warp#1112](https://github.com/git-stunts/git-warp/issues/1112) test(coverage): close pre-existing coverage gaps in files that #184 touched
- [ ] [git-stunts/git-warp#1114](https://github.com/git-stunts/git-warp/issues/1114) Mint attempt ids, recovery nonces and the sweep start through RandomPort
- [ ] [git-stunts/git-warp#1117](https://github.com/git-stunts/git-warp/issues/1117) ConflictTargetResolver keeps unreachable structural anchor branches
- [ ] [git-stunts/git-warp#1152](https://github.com/git-stunts/git-warp/issues/1152) feat(sync): measure nonce retention with the injected clock
- [ ] [git-stunts/git-warp#1160](https://github.com/git-stunts/git-warp/issues/1160) docs(migrations): close the gaps in the v18-to-v19 guide drift checks and wording
- [ ] [git-stunts/git-warp#1171](https://github.com/git-stunts/git-warp/issues/1171) test(tooling): record the startup witness runs and test a twelfth route move
- [ ] [git-stunts/git-warp#1191](https://github.com/git-stunts/git-warp/issues/1191) test(benchmark): prove trace refusals during file sampling
- [ ] [git-stunts/git-warp#1229](https://github.com/git-stunts/git-warp/issues/1229) Passing unit runs print FAIL banners from quarantine-graduate-check
- [ ] [git-stunts/git-warp#1231](https://github.com/git-stunts/git-warp/issues/1231) Use a GitHub merge queue for main
- [ ] [git-stunts/git-warp#1241](https://github.com/git-stunts/git-warp/issues/1241) Writer pool import must change only writer fields
- [ ] [git-stunts/git-warp#1245](https://github.com/git-stunts/git-warp/issues/1245) chore(labels): retire the domain:* labels and keep a record of them
- [ ] [git-stunts/git-warp#1253](https://github.com/git-stunts/git-warp/issues/1253) Release v21.0.0: tracking issue and release checklist
- [ ] [git-stunts/git-warp#1276](https://github.com/git-stunts/git-warp/issues/1276) ci(coverage): publish the coverage-threshold clover report as an artifact
- [ ] [git-stunts/git-warp#1284](https://github.com/git-stunts/git-warp/issues/1284) feat(checkpoint): checkpoint fact stream emits graph-reference facts (#819 decision 4)
- [ ] [git-stunts/git-warp#1291](https://github.com/git-stunts/git-warp/issues/1291) chore(deps): bundled DOMPurify in mermaid browser bundles is below 3.4.18
- [ ] [git-stunts/git-warp#1302](https://github.com/git-stunts/git-warp/issues/1302) test(scripts): cover RunCoverageTests failure paths in process
- [ ] [git-stunts/git-warp#1304](https://github.com/git-stunts/git-warp/issues/1304) Coverage evidence commands: verified diff base and report root, documented preconditions
- [ ] [git-stunts/git-warp#1313](https://github.com/git-stunts/git-warp/issues/1313) Run owned-reference admission in one admission step
- [ ] [git-stunts/git-warp#1316](https://github.com/git-stunts/git-warp/issues/1316) Repair the LOW review findings of PR #1272
- [ ] [git-stunts/git-warp#1320](https://github.com/git-stunts/git-warp/issues/1320) perf(runtime): measure 100,000 Warp writes for ref growth, bytes and latency
- [ ] [git-stunts/git-warp#1325](https://github.com/git-stunts/git-warp/issues/1325) test(write): deterministic witness of the outcome-ledger compare-and-swap
- [ ] [git-stunts/git-warp#1326](https://github.com/git-stunts/git-warp/issues/1326) Repair the PR #1280 review follow-ups for Optic edge reads
- [ ] [git-stunts/git-warp#1331](https://github.com/git-stunts/git-warp/issues/1331) test: restore a per-writer Git process guard for one write, lost in #1330
- [ ] [git-stunts/git-warp#1337](https://github.com/git-stunts/git-warp/issues/1337) No production code creates a whole-state checkpoint automatically or as a fallback
- [ ] [git-stunts/git-warp#1341](https://github.com/git-stunts/git-warp/issues/1341) Apply the 2026-12-04 CI-speed rulings: smallest falsifying scale
- [ ] [git-stunts/git-warp#1343](https://github.com/git-stunts/git-warp/issues/1343) Measure the edgesAround pager's per-edge rebuild of centre node properties
- [ ] [git-stunts/git-warp#1346](https://github.com/git-stunts/git-warp/issues/1346) test: cover the older uncovered lines in the cone test-support files
- [ ] [git-stunts/git-warp#1348](https://github.com/git-stunts/git-warp/issues/1348) Cover older failure-only branches in test helpers touched by #1345
- [ ] [git-stunts/git-warp#1352](https://github.com/git-stunts/git-warp/issues/1352) Retained-basis readers skip the owned-references mark check
- [ ] [git-stunts/git-warp#1381](https://github.com/git-stunts/git-warp/issues/1381) Cover nested codec receivers in git-warp boundary checks
- [ ] [git-stunts/git-warp#1383](https://github.com/git-stunts/git-warp/issues/1383) Make git-warp logical index stream shard production lazy
- [ ] [git-stunts/git-warp#1389](https://github.com/git-stunts/git-warp/issues/1389) Recover ownership of git-warp #65 Inspector review findings
- [ ] [git-stunts/git-warp#1392](https://github.com/git-stunts/git-warp/issues/1392) Reconcile git-warp #65 Inspector findings from the review body
- [ ] [git-stunts/git-warp#1393](https://github.com/git-stunts/git-warp/issues/1393) Scope default git-warp ports to runtime composition
- [ ] [git-stunts/git-warp#1394](https://github.com/git-stunts/git-warp/issues/1394) Remove the unused crypto option from WarpStateIndexBuilder
- [ ] [git-stunts/git-warp#1396](https://github.com/git-stunts/git-warp/issues/1396) Exercise the typed WarpWorldline admitIntent API in its tests
- [ ] [git-stunts/git-warp#1398](https://github.com/git-stunts/git-warp/issues/1398) Make the compatibility admission verifier policy explicit
- [ ] [git-stunts/git-warp#1400](https://github.com/git-stunts/git-warp/issues/1400) Require codec options in checkpoint and provenance serialization APIs
- [ ] [git-stunts/git-warp#1402](https://github.com/git-stunts/git-warp/issues/1402) Require the crypto port in trust record hashing signatures
- [ ] [git-stunts/git-warp#1405](https://github.com/git-stunts/git-warp/issues/1405) Assert nested state isolation when git-warp discards compaction
- [ ] [git-stunts/git-warp#1413](https://github.com/git-stunts/git-warp/issues/1413) Reconcile git-warp 10.2.0 changelog test totals
- [ ] [git-stunts/git-warp#1414](https://github.com/git-stunts/git-warp/issues/1414) Reject invalid listRefs limits consistently across git-warp adapters
- [ ] [git-stunts/git-warp#1415](https://github.com/git-stunts/git-warp/issues/1415) Emit only changed shards from incremental index updates
- [ ] [git-stunts/git-warp#1416](https://github.com/git-stunts/git-warp/issues/1416) Reject unknown edge directions at the logical index boundary
- [ ] [git-stunts/git-warp#1417](https://github.com/git-stunts/git-warp/issues/1417) Validate tombstone collections when constructing graph fixtures
- [ ] [git-stunts/git-warp#1418](https://github.com/git-stunts/git-warp/issues/1418) Distinguish thrown values from returned values in provider equivalence tests
- [ ] [git-stunts/git-warp#1419](https://github.com/git-stunts/git-warp/issues/1419) Detect extra live nodes in full logical index verification
- [ ] [git-stunts/git-warp#1420](https://github.com/git-stunts/git-warp/issues/1420) Verify a start node exists before shortcutting self-reachability
- [ ] [git-stunts/git-warp#1421](https://github.com/git-stunts/git-warp/issues/1421) Include discovery work in weighted longest-path statistics
- [ ] [git-stunts/git-warp#1422](https://github.com/git-stunts/git-warp/issues/1422) Remove empty owner bitmaps during incremental edge removal
- [ ] [git-stunts/git-warp#1423](https://github.com/git-stunts/git-warp/issues/1423) Assert indexed query failures are reached before linear fallback
- [ ] [git-stunts/git-warp#1424](https://github.com/git-stunts/git-warp/issues/1424) Forward neighbor filters through the async traversal test provider
- [ ] [git-stunts/git-warp#1430](https://github.com/git-stunts/git-warp/issues/1430) Reconcile git-warp’s 10.4.0 changelog date with release evidence
- [ ] [git-stunts/git-warp#1462](https://github.com/git-stunts/git-warp/issues/1462) Verify 100,000-commit retention-ring turnover under git gc
- [ ] [git-stunts/git-warp#1463](https://github.com/git-stunts/git-warp/issues/1463) Enforce packed-artifact execution of all ten First-Use examples in CI
- [ ] [git-stunts/git-warp#1467](https://github.com/git-stunts/git-warp/issues/1467) Harden OpticObservation dual-failure cleanup and pinReadRoot timeout reconciliation
- [ ] [git-stunts/git-warp#1469](https://github.com/git-stunts/git-warp/issues/1469) Reclaim or recover indeterminate retained-read custody reservations
- [ ] [git-stunts/git-warp#1478](https://github.com/git-stunts/git-warp/issues/1478) fix(admission): enforce stateless add-dot writer ownership and derived-basis admission epoch gate
- [ ] [git-stunts/git-warp#1479](https://github.com/git-stunts/git-warp/issues/1479) feat(cone): add immutable frontier-relative derivation records and frontier-dominance CAS promotion
- [ ] [git-stunts/git-warp#1480](https://github.com/git-stunts/git-warp/issues/1480) feat(cone): separate historical verification from requested-law compatibility
- [ ] [git-stunts/git-warp#1481](https://github.com/git-stunts/git-warp/issues/1481) feat(cone): split CausalClosureWitness from ExactDotMembershipWitness backed by ConeDotPage.owners
- [ ] [git-stunts/git-warp#1482](https://github.com/git-stunts/git-warp/issues/1482) feat(cone): add DerivationSupportAssessment separating historical cuts from physical snapshots
- [ ] [git-stunts/git-warp#1483](https://github.com/git-stunts/git-warp/issues/1483) feat(cone): add bounded incremental coverage extension and maintenance-envelope retention checks
- [ ] [git-stunts/git-warp#1484](https://github.com/git-stunts/git-warp/issues/1484) feat(read): integrate frontier-relative derivation selection and two-pass monotone current-read acquisition
- [ ] [git-stunts/plumbing#46](https://github.com/git-stunts/plumbing/issues/46) GitTree.toMktreeFormat() labels a mode-160000 gitlink entry commit, not blob
- [ ] [git-stunts/plumbing#48](https://github.com/git-stunts/plumbing/issues/48) prependListener('data') and prependOnceListener('data') resume a view paused for nobody
- [ ] [git-stunts/plumbing#64](https://github.com/git-stunts/plumbing/issues/64) Document every exported error class in docs/ERROR_CATALOG.md
- [ ] [git-stunts/plumbing#70](https://github.com/git-stunts/plumbing/issues/70) plumbing errors carry a stable code that is recognised across package copies
- [ ] [git-stunts/plumbing#73](https://github.com/git-stunts/plumbing/issues/73) scripts/check-upgrade-4.js reports a consumer project's 4.0.0 upgrade hazards
- [ ] [git-stunts/plumbing#74](https://github.com/git-stunts/plumbing/issues/74) UPGRADING.md guides a 3.x consumer to 4.0.0
- [ ] [git-stunts/plumbing#75](https://github.com/git-stunts/plumbing/issues/75) publish @​git-stunts/plumbing 4.0.0 as latest
- [ ] [git-stunts/plumbing#88](https://github.com/git-stunts/plumbing/issues/88) The object-format refusal names the answer git gave instead of printing "object format is ;"
- [ ] [git-stunts/plumbing#89](https://github.com/git-stunts/plumbing/issues/89) docs/CUSTOM_RUNNERS.md explains the object-format read a custom runner receives
- [ ] [git-stunts/plumbing#93](https://github.com/git-stunts/plumbing/issues/93) A command's stdout stream fails with a typed timeout error at its deadline instead of ending cleanly
- [ ] [git-stunts/plumbing#95](https://github.com/git-stunts/plumbing/issues/95) A tree entry's mode and object id are validated at the moment the tree is written
- [ ] [git-stunts/plumbing#96](https://github.com/git-stunts/plumbing/issues/96) createCommitFromFiles() with no files is refused up front with ValidationError
- [ ] [git-stunts/plumbing#97](https://github.com/git-stunts/plumbing/issues/97) GitStream.getReader() reports a destroyed Node stream as an error, not a normal end
- [ ] [git-stunts/plumbing#98](https://github.com/git-stunts/plumbing/issues/98) execute() treats a runner result with timedOut as a timeout even when the exit code is 0

### unassigned

- [ ] [git-stunts/git-cas#144](https://github.com/git-stunts/git-cas/issues/144) Slice 10: release train v8.0.0 Cleave
- [ ] [git-stunts/git-cas#179](https://github.com/git-stunts/git-cas/issues/179) v8.0.0: Verify extra refs in the same ref transaction as a publication

## Transitively-Reduced Dependency DAG

```mermaid
flowchart TD
  subgraph Wave0["Wave 0: Open Frontier (Zero Incomplete Parents)"]
    N_git_stunts_git_warp_1478["git-stunts/git-warp#1478: fix(admission): enforce stateless add-dot wri..."]
    N_git_stunts_plumbing_70["git-stunts/plumbing#70: plumbing errors carry a stable code that is r..."]
    N_git_stunts_plumbing_46["git-stunts/plumbing#46: GitTree.toMktreeFormat() labels a mode-160000..."]
    N_git_stunts_plumbing_48["git-stunts/plumbing#48: prependListener('data') and prependOnceListen..."]
    N_git_stunts_plumbing_88["git-stunts/plumbing#88: The object-format refusal names the answer gi..."]
    N_git_stunts_plumbing_89["git-stunts/plumbing#89: docs/CUSTOM_RUNNERS.md explains the object-fo..."]
    N_git_stunts_git_warp_1245["git-stunts/git-warp#1245: chore(labels): retire the domain:* labels and..."]
    N_git_stunts_git_warp_484["git-stunts/git-warp#484: First-class Witness type"]
    N_git_stunts_git_warp_1334["git-stunts/git-warp#1334: Record the previous version of each written p..."]
    N_git_stunts_git_warp_1165["git-stunts/git-warp#1165: feat(sync): key the peer admission limit by I..."]
    N_git_stunts_git_warp_1320["git-stunts/git-warp#1320: perf(runtime): measure 100,000 Warp writes fo..."]
    N_git_stunts_git_warp_821["git-stunts/git-warp#821: Retain and diagnose recursive graph reference..."]
    N_git_stunts_plumbing_93["git-stunts/plumbing#93: A command's stdout stream fails with a typed ..."]
    N_git_stunts_git_warp_437["git-stunts/git-warp#437: SSTS Conformance Suite"]
    N_git_stunts_git_warp_1437["git-stunts/git-warp#1437: Restore restricted traversal after noninterfe..."]
    N_git_stunts_git_warp_441["git-stunts/git-warp#441: `touched-files-status` — one command to show ..."]
    N_git_stunts_git_warp_517["git-stunts/git-warp#517: Extract warp-orset as a real published worksp..."]
    N_git_stunts_plumbing_95["git-stunts/plumbing#95: A tree entry's mode and object id are validat..."]
    N_git_stunts_plumbing_96["git-stunts/plumbing#96: createCommitFromFiles() with no files is refu..."]
    N_git_stunts_plumbing_97["git-stunts/plumbing#97: GitStream.getReader() reports a destroyed Nod..."]
    N_git_stunts_plumbing_98["git-stunts/plumbing#98: execute() treats a runner result with timedOu..."]
    N_git_stunts_git_warp_464["git-stunts/git-warp#464: Capability ports as a first-class protocol"]
    N_git_stunts_git_cas_144["git-stunts/git-cas#144: Slice 10: release train v8.0.0 Cleave"]
    N_git_stunts_git_cas_179["git-stunts/git-cas#179: v8.0.0: Verify extra refs in the same ref tra..."]
    N_git_stunts_git_warp_1041["git-stunts/git-warp#1041: Bound pack count for WARP repositories (save ..."]
    N_git_stunts_git_warp_1271["git-stunts/git-warp#1271: fix(hooks): pre-commit lint and ts-policy-che..."]
    N_git_stunts_git_warp_1389["git-stunts/git-warp#1389: Recover ownership of git-warp #65 Inspector r..."]
    N_git_stunts_git_warp_265["git-stunts/git-warp#265: Error code naming inconsistency across throw ..."]
    N_git_stunts_git_warp_391["git-stunts/git-warp#391: NO GODS CI Report"]
    N_git_stunts_git_warp_392["git-stunts/git-warp#392: Observer Query Coordinate Language"]
    N_git_stunts_git_warp_414["git-stunts/git-warp#414: Controller test harness — mock host with type..."]
    N_git_stunts_git_warp_684["git-stunts/git-warp#684: COOL IDEA: deterministic multi-writer scenari..."]
    N_git_stunts_git_warp_1037["git-stunts/git-warp#1037: Lane.write(edge.remove) always obstructs with..."]
    N_git_stunts_git_warp_1076["git-stunts/git-warp#1076: refactor(api): typed write causes and receipt..."]
    N_git_stunts_git_warp_1096["git-stunts/git-warp#1096: WriteRace cannot distinguish a node named `a)..."]
    N_git_stunts_git_warp_1098["git-stunts/git-warp#1098: Stable unit runner: close targeted directory,..."]
    N_git_stunts_git_warp_1101["git-stunts/git-warp#1101: perf(storage): write git-cas ledger objects a..."]
    N_git_stunts_git_warp_1102["git-stunts/git-warp#1102: test(scripts): kill the whole build process g..."]
    N_git_stunts_git_warp_1107["git-stunts/git-warp#1107: feat(runtime): report retired write-attempt r..."]
    N_git_stunts_git_warp_1111["git-stunts/git-warp#1111: feat(api): let callers tell corruption from t..."]
    N_git_stunts_git_warp_1112["git-stunts/git-warp#1112: test(coverage): close pre-existing coverage g..."]
    N_git_stunts_git_warp_1114["git-stunts/git-warp#1114: Mint attempt ids, recovery nonces and the swe..."]
    N_git_stunts_git_warp_1117["git-stunts/git-warp#1117: ConflictTargetResolver keeps unreachable stru..."]
    N_git_stunts_git_warp_112["git-stunts/git-warp#112: API Examples Review Checklist"]
    N_git_stunts_git_warp_1120["git-stunts/git-warp#1120: fix(crdt): a remove that lists another node's..."]
    N_git_stunts_git_warp_1123["git-stunts/git-warp#1123: feat(materialize): replay patches and list re..."]
    N_git_stunts_git_warp_1134["git-stunts/git-warp#1134: investigation(custody): should a paused prepa..."]
    N_git_stunts_git_warp_1147["git-stunts/git-warp#1147: test(codec): compare every baseline-accepted ..."]
    N_git_stunts_git_warp_1152["git-stunts/git-warp#1152: feat(sync): measure nonce retention with the ..."]
    N_git_stunts_git_warp_1157["git-stunts/git-warp#1157: decision(api): decide the v21 write route for..."]
    N_git_stunts_git_warp_1158["git-stunts/git-warp#1158: fix(runtime): resolve or release write attemp..."]
    N_git_stunts_git_warp_116["git-stunts/git-warp#116: Consumer Test Type-Only Import Coverage"]
    N_git_stunts_git_warp_1160["git-stunts/git-warp#1160: docs(migrations): close the gaps in the v18-t..."]
    N_git_stunts_git_warp_1161["git-stunts/git-warp#1161: fix(runtime): follow-ups from the Warp.open a..."]
    N_git_stunts_git_warp_1164["git-stunts/git-warp#1164: feat(sync): let a syncWith caller tell a rate..."]
    N_git_stunts_git_warp_1168["git-stunts/git-warp#1168: test(bench): close the cone-showcase witness ..."]
    N_git_stunts_git_warp_117["git-stunts/git-warp#117: Contributor Review-Loop Hygiene Guide"]
    N_git_stunts_git_warp_1171["git-stunts/git-warp#1171: test(tooling): record the startup witness run..."]
    N_git_stunts_git_warp_119["git-stunts/git-warp#119: Docs Consistency Preflight"]
    N_git_stunts_git_warp_1191["git-stunts/git-warp#1191: test(benchmark): prove trace refusals during ..."]
    N_git_stunts_git_warp_1199["git-stunts/git-warp#1199: A materialize batch can keep a removed node o..."]
    N_git_stunts_git_warp_120["git-stunts/git-warp#120: Docs-Version-Sync Pre-Commit Check"]
    N_git_stunts_git_warp_122["git-stunts/git-warp#122: `scripts/pr-ready` Merge-Readiness CLI"]
    N_git_stunts_git_warp_1226["git-stunts/git-warp#1226: NodeHttpAdapter 413 test accepts too few sock..."]
    N_git_stunts_git_warp_1227["git-stunts/git-warp#1227: Test image builds fail when GitHub release do..."]
    N_git_stunts_git_warp_1228["git-stunts/git-warp#1228: WriterFrontierConvergence setup takes most of..."]
    N_git_stunts_git_warp_1229["git-stunts/git-warp#1229: Passing unit runs print FAIL banners from qua..."]
    N_git_stunts_git_warp_1231["git-stunts/git-warp#1231: Use a GitHub merge queue for main"]
    N_git_stunts_git_warp_1232["git-stunts/git-warp#1232: Compile CHANGELOG entries from per-PR fragments"]
    N_git_stunts_git_warp_1233["git-stunts/git-warp#1233: Find flaky tests with a retry ledger"]
    N_git_stunts_git_warp_1236["git-stunts/git-warp#1236: Enforce the Optic read work budget, including..."]
    N_git_stunts_git_warp_1241["git-stunts/git-warp#1241: Writer pool import must change only writer fi..."]
    N_git_stunts_git_warp_1244["git-stunts/git-warp#1244: ci: tell open pull requests when a push to ma..."]
    N_git_stunts_git_warp_1252["git-stunts/git-warp#1252: fix(storage): two concurrent first writes of ..."]
    N_git_stunts_git_warp_1259["git-stunts/git-warp#1259: fix(release): maintenance releases take GitHu..."]
    N_git_stunts_git_warp_1270["git-stunts/git-warp#1270: fix(arch): SyncController imports infrastruct..."]
    N_git_stunts_git_warp_1276["git-stunts/git-warp#1276: ci(coverage): publish the coverage-threshold ..."]
    N_git_stunts_git_warp_1281["git-stunts/git-warp#1281: Spike: shared writer-ordinal namespace for th..."]
    N_git_stunts_git_warp_1284["git-stunts/git-warp#1284: feat(checkpoint): checkpoint fact stream emit..."]
    N_git_stunts_git_warp_1288["git-stunts/git-warp#1288: Spike: record edge re-add dots without rewrit..."]
    N_git_stunts_git_warp_129["git-stunts/git-warp#129: Docs: SECURITY_SYNC.md"]
    N_git_stunts_git_warp_1290["git-stunts/git-warp#1290: Decision: should RegisterPlurality overflow c..."]
    N_git_stunts_git_warp_1291["git-stunts/git-warp#1291: chore(deps): bundled DOMPurify in mermaid bro..."]
    N_git_stunts_git_warp_1299["git-stunts/git-warp#1299: test(scripts): storage-ownership whole-tree c..."]
    N_git_stunts_git_warp_130["git-stunts/git-warp#130: Test-File Wildcard Ratchet"]
    N_git_stunts_git_warp_1302["git-stunts/git-warp#1302: test(scripts): cover RunCoverageTests failure..."]
    N_git_stunts_git_warp_1303["git-stunts/git-warp#1303: Decision: which writers may a property readin..."]
    N_git_stunts_git_warp_1304["git-stunts/git-warp#1304: Coverage evidence commands: verified diff bas..."]
    N_git_stunts_git_warp_1305["git-stunts/git-warp#1305: lint:mermaid renders untracked worktree copie..."]
    N_git_stunts_git_warp_1306["git-stunts/git-warp#1306: Spike: establish a write settlement conflict ..."]
    N_git_stunts_git_warp_1311["git-stunts/git-warp#1311: Spike: reuse dist/ across local Docker runs"]
    N_git_stunts_git_warp_1313["git-stunts/git-warp#1313: Run owned-reference admission in one admissio..."]
    N_git_stunts_git_warp_1314["git-stunts/git-warp#1314: Admit other writers' patches in a sync respon..."]
    N_git_stunts_git_warp_1315["git-stunts/git-warp#1315: Optional local quarantine for sync patches th..."]
    N_git_stunts_git_warp_1316["git-stunts/git-warp#1316: Repair the LOW review findings of PR #1272"]
    N_git_stunts_git_warp_1317["git-stunts/git-warp#1317: Cone fold accepts a block change when the blo..."]
    N_git_stunts_git_warp_1318["git-stunts/git-warp#1318: Dependency image lock: prove ownership with a..."]
    N_git_stunts_git_warp_1319["git-stunts/git-warp#1319: investigation(runtime): power-loss durability..."]
    N_git_stunts_git_warp_1321["git-stunts/git-warp#1321: investigation(runtime): why a Warp write take..."]
    N_git_stunts_git_warp_1322["git-stunts/git-warp#1322: bug(api): a single intent skips the 16 MiB de..."]
    N_git_stunts_git_warp_1323["git-stunts/git-warp#1323: Docker deps lock from #1309 can delete a live..."]
    N_git_stunts_git_warp_1324["git-stunts/git-warp#1324: Checkpoint-tail admission binding: refuse unb..."]
    N_git_stunts_git_warp_1325["git-stunts/git-warp#1325: test(write): deterministic witness of the out..."]
    N_git_stunts_git_warp_1326["git-stunts/git-warp#1326: Repair the PR #1280 review follow-ups for Opt..."]
    N_git_stunts_git_warp_1331["git-stunts/git-warp#1331: test: restore a per-writer Git process guard ..."]
    N_git_stunts_git_warp_1341["git-stunts/git-warp#1341: Apply the 2026-12-04 CI-speed rulings: smalle..."]
    N_git_stunts_git_warp_1342["git-stunts/git-warp#1342: Paged Optic reads retain their first page's b..."]
    N_git_stunts_git_warp_1343["git-stunts/git-warp#1343: Measure the edgesAround pager's per-edge rebu..."]
    N_git_stunts_git_warp_1346["git-stunts/git-warp#1346: test: cover the older uncovered lines in the ..."]
    N_git_stunts_git_warp_1348["git-stunts/git-warp#1348: Cover older failure-only branches in test hel..."]
    N_git_stunts_git_warp_1351["git-stunts/git-warp#1351: Public-surface walk treats no-default-lib dep..."]
    N_git_stunts_git_warp_1352["git-stunts/git-warp#1352: Retained-basis readers skip the owned-referen..."]
    N_git_stunts_git_warp_1356["git-stunts/git-warp#1356: RetentionCost read witness uses random attemp..."]
    N_git_stunts_git_warp_1357["git-stunts/git-warp#1357: Spike: traversal under a label-restricted gra..."]
    N_git_stunts_git_warp_1361["git-stunts/git-warp#1361: Decide how git-warp publishes workspace packa..."]
    N_git_stunts_git_warp_1369["git-stunts/git-warp#1369: Require the Frontier codec in the public seri..."]
    N_git_stunts_git_warp_137["git-stunts/git-warp#137: Recursive tree path edge-case benchmark"]
    N_git_stunts_git_warp_1370["git-stunts/git-warp#1370: Catch default-port imports outside git-warp’s..."]
    N_git_stunts_git_warp_1371["git-stunts/git-warp#1371: Describe git-warp streamed sync response limi..."]
    N_git_stunts_git_warp_1372["git-stunts/git-warp#1372: Expose expected Continuum artifact admission ..."]
    N_git_stunts_git_warp_1373["git-stunts/git-warp#1373: Return the domain diagnostic for a missing ch..."]
    N_git_stunts_git_warp_1374["git-stunts/git-warp#1374: Validate resolved git-warp host ports before use"]
    N_git_stunts_git_warp_1375["git-stunts/git-warp#1375: Declare state serialization ports as required..."]
    N_git_stunts_git_warp_1376["git-stunts/git-warp#1376: Make git-warp queued-intent lookup use explic..."]
    N_git_stunts_git_warp_1377["git-stunts/git-warp#1377: Match git-warp fake codec value admission to ..."]
    N_git_stunts_git_warp_1378["git-stunts/git-warp#1378: Make git-warp JSR validation and publication ..."]
    N_git_stunts_git_warp_1379["git-stunts/git-warp#1379: Validate git-warp coordinate frontier contain..."]
    N_git_stunts_git_warp_1380["git-stunts/git-warp#1380: Restrict git-warp worldline dispatch to regis..."]
    N_git_stunts_git_warp_1381["git-stunts/git-warp#1381: Cover nested codec receivers in git-warp boun..."]
    N_git_stunts_git_warp_1382["git-stunts/git-warp#1382: Validate git-warp logical shard payloads at c..."]
    N_git_stunts_git_warp_1383["git-stunts/git-warp#1383: Make git-warp logical index stream shard prod..."]
    N_git_stunts_git_warp_1384["git-stunts/git-warp#1384: Align WarpStream constructor admission with i..."]
    N_git_stunts_git_warp_1385["git-stunts/git-warp#1385: Close WarpStream mux inputs on early exit and..."]
    N_git_stunts_git_warp_1386["git-stunts/git-warp#1386: Release WarpStream tee branches when consumer..."]
    N_git_stunts_git_warp_1387["git-stunts/git-warp#1387: Deliver buffered WarpStream demux values befo..."]
    N_git_stunts_git_warp_1388["git-stunts/git-warp#1388: Keep git-warp provenance entry patch evidence..."]
    N_git_stunts_git_warp_1390["git-stunts/git-warp#1390: Validate in-memory tree entry OIDs before has..."]
    N_git_stunts_git_warp_1391["git-stunts/git-warp#1391: Validate the Ed25519 trust signature encoding..."]
    N_git_stunts_git_warp_1393["git-stunts/git-warp#1393: Scope default git-warp ports to runtime compo..."]
    N_git_stunts_git_warp_1394["git-stunts/git-warp#1394: Remove the unused crypto option from WarpStat..."]
    N_git_stunts_git_warp_1395["git-stunts/git-warp#1395: Preserve the default state codec in BTR test ..."]
    N_git_stunts_git_warp_1396["git-stunts/git-warp#1396: Exercise the typed WarpWorldline admitIntent ..."]
    N_git_stunts_git_warp_1397["git-stunts/git-warp#1397: Validate git-warp intent descriptors at the c..."]
    N_git_stunts_git_warp_1398["git-stunts/git-warp#1398: Make the compatibility admission verifier pol..."]
    N_git_stunts_git_warp_1399["git-stunts/git-warp#1399: Keep missing bitmap reader codecs distinct fr..."]
    N_git_stunts_git_warp_1400["git-stunts/git-warp#1400: Require codec options in checkpoint and prove..."]
    N_git_stunts_git_warp_1401["git-stunts/git-warp#1401: Distinguish missing trust crypto from invalid..."]
    N_git_stunts_git_warp_1402["git-stunts/git-warp#1402: Require the crypto port in trust record hashi..."]
    N_git_stunts_git_warp_1403["git-stunts/git-warp#1403: Distinguish Strand descriptor graph mismatch ..."]
    N_git_stunts_git_warp_1404["git-stunts/git-warp#1404: Set one empty-pattern contract for git-warp o..."]
    N_git_stunts_git_warp_1405["git-stunts/git-warp#1405: Assert nested state isolation when git-warp d..."]
    N_git_stunts_git_warp_1406["git-stunts/git-warp#1406: Wait for Bun shutdown before completing the H..."]
    N_git_stunts_git_warp_1407["git-stunts/git-warp#1407: Refuse invalid git-warp type policy configura..."]
    N_git_stunts_git_warp_1409["git-stunts/git-warp#1409: Correct git-warp 11.3.1 type-cleanup and sync..."]
    N_git_stunts_git_warp_1410["git-stunts/git-warp#1410: Let git-warp subscribers unsubscribe from the..."]
    N_git_stunts_git_warp_1411["git-stunts/git-warp#1411: Use one live frontier for git-warp transfer p..."]
    N_git_stunts_git_warp_1412["git-stunts/git-warp#1412: Remove the duplicate 15.0.0 heading from the ..."]
    N_git_stunts_git_warp_1413["git-stunts/git-warp#1413: Reconcile git-warp 10.2.0 changelog test totals"]
    N_git_stunts_git_warp_1414["git-stunts/git-warp#1414: Reject invalid listRefs limits consistently a..."]
    N_git_stunts_git_warp_1415["git-stunts/git-warp#1415: Emit only changed shards from incremental ind..."]
    N_git_stunts_git_warp_1416["git-stunts/git-warp#1416: Reject unknown edge directions at the logical..."]
    N_git_stunts_git_warp_1417["git-stunts/git-warp#1417: Validate tombstone collections when construct..."]
    N_git_stunts_git_warp_1418["git-stunts/git-warp#1418: Distinguish thrown values from returned value..."]
    N_git_stunts_git_warp_1419["git-stunts/git-warp#1419: Detect extra live nodes in full logical index..."]
    N_git_stunts_git_warp_1420["git-stunts/git-warp#1420: Verify a start node exists before shortcuttin..."]
    N_git_stunts_git_warp_1421["git-stunts/git-warp#1421: Include discovery work in weighted longest-pa..."]
    N_git_stunts_git_warp_1422["git-stunts/git-warp#1422: Remove empty owner bitmaps during incremental..."]
    N_git_stunts_git_warp_1423["git-stunts/git-warp#1423: Assert indexed query failures are reached bef..."]
    N_git_stunts_git_warp_1424["git-stunts/git-warp#1424: Forward neighbor filters through the async tr..."]
    N_git_stunts_git_warp_1425["git-stunts/git-warp#1425: Assert git-warp’s typed missing-observation r..."]
    N_git_stunts_git_warp_1427["git-stunts/git-warp#1427: Include topology discovery in git-warp reduct..."]
    N_git_stunts_git_warp_1428["git-stunts/git-warp#1428: Honor the internal git-warp transitive closur..."]
    N_git_stunts_git_warp_1429["git-stunts/git-warp#1429: Apply git-warp sync deadlines to direct peer ..."]
    N_git_stunts_git_warp_1430["git-stunts/git-warp#1430: Reconcile git-warp’s 10.4.0 changelog date wi..."]
    N_git_stunts_git_warp_1431["git-stunts/git-warp#1431: Report elapsed time when a git-warp Doctor ch..."]
    N_git_stunts_git_warp_1432["git-stunts/git-warp#1432: Verify metadata ownership after repeated lega..."]
    N_git_stunts_git_warp_1433["git-stunts/git-warp#1433: Check git-warp’s migration boundary across re..."]
    N_git_stunts_git_warp_1434["git-stunts/git-warp#1434: Normalize missing writer refs consistently in..."]
    N_git_stunts_git_warp_1444["git-stunts/git-warp#1444: Does an observer read write the substrate mar..."]
    N_git_stunts_git_warp_1445["git-stunts/git-warp#1445: Can Warp.close() finish while read authorizat..."]
    N_git_stunts_git_warp_146["git-stunts/git-warp#146: Decide whether policy is an architecture layer"]
    N_git_stunts_git_warp_1467["git-stunts/git-warp#1467: Harden OpticObservation dual-failure cleanup ..."]
    N_git_stunts_git_warp_1468["git-stunts/git-warp#1468: Restore restricted structural folds after non..."]
    N_git_stunts_git_warp_1469["git-stunts/git-warp#1469: Reclaim or recover indeterminate retained-rea..."]
    N_git_stunts_git_warp_149["git-stunts/git-warp#149: Checkpoint schema support contract has drifted"]
    N_git_stunts_git_warp_161["git-stunts/git-warp#161: PROTO_roaring-loader-fallback-opacity"]
    N_git_stunts_git_warp_164["git-stunts/git-warp#164: PROTO_wormhole-service-defensive-tail-branches"]
    N_git_stunts_git_warp_171["git-stunts/git-warp#171: Adapter and native bindings living in src/dom..."]
    N_git_stunts_git_warp_175["git-stunts/git-warp#175: Repo maintenance scripts still shell out to r..."]
    N_git_stunts_git_warp_179["git-stunts/git-warp#179: HTTP sync server has no graceful shutdown"]
    N_git_stunts_git_warp_180["git-stunts/git-warp#180: SyncAuthService uses crypto.randomUUID for HM..."]
    N_git_stunts_git_warp_188["git-stunts/git-warp#188: CoordinateFactExport has 11 typedef-only doma..."]
    N_git_stunts_git_warp_190["git-stunts/git-warp#190: Frontier is a typedef alias for Map with 9 fr..."]
    N_git_stunts_git_warp_200["git-stunts/git-warp#200: strandPublicShape.js is a complex identity tr..."]
    N_git_stunts_git_warp_201["git-stunts/git-warp#201: Strand model still lives as a typedef corrido..."]
    N_git_stunts_git_warp_207["git-stunts/git-warp#207: WormholeEdge is a typedef with external seria..."]
    N_git_stunts_git_warp_209["git-stunts/git-warp#209: Always-true null/undefined checks on non-null..."]
    N_git_stunts_git_warp_211["git-stunts/git-warp#211: CheckpointController mixes checkpoint, GC, an..."]
    N_git_stunts_git_warp_212["git-stunts/git-warp#212: ComparisonController contains 4 shadow select..."]
    N_git_stunts_git_warp_215["git-stunts/git-warp#215: CC_dead-exports-182"]
    N_git_stunts_git_warp_223["git-stunts/git-warp#223: CC_joinreducer-coupling-hotspot"]
    N_git_stunts_git_warp_225["git-stunts/git-warp#225: LogicalTraversal is a deprecated facade with ..."]
    N_git_stunts_git_warp_231["git-stunts/git-warp#231: QueryController.hasNode assigned via external..."]
    N_git_stunts_git_warp_233["git-stunts/git-warp#233: 49 silent catch blocks across the codebase"]
    N_git_stunts_git_warp_236["git-stunts/git-warp#236: TrustRecordService has multiple code smells"]
    N_git_stunts_git_warp_237["git-stunts/git-warp#237: PROTO_trust-record-service-unreachable-exhaus..."]
    N_git_stunts_git_warp_238["git-stunts/git-warp#238: git-stunts ecosystem packages are underused"]
    N_git_stunts_git_warp_241["git-stunts/git-warp#241: CborCodec.js exports bare functions, class, a..."]
    N_git_stunts_git_warp_242["git-stunts/git-warp#242: CLI persistence shape leaks plumbing into app..."]
    N_git_stunts_git_warp_243["git-stunts/git-warp#243: CommitPort has 10 methods mixing 4 concerns"]
    N_git_stunts_git_warp_247["git-stunts/git-warp#247: GraphPersistencePort drops ConfigPort capabil..."]
    N_git_stunts_git_warp_262["git-stunts/git-warp#262: DagPathFinding.js (705 LOC) has zero tests an..."]
    N_git_stunts_git_warp_274["git-stunts/git-warp#274: No observability for CRDT conflict resolution..."]
    N_git_stunts_git_warp_276["git-stunts/git-warp#276: QueryBuilder tests exist but still carry lega..."]
    N_git_stunts_git_warp_365["git-stunts/git-warp#365: Test helper overlap — consolidate fixture DSLs"]
    N_git_stunts_git_warp_366["git-stunts/git-warp#366: 20+ test files create incomplete persistence ..."]
    N_git_stunts_git_warp_388["git-stunts/git-warp#388: topologicalSort always materializes full adja..."]
    N_git_stunts_git_warp_390["git-stunts/git-warp#390: Source-change guard for doc-only cycles"]
    N_git_stunts_git_warp_393["git-stunts/git-warp#393: Precommit Sludge Guillotine"]
    N_git_stunts_git_warp_394["git-stunts/git-warp#394: Query Cursor Fuzzer"]
    N_git_stunts_git_warp_399["git-stunts/git-warp#399: Canonical byte nouns for hash and signature b..."]
    N_git_stunts_git_warp_401["git-stunts/git-warp#401: Expand ADVANCED_GUIDE.md with trust and perfo..."]
    N_git_stunts_git_warp_404["git-stunts/git-warp#404: Agent ratchet telemetry — per-commit snapshot..."]
    N_git_stunts_git_warp_406["git-stunts/git-warp#406: User-Supplied Resilience Policies via Alfred"]
    N_git_stunts_git_warp_416["git-stunts/git-warp#416: Dead code cemetery — automated detection"]
    N_git_stunts_git_warp_417["git-stunts/git-warp#417: DX_dead-export-ratchet"]
    N_git_stunts_git_warp_418["git-stunts/git-warp#418: Full discriminated unions for RawOpV2 / Canon..."]
    N_git_stunts_git_warp_419["git-stunts/git-warp#419: Documentation freshness ratchet"]
    N_git_stunts_git_warp_422["git-stunts/git-warp#422: Golden Blob Museum"]
    N_git_stunts_git_warp_424["git-stunts/git-warp#424: Hex Tripwire Test"]
    N_git_stunts_git_warp_425["git-stunts/git-warp#425: CI gate that audits all invariants on every PR"]
    N_git_stunts_git_warp_428["git-stunts/git-warp#428: Mutation testing to find tests that bless bugs"]
    N_git_stunts_git_warp_430["git-stunts/git-warp#430: Op hydration at the CBOR decode boundary"]
    N_git_stunts_git_warp_439["git-stunts/git-warp#439: ESLint rule for vacuous test assertions"]
    N_git_stunts_git_warp_440["git-stunts/git-warp#440: Test oracle invariants — assert what MUST be ..."]
    N_git_stunts_git_warp_444["git-stunts/git-warp#444: Doc-as-test pipeline: run code snippets from ..."]
    N_git_stunts_git_warp_450["git-stunts/git-warp#450: Use @git-stunts/vault for trust signing keys"]
    N_git_stunts_git_warp_451["git-stunts/git-warp#451: CI alert when change-coupling score increases"]
    N_git_stunts_git_warp_452["git-stunts/git-warp#452: Switch encrypted stores to fixed chunking"]
    N_git_stunts_git_warp_453["git-stunts/git-warp#453: Lazy adapter construction for cold-start opti..."]
    N_git_stunts_git_warp_455["git-stunts/git-warp#455: Native vs WASM Roaring Benchmark Pack"]
    N_git_stunts_git_warp_460["git-stunts/git-warp#460: Aperture-relative merge"]
    N_git_stunts_git_warp_463["git-stunts/git-warp#463: Capability-based security via TypeScript narr..."]
    N_git_stunts_git_warp_465["git-stunts/git-warp#465: PROTO_change-coupling-breaker"]
    N_git_stunts_git_warp_466["git-stunts/git-warp#466: Common-basis braid explainer"]
    N_git_stunts_git_warp_467["git-stunts/git-warp#467: Conflict distance"]
    N_git_stunts_git_warp_468["git-stunts/git-warp#468: Align BTR shells with Continuum receipt families"]
    N_git_stunts_git_warp_472["git-stunts/git-warp#472: Incremental History Backfill for Git Mirror U..."]
    N_git_stunts_git_warp_475["git-stunts/git-warp#475: Plan → Validate → Execute → Observe pipeline"]
    N_git_stunts_git_warp_477["git-stunts/git-warp#477: WARP provenance layer for safe-context"]
    N_git_stunts_git_warp_478["git-stunts/git-warp#478: Safe path-map materialization pattern"]
    N_git_stunts_git_warp_483["git-stunts/git-warp#483: WarpRuntime.open() as a Builder pattern"]
    N_git_stunts_git_warp_485["git-stunts/git-warp#485: Writer-isolated bisect mode"]
    N_git_stunts_git_warp_486["git-stunts/git-warp#486: Merge geometry open questions"]
    N_git_stunts_git_warp_487["git-stunts/git-warp#487: Content-addressed witnesses in git-cas"]
    N_git_stunts_git_warp_488["git-stunts/git-warp#488: Per-writer key envelope encryption (KEK wrapp..."]
    N_git_stunts_git_warp_528["git-stunts/git-warp#528: Remove per-artifact ports + defaultCodec"]
    N_git_stunts_git_warp_578["git-stunts/git-warp#578: COOL: generate first-use docs guards from the..."]
    N_git_stunts_git_warp_601["git-stunts/git-warp#601: COOL IDEA: repository inventory witness command"]
    N_git_stunts_git_warp_602["git-stunts/git-warp#602: COOL IDEA: batch PR witness dashboard"]
    N_git_stunts_git_warp_603["git-stunts/git-warp#603: COOL IDEA: issue completion scanner"]
    N_git_stunts_git_warp_619["git-stunts/git-warp#619: Generate an issue triage report for bad-code ..."]
    N_git_stunts_git_warp_625["git-stunts/git-warp#625: Decide native vs translated continuum.debug.h..."]
    N_git_stunts_git_warp_668["git-stunts/git-warp#668: Refactor strand tests off the private-member ..."]
    N_git_stunts_git_warp_671["git-stunts/git-warp#671: Remove stale source comments that cite retire..."]
    N_git_stunts_git_warp_690["git-stunts/git-warp#690: COOL IDEA: generate post-release retrospectiv..."]
    N_git_stunts_git_warp_691["git-stunts/git-warp#691: COOL IDEA: validate the release state machine"]
    N_git_stunts_git_warp_704["git-stunts/git-warp#704: Follow-on generated codec pilot: checkpoint f..."]
    N_git_stunts_git_warp_707["git-stunts/git-warp#707: cool-ideas: Stigmergic hint pre-warm cache fo..."]
    N_git_stunts_git_warp_812["git-stunts/git-warp#812: Reuse an explicitly verified migration rehearsal"]
    N_git_stunts_git_warp_828["git-stunts/git-warp#828: COOL IDEA™: publish a reusable Wesley target ..."]
    N_git_stunts_git_warp_841["git-stunts/git-warp#841: COOL IDEA™: extend machine-local path hygiene..."]
    N_git_stunts_git_warp_856["git-stunts/git-warp#856: BAD CODE™: make the formatter contract match ..."]
    N_git_stunts_git_warp_861["git-stunts/git-warp#861: BAD CODE™: retire the shell-based JSR npm pub..."]
    N_git_stunts_git_warp_896["git-stunts/git-warp#896: JoinReducerSession exceeds the 500-line sourc..."]
    N_git_stunts_git_warp_974["git-stunts/git-warp#974: Reduce small-write process and storage overhe..."]
    N_git_stunts_git_warp_982["git-stunts/git-warp#982: Remove duplicate schema-library majors from t..."]
    N_git_stunts_git_warp_983["git-stunts/git-warp#983: Keep TUI dependencies outside the default lib..."]
    N_git_stunts_git_warp_999["git-stunts/git-warp#999: Define safe Git transfer for strand, intent, ..."]
  end
  subgraph Wave1["Wave 1"]
    N_git_stunts_git_warp_1479["git-stunts/git-warp#1479: feat(cone): add immutable frontier-relative d..."]
    N_git_stunts_git_warp_569["git-stunts/git-warp#569: Merge runtime noun family"]
    N_git_stunts_plumbing_73["git-stunts/plumbing#73: scripts/check-upgrade-4.js reports a consumer..."]
    N_git_stunts_git_warp_1336["git-stunts/git-warp#1336: Answer past-basis reads and TemporalQuery alw..."]
    N_git_stunts_plumbing_64["git-stunts/plumbing#64: Document every exported error class in docs/E..."]
    N_git_stunts_git_warp_405["git-stunts/git-warp#405: Auto-generate the SSTS scorecard from git diff"]
    N_git_stunts_git_warp_516["git-stunts/git-warp#516: Extract warp-kernel as a real published works..."]
    N_git_stunts_git_warp_1025["git-stunts/git-warp#1025: feat(storage): fence every publication on the..."]
    N_git_stunts_git_warp_1339["git-stunts/git-warp#1339: A cone write records the versions it read, no..."]
    N_git_stunts_git_warp_1392["git-stunts/git-warp#1392: Reconcile git-warp #65 Inspector findings fro..."]
    N_git_stunts_git_warp_1408["git-stunts/git-warp#1408: Scope git-warp type policy checks to actual t..."]
    N_git_stunts_git_warp_363["git-stunts/git-warp#363: SyncController tests mock 3 modules — test on..."]
    N_git_stunts_git_warp_395["git-stunts/git-warp#395: Query Hologram Explain Plan"]
    N_git_stunts_git_warp_397["git-stunts/git-warp#397: Sludge Score Dashboard"]
    N_git_stunts_git_warp_415["git-stunts/git-warp#415: Cross-path equivalence as a general testing p..."]
    N_git_stunts_git_warp_431["git-stunts/git-warp#431: satisfies-based port validation for plain-obj..."]
    N_git_stunts_git_warp_433["git-stunts/git-warp#433: requireCapabilities as a universal adapter wi..."]
    N_git_stunts_git_warp_445["git-stunts/git-warp#445: Error code registry as importable constants"]
  end
  subgraph Wave2["Wave 2"]
    N_git_stunts_git_warp_1480["git-stunts/git-warp#1480: feat(cone): separate historical verification ..."]
    N_git_stunts_git_warp_1481["git-stunts/git-warp#1481: feat(cone): split CausalClosureWitness from E..."]
    N_git_stunts_plumbing_74["git-stunts/plumbing#74: UPGRADING.md guides a 3.x consumer to 4.0.0"]
    N_git_stunts_git_warp_462["git-stunts/git-warp#462: Canonicalization optics"]
    N_git_stunts_git_warp_438["git-stunts/git-warp#438: Systems-Style Scorecard as pre-commit hook"]
    N_git_stunts_git_warp_515["git-stunts/git-warp#515: Extract warp-adapters as a real published wor..."]
    N_git_stunts_git_warp_571["git-stunts/git-warp#571: Wesley merge contracts"]
  end
  subgraph Wave3["Wave 3"]
    N_git_stunts_git_warp_1482["git-stunts/git-warp#1482: feat(cone): add DerivationSupportAssessment s..."]
    N_git_stunts_plumbing_75["git-stunts/plumbing#75: publish @git-stunts/plumbing 4.0.0 as latest"]
  end
  subgraph Wave4["Wave 4"]
    N_git_stunts_git_warp_1483["git-stunts/git-warp#1483: feat(cone): add bounded incremental coverage ..."]
  end
  subgraph Wave5["Wave 5"]
    N_git_stunts_git_warp_1484["git-stunts/git-warp#1484: feat(read): integrate frontier-relative deriv..."]
  end
  subgraph Wave6["Wave 6"]
    N_git_stunts_git_warp_1132["git-stunts/git-warp#1132: fix(crdt): refuse an add whose dot names a wr..."]
  end
  subgraph Wave7["Wave 7"]
    N_git_stunts_git_warp_1347["git-stunts/git-warp#1347: Recursively bounded selection directory: no r..."]
  end
  subgraph Wave8["Wave 8"]
    N_git_stunts_git_warp_1293["git-stunts/git-warp#1293: S3: index property and attachment presence in..."]
  end
  subgraph Wave9["Wave 9"]
    N_git_stunts_git_warp_816["git-stunts/git-warp#816: Remix Roaring indexes as the retained-state s..."]
  end
  subgraph Wave10["Wave 10"]
    N_git_stunts_git_warp_817["git-stunts/git-warp#817: Stream causal reduction and replace state has..."]
    N_git_stunts_git_warp_820["git-stunts/git-warp#820: Traverse recursive WARP graphs with cycle-saf..."]
    N_git_stunts_git_warp_1286["git-stunts/git-warp#1286: feat(index): declared property values as valu..."]
  end
  subgraph Wave11["Wave 11"]
    N_git_stunts_git_warp_1052["git-stunts/git-warp#1052: feat(api): observer-bound Optic reads establi..."]
    N_git_stunts_git_warp_822["git-stunts/git-warp#822: Migrate retained substrates directly into ind..."]
    N_git_stunts_git_warp_917["git-stunts/git-warp#917: Stream public bulk intents through bounded at..."]
    N_git_stunts_git_warp_186["git-stunts/git-warp#186: Materialization snapshotting is off by default"]
    N_git_stunts_git_warp_454["git-stunts/git-warp#454: Materialization budget — O(P) with a ceiling"]
    N_git_stunts_git_warp_458["git-stunts/git-warp#458: Streaming materialization with progressive state"]
  end
  subgraph Wave12["Wave 12"]
    N_git_stunts_git_warp_1053["git-stunts/git-warp#1053: feat(api): receipt-derived observation Coordi..."]
    N_git_stunts_git_warp_1455["git-stunts/git-warp#1455: Return complete bounded NodeSnapshot values f..."]
    N_git_stunts_git_warp_1057["git-stunts/git-warp#1057: feat(cli): rewrite doctor and repair as opera..."]
    N_git_stunts_git_warp_1457["git-stunts/git-warp#1457: Scan live nodes by ID prefix through warp.nod..."]
    N_git_stunts_git_warp_248["git-stunts/git-warp#248: `_materializeGraph()` survives the v17 readin..."]
    N_git_stunts_git_warp_473["git-stunts/git-warp#473: Materialization-free provenance readings"]
    N_git_stunts_git_warp_1073["git-stunts/git-warp#1073: fix(api): make `derived` honest across processes"]
    N_git_stunts_git_warp_1099["git-stunts/git-warp#1099: test(bench): land the cone-showcase witness o..."]
    N_git_stunts_git_warp_1264["git-stunts/git-warp#1264: feat(testing)!: RuntimeHarness.runtime expose..."]
    N_git_stunts_git_warp_1265["git-stunts/git-warp#1265: feat(diagnostics)!: retarget /diagnostics rea..."]
    N_git_stunts_git_warp_1035["git-stunts/git-warp#1035: Checkpoint-tail reads rescan the tail for eve..."]
    N_git_stunts_git_warp_1036["git-stunts/git-warp#1036: Per-Observation basis cost grows with graph s..."]
    N_git_stunts_git_warp_1038["git-stunts/git-warp#1038: Observation on a lane with no writer refs thr..."]
    N_git_stunts_git_warp_1277["git-stunts/git-warp#1277: feat(api): Optic edgeProperty question after ..."]
    N_git_stunts_git_warp_955["git-stunts/git-warp#955: Configure and prove routine selected-lane Git..."]
    N_git_stunts_git_warp_976["git-stunts/git-warp#976: Preserve typed obstruction causes through pub..."]
    N_git_stunts_git_warp_980["git-stunts/git-warp#980: Allow validated domain decoder results in pub..."]
  end
  subgraph Wave13["Wave 13"]
    N_git_stunts_git_warp_1458["git-stunts/git-warp#1458: Expose race-free transition Coordinates on Re..."]
    N_git_stunts_git_warp_1456["git-stunts/git-warp#1456: Expose property Plurality evidence on node sn..."]
    N_git_stunts_git_warp_567["git-stunts/git-warp#567: Strand Collapse Optic For Causal Slicing"]
    N_git_stunts_git_warp_1337["git-stunts/git-warp#1337: No production code creates a whole-state chec..."]
    N_git_stunts_git_warp_1278["git-stunts/git-warp#1278: feat(api): read-to-write knowledge feed repor..."]
    N_git_stunts_git_warp_139["git-stunts/git-warp#139: Doctor: Property-Based Fuzz Test"]
    N_git_stunts_git_warp_421["git-stunts/git-warp#421: `git warp explain` — trace a value's admissio..."]
    N_git_stunts_git_warp_489["git-stunts/git-warp#489: `git warp certify` — property certificates as..."]
    N_git_stunts_git_warp_566["git-stunts/git-warp#566: Align Playback-Head And TTD Consumers After R..."]
    N_git_stunts_git_warp_854["git-stunts/git-warp#854: Expose restart-stable occurrence relation rea..."]
    N_git_stunts_git_warp_968["git-stunts/git-warp#968: Fork a new Strand Lane from an existing Stran..."]
    N_git_stunts_git_warp_969["git-stunts/git-warp#969: Preserve the author identity of Strand overla..."]
    N_git_stunts_git_warp_970["git-stunts/git-warp#970: Prepare lawful Strand settlement after the ta..."]
    N_git_stunts_git_warp_973["git-stunts/git-warp#973: Read entity support slices without prior whol..."]
  end
  subgraph Wave14["Wave 14"]
    N_git_stunts_git_warp_814["git-stunts/git-warp#814: Eliminate production full-state materializati..."]
    N_git_stunts_git_warp_1459["git-stunts/git-warp#1459: Pin historical Coordinates across retention-r..."]
    N_git_stunts_git_warp_1460["git-stunts/git-warp#1460: Commit declarative Intent batches through war..."]
    N_git_stunts_git_warp_568["git-stunts/git-warp#568: Local site object for neighborhoods"]
    N_git_stunts_git_warp_1464["git-stunts/git-warp#1464: Compute bounded node property diffs between t..."]
    N_git_stunts_git_warp_1465["git-stunts/git-warp#1465: Explain causal property provenance through .p..."]
  end
  subgraph Wave15["Wave 15"]
    N_git_stunts_git_warp_1461["git-stunts/git-warp#1461: Narrow the package root to five runtime nouns..."]
    N_git_stunts_git_warp_1462["git-stunts/git-warp#1462: Verify 100,000-commit retention-ring turnover..."]
    N_git_stunts_git_warp_570["git-stunts/git-warp#570: Implement collapseBraid() per runtime spec"]
    N_git_stunts_git_warp_1034["git-stunts/git-warp#1034: Second checkpoint fails with E_CBOR_DECODE_BO..."]
    N_git_stunts_git_warp_459["git-stunts/git-warp#459: Agent-first merge surfaces"]
    N_git_stunts_git_warp_823["git-stunts/git-warp#823: Prove bounded memory across global jobs, atta..."]
  end
  subgraph Wave16["Wave 16"]
    N_git_stunts_git_warp_1463["git-stunts/git-warp#1463: Enforce packed-artifact execution of all ten ..."]
    N_git_stunts_git_warp_402["git-stunts/git-warp#402: Advanced multi-writer workflow documentation"]
    N_git_stunts_git_warp_481["git-stunts/git-warp#481: Unmerge as first-class"]
  end
  subgraph Wave17["Wave 17"]
    N_git_stunts_git_warp_1055["git-stunts/git-warp#1055: docs: optic-only newcomer path, Rust-free sca..."]
    N_git_stunts_git_warp_1253["git-stunts/git-warp#1253: Release v21.0.0: tracking issue and release c..."]
  end
  N_git_stunts_git_warp_1478 --> N_git_stunts_git_warp_1479
  N_git_stunts_plumbing_70 --> N_git_stunts_plumbing_64
  N_git_stunts_plumbing_70 --> N_git_stunts_plumbing_73
  N_git_stunts_plumbing_46 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_48 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_88 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_89 --> N_git_stunts_plumbing_75
  N_git_stunts_git_warp_484 --> N_git_stunts_git_warp_567
  N_git_stunts_git_warp_484 --> N_git_stunts_git_warp_569
  N_git_stunts_git_warp_1334 --> N_git_stunts_git_warp_1336
  N_git_stunts_git_warp_1334 --> N_git_stunts_git_warp_1339
  N_git_stunts_git_warp_1334 --> N_git_stunts_git_warp_1465
  N_git_stunts_git_warp_1320 --> N_git_stunts_git_warp_1462
  N_git_stunts_git_warp_821 --> N_git_stunts_git_warp_822
  N_git_stunts_plumbing_93 --> N_git_stunts_plumbing_74
  N_git_stunts_git_warp_437 --> N_git_stunts_git_warp_397
  N_git_stunts_git_warp_437 --> N_git_stunts_git_warp_405
  N_git_stunts_git_warp_1437 --> N_git_stunts_git_warp_1463
  N_git_stunts_git_warp_441 --> N_git_stunts_git_warp_405
  N_git_stunts_git_warp_517 --> N_git_stunts_git_warp_516
  N_git_stunts_plumbing_95 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_96 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_97 --> N_git_stunts_plumbing_75
  N_git_stunts_plumbing_98 --> N_git_stunts_plumbing_75
  N_git_stunts_git_warp_464 --> N_git_stunts_git_warp_431
  N_git_stunts_git_warp_464 --> N_git_stunts_git_warp_433
  N_git_stunts_git_cas_144 --> N_git_stunts_git_warp_1253
  N_git_stunts_git_cas_179 --> N_git_stunts_git_warp_1025
  N_git_stunts_git_warp_1041 --> N_git_stunts_git_warp_1055
  N_git_stunts_git_warp_1271 --> N_git_stunts_git_warp_1408
  N_git_stunts_git_warp_1389 --> N_git_stunts_git_warp_1392
  N_git_stunts_git_warp_265 --> N_git_stunts_git_warp_445
  N_git_stunts_git_warp_391 --> N_git_stunts_git_warp_397
  N_git_stunts_git_warp_392 --> N_git_stunts_git_warp_395
  N_git_stunts_git_warp_414 --> N_git_stunts_git_warp_363
  N_git_stunts_git_warp_684 --> N_git_stunts_git_warp_415
  N_git_stunts_git_warp_1479 --> N_git_stunts_git_warp_1480
  N_git_stunts_git_warp_1479 --> N_git_stunts_git_warp_1481
  N_git_stunts_git_warp_569 --> N_git_stunts_git_warp_462
  N_git_stunts_git_warp_569 --> N_git_stunts_git_warp_570
  N_git_stunts_git_warp_569 --> N_git_stunts_git_warp_571
  N_git_stunts_plumbing_73 --> N_git_stunts_plumbing_74
  N_git_stunts_git_warp_1336 --> N_git_stunts_git_warp_814
  N_git_stunts_plumbing_64 --> N_git_stunts_plumbing_75
  N_git_stunts_git_warp_405 --> N_git_stunts_git_warp_438
  N_git_stunts_git_warp_516 --> N_git_stunts_git_warp_515
  N_git_stunts_git_warp_1480 --> N_git_stunts_git_warp_1482
  N_git_stunts_git_warp_1481 --> N_git_stunts_git_warp_1482
  N_git_stunts_plumbing_74 --> N_git_stunts_plumbing_75
  N_git_stunts_git_warp_462 --> N_git_stunts_git_warp_459
  N_git_stunts_git_warp_1482 --> N_git_stunts_git_warp_1483
  N_git_stunts_plumbing_75 --> N_git_stunts_git_warp_1253
  N_git_stunts_git_warp_1483 --> N_git_stunts_git_warp_1484
  N_git_stunts_git_warp_1484 --> N_git_stunts_git_warp_1132
  N_git_stunts_git_warp_1132 --> N_git_stunts_git_warp_1347
  N_git_stunts_git_warp_1347 --> N_git_stunts_git_warp_1293
  N_git_stunts_git_warp_1293 --> N_git_stunts_git_warp_816
  N_git_stunts_git_warp_816 --> N_git_stunts_git_warp_1286
  N_git_stunts_git_warp_816 --> N_git_stunts_git_warp_817
  N_git_stunts_git_warp_816 --> N_git_stunts_git_warp_820
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_1052
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_186
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_454
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_458
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_822
  N_git_stunts_git_warp_817 --> N_git_stunts_git_warp_917
  N_git_stunts_git_warp_820 --> N_git_stunts_git_warp_822
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1035
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1036
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1038
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1053
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1057
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1073
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1099
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1264
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1265
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1277
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1455
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_1457
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_248
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_473
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_955
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_976
  N_git_stunts_git_warp_1052 --> N_git_stunts_git_warp_980
  N_git_stunts_git_warp_822 --> N_git_stunts_git_warp_814
  N_git_stunts_git_warp_917 --> N_git_stunts_git_warp_823
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_1458
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_489
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_566
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_567
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_854
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_968
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_969
  N_git_stunts_git_warp_1053 --> N_git_stunts_git_warp_970
  N_git_stunts_git_warp_1455 --> N_git_stunts_git_warp_1456
  N_git_stunts_git_warp_1057 --> N_git_stunts_git_warp_1337
  N_git_stunts_git_warp_1057 --> N_git_stunts_git_warp_139
  N_git_stunts_git_warp_1457 --> N_git_stunts_git_warp_1461
  N_git_stunts_git_warp_248 --> N_git_stunts_git_warp_1337
  N_git_stunts_git_warp_473 --> N_git_stunts_git_warp_421
  N_git_stunts_git_warp_473 --> N_git_stunts_git_warp_973
  N_git_stunts_git_warp_1073 --> N_git_stunts_git_warp_1278
  N_git_stunts_git_warp_1099 --> N_git_stunts_git_warp_1055
  N_git_stunts_git_warp_1264 --> N_git_stunts_git_warp_1253
  N_git_stunts_git_warp_1265 --> N_git_stunts_git_warp_1253
  N_git_stunts_git_warp_1458 --> N_git_stunts_git_warp_1459
  N_git_stunts_git_warp_1458 --> N_git_stunts_git_warp_1460
  N_git_stunts_git_warp_1458 --> N_git_stunts_git_warp_1464
  N_git_stunts_git_warp_1456 --> N_git_stunts_git_warp_1461
  N_git_stunts_git_warp_1456 --> N_git_stunts_git_warp_1465
  N_git_stunts_git_warp_567 --> N_git_stunts_git_warp_568
  N_git_stunts_git_warp_1337 --> N_git_stunts_git_warp_814
  N_git_stunts_git_warp_814 --> N_git_stunts_git_warp_1034
  N_git_stunts_git_warp_814 --> N_git_stunts_git_warp_823
  N_git_stunts_git_warp_1459 --> N_git_stunts_git_warp_1461
  N_git_stunts_git_warp_1459 --> N_git_stunts_git_warp_1462
  N_git_stunts_git_warp_1460 --> N_git_stunts_git_warp_1461
  N_git_stunts_git_warp_568 --> N_git_stunts_git_warp_459
  N_git_stunts_git_warp_568 --> N_git_stunts_git_warp_570
  N_git_stunts_git_warp_1461 --> N_git_stunts_git_warp_1463
  N_git_stunts_git_warp_1462 --> N_git_stunts_git_warp_1463
  N_git_stunts_git_warp_570 --> N_git_stunts_git_warp_402
  N_git_stunts_git_warp_570 --> N_git_stunts_git_warp_481
  N_git_stunts_git_warp_1463 --> N_git_stunts_git_warp_1055
  N_git_stunts_git_warp_1463 --> N_git_stunts_git_warp_1253
```

## Prerequisite Edge Accounting

| Blocker | Blocked | Evidence |
| --- | --- | --- |
| git-stunts/git-cas#144 | git-stunts/git-warp#1253 | frontmatter: git-stunts/git-warp#1253 .blocked_by git-stunts/git-cas#144 |
| git-stunts/git-cas#179 | git-stunts/git-warp#1025 | frontmatter: git-stunts/git-warp#1025 .blocked_by git-stunts/git-cas#179 |
| git-stunts/git-warp#1041 | git-stunts/git-warp#1055 | frontmatter: git-stunts/git-warp#1055 .blocked_by git-stunts/git-warp#1041 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1035 | frontmatter: git-stunts/git-warp#1035 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1036 | frontmatter: git-stunts/git-warp#1036 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1038 | frontmatter: git-stunts/git-warp#1038 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1053 | frontmatter: git-stunts/git-warp#1053 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1057 | frontmatter: git-stunts/git-warp#1057 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1073 | frontmatter: git-stunts/git-warp#1073 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1099 | frontmatter: git-stunts/git-warp#1099 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1264 | frontmatter: git-stunts/git-warp#1264 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1265 | frontmatter: git-stunts/git-warp#1265 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1277 | frontmatter: git-stunts/git-warp#1277 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1455 | frontmatter: git-stunts/git-warp#1455 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#1457 | frontmatter: git-stunts/git-warp#1457 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#248 | frontmatter: git-stunts/git-warp#248 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#473 | frontmatter: git-stunts/git-warp#473 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#955 | frontmatter: git-stunts/git-warp#955 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#976 | frontmatter: git-stunts/git-warp#976 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1052 | git-stunts/git-warp#980 | frontmatter: git-stunts/git-warp#980 .blocked_by git-stunts/git-warp#1052 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#1458 | frontmatter: git-stunts/git-warp#1458 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#489 | frontmatter: git-stunts/git-warp#489 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#566 | frontmatter: git-stunts/git-warp#566 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#567 | frontmatter: git-stunts/git-warp#567 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#854 | frontmatter: git-stunts/git-warp#854 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#968 | frontmatter: git-stunts/git-warp#968 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#969 | frontmatter: git-stunts/git-warp#969 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1053 | git-stunts/git-warp#970 | frontmatter: git-stunts/git-warp#970 .blocked_by git-stunts/git-warp#1053 |
| git-stunts/git-warp#1057 | git-stunts/git-warp#1337 | frontmatter: git-stunts/git-warp#1337 .blocked_by git-stunts/git-warp#1057 |
| git-stunts/git-warp#1057 | git-stunts/git-warp#139 | frontmatter: git-stunts/git-warp#139 .blocked_by git-stunts/git-warp#1057 |
| git-stunts/git-warp#1073 | git-stunts/git-warp#1278 | frontmatter: git-stunts/git-warp#1278 .blocked_by git-stunts/git-warp#1073 |
| git-stunts/git-warp#1099 | git-stunts/git-warp#1055 | frontmatter: git-stunts/git-warp#1055 .blocked_by git-stunts/git-warp#1099 |
| git-stunts/git-warp#1132 | git-stunts/git-warp#1347 | frontmatter: git-stunts/git-warp#1347 .blocked_by git-stunts/git-warp#1132 |
| git-stunts/git-warp#1264 | git-stunts/git-warp#1253 | frontmatter: git-stunts/git-warp#1253 .blocked_by git-stunts/git-warp#1264 |
| git-stunts/git-warp#1265 | git-stunts/git-warp#1253 | frontmatter: git-stunts/git-warp#1253 .blocked_by git-stunts/git-warp#1265 |
| git-stunts/git-warp#1271 | git-stunts/git-warp#1408 | frontmatter: git-stunts/git-warp#1408 .blocked_by git-stunts/git-warp#1271 |
| git-stunts/git-warp#1293 | git-stunts/git-warp#816 | frontmatter: git-stunts/git-warp#816 .blocked_by git-stunts/git-warp#1293 |
| git-stunts/git-warp#1320 | git-stunts/git-warp#1462 | frontmatter: git-stunts/git-warp#1462 .blocked_by git-stunts/git-warp#1320 |
| git-stunts/git-warp#1334 | git-stunts/git-warp#1336 | frontmatter: git-stunts/git-warp#1336 .blocked_by git-stunts/git-warp#1334 |
| git-stunts/git-warp#1334 | git-stunts/git-warp#1339 | frontmatter: git-stunts/git-warp#1339 .blocked_by git-stunts/git-warp#1334 |
| git-stunts/git-warp#1334 | git-stunts/git-warp#1465 | frontmatter: git-stunts/git-warp#1465 .blocked_by git-stunts/git-warp#1334 |
| git-stunts/git-warp#1336 | git-stunts/git-warp#814 | frontmatter: git-stunts/git-warp#814 .blocked_by git-stunts/git-warp#1336 |
| git-stunts/git-warp#1337 | git-stunts/git-warp#814 | frontmatter: git-stunts/git-warp#814 .blocked_by git-stunts/git-warp#1337 |
| git-stunts/git-warp#1347 | git-stunts/git-warp#1293 | frontmatter: git-stunts/git-warp#1293 .blocked_by git-stunts/git-warp#1347 |
| git-stunts/git-warp#1389 | git-stunts/git-warp#1392 | frontmatter: git-stunts/git-warp#1392 .blocked_by git-stunts/git-warp#1389 |
| git-stunts/git-warp#1437 | git-stunts/git-warp#1463 | frontmatter: git-stunts/git-warp#1463 .blocked_by git-stunts/git-warp#1437 |
| git-stunts/git-warp#1455 | git-stunts/git-warp#1456 | frontmatter: git-stunts/git-warp#1456 .blocked_by git-stunts/git-warp#1455 |
| git-stunts/git-warp#1456 | git-stunts/git-warp#1461 | frontmatter: git-stunts/git-warp#1461 .blocked_by git-stunts/git-warp#1456 |
| git-stunts/git-warp#1456 | git-stunts/git-warp#1465 | frontmatter: git-stunts/git-warp#1465 .blocked_by git-stunts/git-warp#1456 |
| git-stunts/git-warp#1457 | git-stunts/git-warp#1461 | frontmatter: git-stunts/git-warp#1461 .blocked_by git-stunts/git-warp#1457 |
| git-stunts/git-warp#1458 | git-stunts/git-warp#1459 | frontmatter: git-stunts/git-warp#1459 .blocked_by git-stunts/git-warp#1458 |
| git-stunts/git-warp#1458 | git-stunts/git-warp#1460 | frontmatter: git-stunts/git-warp#1460 .blocked_by git-stunts/git-warp#1458 |
| git-stunts/git-warp#1458 | git-stunts/git-warp#1464 | frontmatter: git-stunts/git-warp#1464 .blocked_by git-stunts/git-warp#1458 |
| git-stunts/git-warp#1459 | git-stunts/git-warp#1461 | frontmatter: git-stunts/git-warp#1461 .blocked_by git-stunts/git-warp#1459 |
| git-stunts/git-warp#1459 | git-stunts/git-warp#1462 | frontmatter: git-stunts/git-warp#1462 .blocked_by git-stunts/git-warp#1459 |
| git-stunts/git-warp#1460 | git-stunts/git-warp#1461 | frontmatter: git-stunts/git-warp#1461 .blocked_by git-stunts/git-warp#1460 |
| git-stunts/git-warp#1461 | git-stunts/git-warp#1463 | frontmatter: git-stunts/git-warp#1463 .blocked_by git-stunts/git-warp#1461 |
| git-stunts/git-warp#1462 | git-stunts/git-warp#1463 | frontmatter: git-stunts/git-warp#1463 .blocked_by git-stunts/git-warp#1462 |
| git-stunts/git-warp#1463 | git-stunts/git-warp#1055 | frontmatter: git-stunts/git-warp#1055 .blocked_by git-stunts/git-warp#1463 |
| git-stunts/git-warp#1463 | git-stunts/git-warp#1253 | frontmatter: git-stunts/git-warp#1253 .blocked_by git-stunts/git-warp#1463 |
| git-stunts/git-warp#1478 | git-stunts/git-warp#1479 | frontmatter: git-stunts/git-warp#1479 .blocked_by git-stunts/git-warp#1478 |
| git-stunts/git-warp#1479 | git-stunts/git-warp#1480 | frontmatter: git-stunts/git-warp#1480 .blocked_by git-stunts/git-warp#1479 |
| git-stunts/git-warp#1479 | git-stunts/git-warp#1481 | frontmatter: git-stunts/git-warp#1481 .blocked_by git-stunts/git-warp#1479 |
| git-stunts/git-warp#1480 | git-stunts/git-warp#1482 | frontmatter: git-stunts/git-warp#1482 .blocked_by git-stunts/git-warp#1480 |
| git-stunts/git-warp#1481 | git-stunts/git-warp#1482 | frontmatter: git-stunts/git-warp#1482 .blocked_by git-stunts/git-warp#1481 |
| git-stunts/git-warp#1482 | git-stunts/git-warp#1483 | frontmatter: git-stunts/git-warp#1483 .blocked_by git-stunts/git-warp#1482 |
| git-stunts/git-warp#1483 | git-stunts/git-warp#1484 | frontmatter: git-stunts/git-warp#1484 .blocked_by git-stunts/git-warp#1483 |
| git-stunts/git-warp#1484 | git-stunts/git-warp#1132 | frontmatter: git-stunts/git-warp#1132 .blocked_by git-stunts/git-warp#1484 |
| git-stunts/git-warp#248 | git-stunts/git-warp#1337 | frontmatter: git-stunts/git-warp#1337 .blocked_by git-stunts/git-warp#248 |
| git-stunts/git-warp#265 | git-stunts/git-warp#445 | frontmatter: git-stunts/git-warp#445 .blocked_by git-stunts/git-warp#265 |
| git-stunts/git-warp#391 | git-stunts/git-warp#397 | frontmatter: git-stunts/git-warp#397 .blocked_by git-stunts/git-warp#391 |
| git-stunts/git-warp#392 | git-stunts/git-warp#395 | frontmatter: git-stunts/git-warp#395 .blocked_by git-stunts/git-warp#392 |
| git-stunts/git-warp#405 | git-stunts/git-warp#438 | frontmatter: git-stunts/git-warp#438 .blocked_by git-stunts/git-warp#405 |
| git-stunts/git-warp#414 | git-stunts/git-warp#363 | frontmatter: git-stunts/git-warp#363 .blocked_by git-stunts/git-warp#414 |
| git-stunts/git-warp#437 | git-stunts/git-warp#397 | frontmatter: git-stunts/git-warp#397 .blocked_by git-stunts/git-warp#437 |
| git-stunts/git-warp#437 | git-stunts/git-warp#405 | frontmatter: git-stunts/git-warp#405 .blocked_by git-stunts/git-warp#437 |
| git-stunts/git-warp#441 | git-stunts/git-warp#405 | frontmatter: git-stunts/git-warp#405 .blocked_by git-stunts/git-warp#441 |
| git-stunts/git-warp#462 | git-stunts/git-warp#459 | frontmatter: git-stunts/git-warp#459 .blocked_by git-stunts/git-warp#462 |
| git-stunts/git-warp#464 | git-stunts/git-warp#431 | frontmatter: git-stunts/git-warp#431 .blocked_by git-stunts/git-warp#464 |
| git-stunts/git-warp#464 | git-stunts/git-warp#433 | frontmatter: git-stunts/git-warp#433 .blocked_by git-stunts/git-warp#464 |
| git-stunts/git-warp#473 | git-stunts/git-warp#421 | frontmatter: git-stunts/git-warp#421 .blocked_by git-stunts/git-warp#473 |
| git-stunts/git-warp#473 | git-stunts/git-warp#973 | frontmatter: git-stunts/git-warp#973 .blocked_by git-stunts/git-warp#473 |
| git-stunts/git-warp#484 | git-stunts/git-warp#567 | frontmatter: git-stunts/git-warp#567 .blocked_by git-stunts/git-warp#484 |
| git-stunts/git-warp#484 | git-stunts/git-warp#569 | frontmatter: git-stunts/git-warp#569 .blocked_by git-stunts/git-warp#484 |
| git-stunts/git-warp#516 | git-stunts/git-warp#515 | frontmatter: git-stunts/git-warp#515 .blocked_by git-stunts/git-warp#516 |
| git-stunts/git-warp#517 | git-stunts/git-warp#516 | frontmatter: git-stunts/git-warp#516 .blocked_by git-stunts/git-warp#517 |
| git-stunts/git-warp#567 | git-stunts/git-warp#568 | frontmatter: git-stunts/git-warp#568 .blocked_by git-stunts/git-warp#567 |
| git-stunts/git-warp#568 | git-stunts/git-warp#459 | frontmatter: git-stunts/git-warp#459 .blocked_by git-stunts/git-warp#568 |
| git-stunts/git-warp#568 | git-stunts/git-warp#570 | frontmatter: git-stunts/git-warp#570 .blocked_by git-stunts/git-warp#568 |
| git-stunts/git-warp#569 | git-stunts/git-warp#462 | frontmatter: git-stunts/git-warp#462 .blocked_by git-stunts/git-warp#569 |
| git-stunts/git-warp#569 | git-stunts/git-warp#570 | frontmatter: git-stunts/git-warp#570 .blocked_by git-stunts/git-warp#569 |
| git-stunts/git-warp#569 | git-stunts/git-warp#571 | frontmatter: git-stunts/git-warp#571 .blocked_by git-stunts/git-warp#569 |
| git-stunts/git-warp#570 | git-stunts/git-warp#402 | frontmatter: git-stunts/git-warp#402 .blocked_by git-stunts/git-warp#570 |
| git-stunts/git-warp#570 | git-stunts/git-warp#481 | frontmatter: git-stunts/git-warp#481 .blocked_by git-stunts/git-warp#570 |
| git-stunts/git-warp#684 | git-stunts/git-warp#415 | frontmatter: git-stunts/git-warp#415 .blocked_by git-stunts/git-warp#684 |
| git-stunts/git-warp#814 | git-stunts/git-warp#1034 | frontmatter: git-stunts/git-warp#1034 .blocked_by git-stunts/git-warp#814 |
| git-stunts/git-warp#814 | git-stunts/git-warp#823 | frontmatter: git-stunts/git-warp#823 .blocked_by git-stunts/git-warp#814 |
| git-stunts/git-warp#816 | git-stunts/git-warp#1286 | frontmatter: git-stunts/git-warp#1286 .blocked_by git-stunts/git-warp#816 |
| git-stunts/git-warp#816 | git-stunts/git-warp#817 | frontmatter: git-stunts/git-warp#817 .blocked_by git-stunts/git-warp#816 |
| git-stunts/git-warp#816 | git-stunts/git-warp#820 | frontmatter: git-stunts/git-warp#820 .blocked_by git-stunts/git-warp#816 |
| git-stunts/git-warp#817 | git-stunts/git-warp#1052 | frontmatter: git-stunts/git-warp#1052 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#817 | git-stunts/git-warp#186 | frontmatter: git-stunts/git-warp#186 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#817 | git-stunts/git-warp#454 | frontmatter: git-stunts/git-warp#454 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#817 | git-stunts/git-warp#458 | frontmatter: git-stunts/git-warp#458 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#817 | git-stunts/git-warp#822 | frontmatter: git-stunts/git-warp#822 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#817 | git-stunts/git-warp#917 | frontmatter: git-stunts/git-warp#917 .blocked_by git-stunts/git-warp#817 |
| git-stunts/git-warp#820 | git-stunts/git-warp#822 | frontmatter: git-stunts/git-warp#822 .blocked_by git-stunts/git-warp#820 |
| git-stunts/git-warp#821 | git-stunts/git-warp#822 | frontmatter: git-stunts/git-warp#822 .blocked_by git-stunts/git-warp#821 |
| git-stunts/git-warp#822 | git-stunts/git-warp#814 | frontmatter: git-stunts/git-warp#814 .blocked_by git-stunts/git-warp#822 |
| git-stunts/git-warp#917 | git-stunts/git-warp#823 | frontmatter: git-stunts/git-warp#823 .blocked_by git-stunts/git-warp#917 |
| git-stunts/plumbing#46 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#46 |
| git-stunts/plumbing#48 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#48 |
| git-stunts/plumbing#64 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#64 |
| git-stunts/plumbing#70 | git-stunts/plumbing#64 | frontmatter: git-stunts/plumbing#64 .blocked_by git-stunts/plumbing#70 |
| git-stunts/plumbing#70 | git-stunts/plumbing#73 | frontmatter: git-stunts/plumbing#73 .blocked_by git-stunts/plumbing#70 |
| git-stunts/plumbing#73 | git-stunts/plumbing#74 | frontmatter: git-stunts/plumbing#74 .blocked_by git-stunts/plumbing#73 |
| git-stunts/plumbing#74 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#74 |
| git-stunts/plumbing#75 | git-stunts/git-warp#1253 | frontmatter: git-stunts/git-warp#1253 .blocked_by git-stunts/plumbing#75 |
| git-stunts/plumbing#88 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#88 |
| git-stunts/plumbing#89 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#89 |
| git-stunts/plumbing#93 | git-stunts/plumbing#74 | frontmatter: git-stunts/plumbing#74 .blocked_by git-stunts/plumbing#93 |
| git-stunts/plumbing#95 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#95 |
| git-stunts/plumbing#96 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#96 |
| git-stunts/plumbing#97 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#97 |
| git-stunts/plumbing#98 | git-stunts/plumbing#75 | frontmatter: git-stunts/plumbing#75 .blocked_by git-stunts/plumbing#98 |

Recorded on GitHub but implied by a longer path (kept there as evidence, omitted from the reduced DAG):

- git-stunts/git-warp#1052 → git-stunts/git-warp#1278 (via git-stunts/git-warp#1073)
- git-stunts/git-warp#1052 → git-stunts/git-warp#1337 (via git-stunts/git-warp#1057)
- git-stunts/git-warp#1052 → git-stunts/git-warp#854 (via git-stunts/git-warp#1053)
- git-stunts/git-warp#1053 → git-stunts/git-warp#1055 (via git-stunts/git-warp#1458)
- git-stunts/git-warp#1057 → git-stunts/git-warp#814 (via git-stunts/git-warp#1337)
- git-stunts/git-warp#1347 → git-stunts/git-warp#816 (via git-stunts/git-warp#1293)
- git-stunts/git-warp#1437 → git-stunts/git-warp#1253 (via git-stunts/git-warp#1463)
- git-stunts/git-warp#248 → git-stunts/git-warp#814 (via git-stunts/git-warp#1337)
- git-stunts/git-warp#484 → git-stunts/git-warp#481 (via git-stunts/git-warp#567)
- git-stunts/git-warp#567 → git-stunts/git-warp#570 (via git-stunts/git-warp#568)
- git-stunts/git-warp#569 → git-stunts/git-warp#459 (via git-stunts/git-warp#462)
- git-stunts/git-warp#569 → git-stunts/git-warp#481 (via git-stunts/git-warp#570)
- git-stunts/git-warp#816 → git-stunts/git-warp#1457 (via git-stunts/git-warp#817)
- git-stunts/git-warp#816 → git-stunts/git-warp#814 (via git-stunts/git-warp#817)
- git-stunts/git-warp#817 → git-stunts/git-warp#1464 (via git-stunts/git-warp#1052)
- git-stunts/git-warp#817 → git-stunts/git-warp#248 (via git-stunts/git-warp#1052)
- git-stunts/git-warp#817 → git-stunts/git-warp#814 (via git-stunts/git-warp#1052)
- git-stunts/git-warp#817 → git-stunts/git-warp#823 (via git-stunts/git-warp#1052)
- git-stunts/git-warp#820 → git-stunts/git-warp#823 (via git-stunts/git-warp#822)
- git-stunts/git-warp#821 → git-stunts/git-warp#823 (via git-stunts/git-warp#822)
- git-stunts/git-warp#822 → git-stunts/git-warp#823 (via git-stunts/git-warp#814)
- git-stunts/plumbing#70 → git-stunts/plumbing#74 (via git-stunts/plumbing#73)
- git-stunts/plumbing#70 → git-stunts/plumbing#75 (via git-stunts/plumbing#64)
- git-stunts/plumbing#73 → git-stunts/plumbing#75 (via git-stunts/plumbing#74)
- git-stunts/plumbing#93 → git-stunts/plumbing#75 (via git-stunts/plumbing#74)

<!-- END GENERATED ISSUE DAG -->
