# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Optic read failures

- An obstructed observer-bound Optic read no longer returns storage repair steps. A `FailedObservationReceipt` with cause `cone_contended` carries the repair hint `retry_read`. A read that fails on an owned graph reference returns a `FailedObservationReceipt` with cause `E_GRAPH_REFERENCE_ADMISSION_CLOSED`. It keeps the hint code `await_owned_reference_admission`; the hint message is now `This version cannot read owned graph references.` Every other obstruction returns its cause with no repair hint. Write receipts keep their hints ([#1052](https://github.com/git-stunts/git-warp/issues/1052)).
- A historical cone read that fails on an owned graph reference takes the same hint from the read hint policy; its message no longer names the cone basis. No public call opens a historical read ([#1510](https://github.com/git-stunts/git-warp/issues/1510)).
- The failure cause of a traversal that cannot use its captured state is now `captured-traversal-unavailable` (was `captured-traversal-basis-unavailable` on `main`; no release shipped it).

### Added

- Edge posting lists in the cone record trie, layout 9 ([#1437](https://github.com/git-stunts/git-warp/issues/1437)). A fold lists every edge in four ordered lists: by its `from` node and by its `to` node, each with its label and with every label. They are the storage for restricted traversal. A layout-8 cone head has no posting lists: it refuses with `E_CONE_LAYOUT_UNSUPPORTED`, and the [archive-first procedure](docs/operations/README.md#a-cone-write-refuses-with-e_cone_layout_unsupported) rebuilds it once from the writer chains. Unreleased v21 clones only: no released version wrote a layout-8 head. `cone_directory_capacity` (`E_CONE_DIRECTORY_CAPACITY`) now also reports an edge posting record that would exceed the decode bound. See [Edge posting lists](docs/topics/retained-manifests.md#edge-posting-lists).
- Positive-depth Optic traversal (`node(id).traverse({ maxDepth, direction, labels })`) under any grant that covers the request, including a grant restricted by edge label ([#1437](https://github.com/git-stunts/git-warp/issues/1437)). The pager reads the edge posting lists of the requested directions and labels only. The grant's budget is charged for readings only: 1 record for the origin, then for each edge reading 1 record, 1 more if its other node is kept for expansion, and the canonical bytes of the reading, charged together before the reading is emitted. Adjacency outside the request changes no charge, page boundary or continuation. An internal guard fails a page that opens more than 100,000 cone records (`traversal-physical-guard-exceeded`). See [Optic reads](docs/topics/optic-reads.md#observer-relative-noninterference).
- The released-fixture CBOR test now checks each blob by object id against a checked-in census (`cbor-census.txt` beside each fixture bundle). The census records the bundle SHA-256, the baseline commit, and each blob's disposition: `accepted`, or `refused` with the codec's reason. The test fails and names the object when an accepted object stops decoding with any typed refusal, a refused object changes its reason, the census accepts no object, or the bundle and the census list different blobs. `scripts/cbor-census/generate-cbor-census.ts` rebuilds a census from a pinned baseline commit ([#1147](https://github.com/git-stunts/git-warp/issues/1147)).
- Persisted whole-basis witness metadata (`ConeBasisWitness`, `ConeBasisWitnessExtension`, `ConeWitnessCborCodec`, and the Layout-8 `witness` basis-tree blob) certifying interior non-tip patches across cold-start and incremental delta reads in `O(1)` / `O(delta)` without `[0..H]` replay, enforcing bounded CBOR decode limits (`E_CONE_RECORD_OVER_BOUND`), and failing closed with `DerivedBasisRebuildRequiredError` on pre-`#1501` Layout-8 basis trees lacking `witness` ([#1501](https://github.com/git-stunts/git-warp/issues/1501)).
- End-to-end integration acceptance witnesses (`test/integration/adapters/FrontierRecoveryGate1132.integration.test.ts`, `test/integration/api/admission-gate-1132.test.ts`, `test/runtime/deno/admission-gate-1132.test.ts`), a 9-cell OS × runtime cross-platform admission verification workflow (`scripts/ci/VerifyCrossPlatformAdmission1132.mjs`, `.github/workflows/cross-platform-admission.yml`), and living operational/migration documentation closing [#1132](https://github.com/git-stunts/git-warp/issues/1132) across Slices [#1478](https://github.com/git-stunts/git-warp/issues/1478)–[#1484](https://github.com/git-stunts/git-warp/issues/1484) and Decision [#1499](https://github.com/git-stunts/git-warp/issues/1499) Option 1 ([Layout-8 whole-basis witness metadata added by #1501](https://github.com/git-stunts/git-warp/issues/1501); Layout-8 cutover landed in [#1347](https://github.com/git-stunts/git-warp/issues/1347)).
- Frontier-relative current-read acquisition and historical basis resolution (`CurrentObservationAcquirer`, `AcquisitionAndExtensionGuard`, `HistoricalBasisResolver`, `HistoricalConeReadExecutor`, `ConeLaneBasis.acquireCurrentObservation`, `ConeLaneBasis.acquireRetainedCurrentObservation`, `E_INVALID_WRITER_REF_NAMESPACE`, `E_WRITER_REF_DELETED`, and `E_HISTORICAL_BASIS_UNAVAILABLE`) enforcing strict writer-namespace enumeration, two-pass monotone current-read bracketing (`T_1 === T_2`), writer-deletion refusal, cumulative retry/extension bounds isolated from `OpticReceipt` charges, and `O(1)` pinned historical reads without `for-each-ref` or `[0..H]` fallback replay ([#1484](https://github.com/git-stunts/git-warp/issues/1484), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Bounded incremental coverage extension (`FrontierDerivationService.extendCoverage`), join-frontier computation (`joinFrontiers`), deterministic cumulative read budgeting (`RecoveryBudgetError`, `RecoveryBudgetTracker`, `MeteredConePatchFeed`), fail-closed historical-patch and dot-page unavailability obstructions (`E_HISTORICAL_PATCH_UNAVAILABLE`, `E_CONE_DOT_PAGE_UNAVAILABLE`, `ConeStoreUnavailableError`), and Git GC maintenance-envelope documentation and retention tests ([#1483](https://github.com/git-stunts/git-warp/issues/1483), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Zero-I/O multi-dimensional `DerivationSupportAssessment` (`Support.for`, `WitnessedFrontierDerivation.assessSupport`, `E_DERIVATION_FRONTIER_STALE`, and `E_DERIVATION_ROOT_DIVERGENCE`) separating causally valid historical cuts (`supportsHistoricalReadAt`) from stabilized physically linearizable current snapshots (`supportsCurrentRead`, `blocksAbsenceProof`, `blocksEntityScan`) across historical verification, law compatibility, causal closure, exact dot membership, coverage/currency, and peer root/owned-reference agreement ([#1482](https://github.com/git-stunts/git-warp/issues/1482), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Independent genesis-to-frontier causal closure (`CausalClosureWitness`), exact per-OR-Set historical dot membership (`ExactDotMembershipWitness` backed by persisted `ConeDotPage.owners`), epistemic dot discrepancy classification (`DotMembershipAssessment`), and `WitnessedFrontierDerivation` via `FrontierDerivationService.verifyWitnessedFrontier` without altering live reducer admission or ordinary read latency ([#1481](https://github.com/git-stunts/git-warp/issues/1481), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Independent `HistoricalVerificationStatus` and `LawCompatibility` frozen domain primitives (plus `E_DERIVATION_INCOMPATIBLE_LAW` and `VerifiedDerivationRecord` accessors `historicalVerification`, `evaluateLawCompatibility`, and `evaluateLawSupport`) separating historical admission verification from caller-requested admission and derivation law compatibility ([#1480](https://github.com/git-stunts/git-warp/issues/1480), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Immutable frontier-relative cone derivation records (`VerifiedDerivationRecord`, `FrontierDerivationService`), isolated derivation refs (`refs/warp/<graph>/cone/derivations/<derivationId>`), strict partial-order frontier dominance (`compareFrontiers`), and archive-first single-ref CAS promotion (`GitConeDerivationPromoter`) refusing regression on dominated or incomparable candidates ([#1479](https://github.com/git-stunts/git-warp/issues/1479), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Canonical versioned `git-warp.intent/v1` `CanonicalIntentDescriptor` values and structural `UnsetMarker` (`property.unset`) admitted across write frontends without `instanceof` checks, `Intent.from`, `Intent.createNode`, `Intent.putNode`, `Intent.patchNode`, `Intent.unset()`, overloaded `Intent.removeNode(id)`, `Intent.link`, `Intent.unlink`, `toDescriptor()`/`toJSON()`, and the `PropertyClear` patch op with LWW register clear tombstones ([#1451](https://github.com/git-stunts/git-warp/issues/1451)).
- `Warp.openLocal(graph, options?)` for opening local Git graphs with explicit local OS-process authority (`LocalWarpAccessAdapter`), bounded default read/write budgets, configurable write-outcome `retention` (`maxTransitions`, `maxBytes`), fallback commit identity for fresh repositories without Git `user.name`/`user.email`, `Warp.prototype[Symbol.asyncDispose]()`, and post-close `E_WARP_CLOSED` guards on `as()` and `forObserver()` ([#1454](https://github.com/git-stunts/git-warp/issues/1454)).
- Three-state `PublicationStatus` (`'published' | 'unpublished' | 'unknown'`) on `RetainedWriteReceipt`, `UnretainedWriteReceipt`, `UnpublishedWriteReceipt`, and `IndeterminateWriteReceipt`, plus `WarpObstructionError` carrying the complete underlying read obstruction or non-retained write receipt ([#1453](https://github.com/git-stunts/git-warp/issues/1453)).
- Instance-scoped `warp.id(prefix?)` for minting 128-bit opaque node identifiers through the injected `RandomPort`, with prefix validation refusing empty strings, `:`, whitespace, control characters, and Git-ref-breaking characters or segments ([#1450](https://github.com/git-stunts/git-warp/issues/1450), [PR #1471](https://github.com/git-stunts/git-warp/pull/1471)).
- Observed strands (`strand.forObserver(observer)`), retained Optic read Coordinates (`withCoordinate()`), Wesley property witnesses, and `StructuralObserver.fold` ([#1052](https://github.com/git-stunts/git-warp/issues/1052), [PR #1440](https://github.com/git-stunts/git-warp/pull/1440), [PR #1441](https://github.com/git-stunts/git-warp/pull/1441), [PR #1442](https://github.com/git-stunts/git-warp/pull/1442)). Structurally restricted `StructuralObserver.fold` patterns narrower than `'*'` fail closed before storage access until observer-relative noninterference is proven ([#1468](https://github.com/git-stunts/git-warp/issues/1468)); unrestricted `match: '*'` folds with property-only `expose`/`redact` restrictions and `witnessScope: 'sequence'` property witnesses remain supported.
- Markdown standards check (`scripts/check-markdown-standards.ts`, run by `npm run lint:md`). It requires house-style YAML frontmatter with the four keys `title`, `summary`, `type`, and `created` on maintained `docs/**` pages and on the root `README.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, and `SECURITY.md`, and it validates the optional keys `visibility`, `status`, and `updated` when they are present. It reports wrapped prose in every Markdown file that is not exempt, including an indented continuation line of a paragraph. On a changed `docs/**` page it reports a `$` prompt in a `bash` or `sh` block, and on a new `docs/**` page it reports a table, code block, or Mermaid figure that has no caption. It reads Git paths NUL-delimited, so it also checks a file whose name has non-ASCII characters. A fenced code block or an HTML comment in a blockquote ends where the blockquote ends, a fenced code block in a list item ends at the first line outside the list item, and a marker indented more than three spaces past its container does not close a fence, unless it is not deeper than the opening marker. Also, on a new `docs/**` page a code fence that is still open at the end of the file is reported under the `missing-caption` rule with a message that tells the reader to close the fence ([#1504](https://github.com/git-stunts/git-warp/issues/1504), [PR #1505](https://github.com/git-stunts/git-warp/pull/1505)).

### Changed

- `QueryError` owns the 57 codes that only it throws as `static readonly` constants (for example `QueryError.E_NO_STATE`), and the throw sites and handlers in files that import it use them ([#265](https://github.com/git-stunts/git-warp/issues/265), second family). No code value changes.
- `E_`-prefixed error code literals get one named owner constant each, and no code value changes ([#265](https://github.com/git-stunts/git-warp/issues/265), first family). `StrandError` now owns its 16 codes as `static readonly` constants (for example `StrandError.E_STRAND_CORRUPT`), and every strand throw site uses them. `policy/error-code-values.txt` pins the 804 `E_` code values in `src/` at the base commit. This is a lexical census: every `E_` code-shaped string token, outside comments and logger-call arguments, whatever form carries it. Result codes without the `E_` prefix (for example `TIP_MOVED_DURING_VERIFY`) are not pinned; they are a follow-up on #265. `policy/error-codes-pending.txt` lists the codes that are still passed as literals. CI gate 4l makes this list only shrink from the branch point. It also lets a pinned value leave only with a reason in `policy/error-code-retirements.txt`. `test/unit/scripts/error-code-literals.test.ts` and `npm run lint:error-codes` (now part of `npm run lint`) fail on a new literal code, a stale pending code, a code with two owners, or a changed value. `AuditError`, `PersistenceError` and the two operation-policy errors declare their owner constants `static readonly`. Codes that are thrown directly on `WarpError` will move to per-family code classes. The package export of the codes is [#445](https://github.com/git-stunts/git-warp/issues/445).
- `E_`-prefixed error code literals get one named owner constant each, and no code value changes ([#265](https://github.com/git-stunts/git-warp/issues/265), first family). `StrandError` now owns its 16 codes as `static readonly` constants (for example `StrandError.E_STRAND_CORRUPT`), and every strand throw site uses them. `policy/error-code-values.txt` pins the 803 `E_` code values in `src/` at the base commit. This is a lexical census: every `E_` code-shaped string token, outside comments and logger-call arguments, whatever form carries it. Result codes without the `E_` prefix (for example `TIP_MOVED_DURING_VERIFY`) are not pinned; they are a follow-up on #265. `policy/error-codes-pending.txt` lists the codes that are still passed as literals. CI gate 4l makes this list only shrink from the branch point. It also lets a pinned value leave only with a reason in `policy/error-code-retirements.txt`. `test/unit/scripts/error-code-literals.test.ts` and `npm run lint:error-codes` (now part of `npm run lint`) fail on a new literal code, a stale pending code, a code with two owners, or a changed value. `AuditError`, `PersistenceError` and the two operation-policy errors declare their owner constants `static readonly`. Codes that are thrown directly on `WarpError` will move to per-family code classes. The package export of the codes is [#445](https://github.com/git-stunts/git-warp/issues/445).
- On a GitHub-hosted runner (`RUNNER_ENVIRONMENT=github-hosted`), `scripts/RunDockerTestContainer.sh` ends the cached CI path with `docker compose down` and no `--rmi local`. The removal of the 3 GB test image took about 11 s in each of the 12 calls of a CI run, on a runner that GitHub deletes when the job ends. On any other runner the script removes the image, as before ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The internal fork-basis fallback is deleted: `WarpWorldline.prepareForkOpticBasis`, its `prepareForkOpticBasis` open option, the error code `E_WARP_WORLDLINE_FORK_BASIS_UNAVAILABLE`, and `createForkTick` in `src/domain/api/TickRuntime.ts`. No code called them. When no bounded basis existed, the fallback materialized the whole state and wrote a whole-state checkpoint. This is the first slice of [#1337](https://github.com/git-stunts/git-warp/issues/1337); the automatic checkpoint policy stays until #248, #1052 and #1057 merge.
- The Docker jobs of CI and of the scale-verification workflow set up Buildx with `cleanup: false`. The default post step removed the builder with `docker buildx rm`, which took 10 to 13 s in each of the 10 Docker jobs of a CI run, on a hosted runner that GitHub deletes when the job ends. `test/unit/scripts/docker-gha-cache.test.ts` pins the setting together with the hosted runner, because a runner that outlives its job needs the cleanup ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The Docker jobs of CI build the test image with the `docker` Buildx driver. The hosted runner's Docker Engine uses the containerd image store, so its own builder reads the Actions layer cache and builds into the daemon's image store. The `docker-container` builder was pulled and booted in each of the 10 Docker jobs of a run (10 s) and handed the 3 GB image to the daemon as a tarball (24 s). `type-firewall-docker` keeps the container builder on a push to `main`, where it writes the layer cache ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The operations guide's pre-epoch recovery section adds two warnings. Materialization repair does not clear a host state-snapshot cache, so the host empties that store before it retries `createCheckpoint()`. Deleting `refs/warp/<graph>/cone/retained` makes raw lane-revision reads of the dropped entries fail closed with `E_HISTORICAL_BASIS_UNAVAILABLE`, a refusal distinct from `E_RETAINED_MANIFEST_MISMATCH` ([#1503](https://github.com/git-stunts/git-warp/issues/1503)).
- The macOS cells of the cross-platform admission workflow (Node, Bun and Deno) run on the self-hosted `mac-node` runner for trusted events: `push`, `merge_group`, `workflow_dispatch`, and same-repository pull requests from an owner, member or collaborator. Fork pull requests and all other events keep GitHub's hosted `macos-latest` runner. Before this change, the hosted macOS cells were often cancelled before any runner picked them up. `test/unit/scripts/admission-runner-policy.test.ts` pins the rule, and `docs/operations/README.md` describes it ([#1530](https://github.com/git-stunts/git-warp/issues/1530)).
- The integration shard plan uses file durations measured on 2026-12-22 (`scripts/test-shards/IntegrationTestWeights.ts`). The table of 2026-12-04 held 1094 s for `WriterFrontierOverflow`, which now takes 21 s, so shard 2 ran 74 of the 111 files and took 616 s against 333 s for shard 1. Each file still runs in exactly one shard ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The macOS admission cells on the self-hosted runner no longer restore or save the Actions npm cache. `setup-node` archived the whole npm cache directory of the runner user (2.4 GB), so each cell spent 112 to 211 s on the download and unpack, or 188 to 244 s on a save, for about 25 s of work. The `cache` and `package-manager-cache` inputs are now on only when `runner.environment` is `github-hosted`; hosted cells cache as before. `npm ci` still checks each package against `package-lock.json` ([#1530](https://github.com/git-stunts/git-warp/issues/1530), [PR #1548](https://github.com/git-stunts/git-warp/pull/1548)).
- `AGENTS.md` records two maintainer rules of 2026-12-17. Delegated decision authority does not include the authority to make an exception to a governing policy or to amend it; an agent makes the conforming repair or asks the maintainer for the exception by name. The refactor gate covers touched code and the inconsistencies that a change introduces, also in untouched files; pre-existing, unrelated debt gets its own issue.
- A cancelled CI run now ends at once. The aggregate jobs `type-firewall` and `test-node (22)` use `!cancelled()` instead of `always()`, as `coverage-threshold` already did. With `always()` each had to run in a cancelled run, so it waited for a runner, and the next run of the pull request waited for the cancelled run: 114 s on average, and 10 min 30 s in run 50985421466. The aggregates still run and fail when a job they need failed or was skipped. In a cancelled run their conclusion is `cancelled`, which does not pass a required check ([#1341](https://github.com/git-stunts/git-warp/issues/1341), [PR #1551](https://github.com/git-stunts/git-warp/pull/1551)).
- `Warp.openLocal()` (and `Warp.open(..., { replicaIsolation: true })`) now isolates writer refs with a persistent clone-local 128-bit replica identifier stored at `$GIT_DIR/warp/replica-id`, encoding writer refs as `refs/warp/<graph>/writers/<encodedActor>--<replica>` (Git-safe `[a-z0-9._-]`, zero `~`), fencing byte-copied repository divergence, and exposing `{ actor, replica, writerIdentity }` metadata via `ReplicaIdentity` on write receipts ([#1452](https://github.com/git-stunts/git-warp/issues/1452)).
- The Bun and Deno test images (`docker/Dockerfile.bun`, `docker/Dockerfile.deno`) no longer run a recursive `chown` of `/app`. That step took 21 s in each image in CI and stored `node_modules` in a second image layer. The unprivileged test user now owns `/app` before the first copy, each `COPY` names it, each later build step runs as it, and the last build step fails the build if any path under `/app` has another owner. In the Deno image, `npm ci` now runs as the `deno` user. `test/unit/scripts/docker-source-context.test.ts` pins the rule and runs the ownership check ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- CI plans the four coverage shards from measured file durations (`scripts/test-shards/CoverageTestWeights.ts`) in place of path order. In 24 runs, the Vitest run of the slowest shard took 457 s against 354 s for the mean shard (medians), and the required `coverage-threshold` check waits for the slowest shard. The table holds the 70 files that took 2 s or more under coverage; a file that it does not name counts as 1 s. Each file still runs in exactly one shard, and the merge still refuses an incomplete shard or file set ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).

### Fixed

- Gate 4k (`scripts/source-reachability/check-source-owners.ts`) refuses an allowance row whose owner issue the change closes. Before, a pull request that closed an owner issue with a closing keyword and kept its rows passed, and the row reached `main` with a closed owner. On `pull_request` runs CI passes `--pull-request <N>`, and on `merge_group` runs `--merge-group-head <sha>`; the gate reads the closing issues through `gh api graphql` (for a merge group, of every queue entry up to its head) and fails when it cannot read them ([#1529](https://github.com/git-stunts/git-warp/issues/1529)).
- One `ConeIngest` advance no longer keeps every patch it folds. The feed decodes a writer range one patch at a time (`ConePatchFeedPort.visitPatchesAfter`), and the ingest keeps only the facts that the basis witness reads (`PatchWitnessFacts`), so the number of decoded patches in memory does not grow with the length of the range. The walk that looks for a legacy watermark in a base writer stays complete, but keeps no patch it reads (`ConePatchFeedPort.visitNewestFirst`, which replaces the `newestFirstUntil` range option) ([#1512](https://github.com/git-stunts/git-warp/issues/1512)).
- `SyncController` receives its HTTP client and operation policy only through injected ports. Before this change it loaded `FetchSyncHttpClientAdapter` and `AlfredOperationPolicyAdapter` itself with a dynamic `import()`, so domain code depended on concrete adapters. `RuntimeHost` passes the ports from its open options (`httpClient`, `operationPolicy`) or from the installed runtime defaults, which still load each adapter on its first use. A sync on a runtime with neither fails with `E_SYNC_OPERATION_POLICY_REQUIRED` or `E_SYNC_HTTP_CLIENT_REQUIRED`. `npm run lint` now refuses a dynamic `import()` of an `infrastructure/` path from `src/domain/**` and `src/ports/**`; only `src/domain/utils/roaring.ts` keeps a suppression, until [#171](https://github.com/git-stunts/git-warp/issues/171) removes it ([#1270](https://github.com/git-stunts/git-warp/issues/1270)).
- `npm run lint:mermaid` reads only the Markdown files that Git tracks (`scripts/mermaid/TrackedMarkdownFiles.ts`). Before, it walked the whole working directory, so in a main checkout that holds linked worktrees under `.claude/worktrees/` it rendered each worktree's diagrams again and timed out in Gate 6 of the pre-push hook ([#1305](https://github.com/git-stunts/git-warp/issues/1305)).
- The retained-read cost witness (`RetentionCost.integration.test.ts`) gives the same counts on every run. It used random attempt ids, so the trie level of each read, and its object count, was random, and its ceiling of 40 was only an observed maximum. Like the write witness (#1332), it now mints fixed attempt ids that reach trie levels 1 to 8. It counts each read's ledger transitions (3: reserve, prepare, settle) and checks that every read costs the same base, at most 23 objects, plus 3 objects per level ([#1356](https://github.com/git-stunts/git-warp/issues/1356)).
- The storage ownership check (`npm run lint:cas-invariants` and its whole-tree unit case) parses only the files whose text holds a policy token or a backslash escape (`scripts/StorageOwnershipTriggers.ts`). It used to parse every production file, and under host load the unit case ran past its 60-second limit. The policy and the checks are unchanged; idle, the case went from 1,366 ms to 372 ms ([#1299](https://github.com/git-stunts/git-warp/issues/1299)).
- Updated devDependency `es-toolkit` from `1.50.0` to `1.54.0` in `package-lock.json` to clear advisory `GHSA-mc5p-3gj7-h877` in `npm run audit:locked` ([#1569](https://github.com/git-stunts/git-warp/issues/1569)).
- `NodeHttpAdapter` reads and discards an oversized request body (up to another 10 MB) and then answers `413 Payload Too Large`. It used to destroy the connection first, so clients saw a socket reset (30 of 30 runs) and never the 413. A body larger than both limits still closes the connection without a response ([#1226](https://github.com/git-stunts/git-warp/issues/1226)).
- The source reachability gate now fails when a row of `policy/unreachable-source-allowlist.txt` names a closed issue. CI gate 4k (`npm run lint:source-owners`) reads the state of each distinct owner issue one time through `gh api`. A failed lookup fails the gate and is reported as `NOT CHECKED`, so a run without network access never prints a pass ([#1517](https://github.com/git-stunts/git-warp/issues/1517)). The three rows that named the closed [#819](https://github.com/git-stunts/git-warp/issues/819) are gone: `IdentifierDictionary.ts`, `OrdinalAddressResolver.ts` and `RetainedGraphManifestReader.ts` moved from `src/domain/retained/` to `test/helpers/retained/` as test-support verifiers. No production code read them, and their tests still check the address pages that the cone fold writes. [#1527](https://github.com/git-stunts/git-warp/issues/1527) moves them back when [#816](https://github.com/git-stunts/git-warp/issues/816) S4 connects them.
- The public-surface walk, the Coordinate identity index and the package declaration diagnostics share one rule for TypeScript's own library files (`TypeScriptLibraryFiles`: the `lib*.d.ts` files in the compiler's library directory). A dependency with a `no-default-lib` directive can no longer hide a Coordinate alias, and the compiler API declarations `typescript.d.ts` and `tsserverlibrary.d.ts` are type-checked ([#1351](https://github.com/git-stunts/git-warp/issues/1351)).
- Counted add and remove transitions in `mergeDiffs` so a multi-patch materialize no longer leaves a removed node or edge alive in the incremental index ([#1199](https://github.com/git-stunts/git-warp/issues/1199)).
- Enforced stateless add-dot writer ownership (`E_PATCH_FOREIGN_ADD_DOT`) across persisted-patch hydration and both sync ingress modes (including envelope/payload writer equality `E_PATCH_WRITER_MISMATCH`), while preserving valid gapped counters and cross-writer removes ([#1478](https://github.com/git-stunts/git-warp/issues/1478), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).
- Gated live cone, retained-ring, strand, checkpoint, materialization, and snapshot-cache restoration on `DERIVED_BASIS_ADMISSION_EPOCH = 'add-dot-ownership/1'` (`E_DERIVED_BASIS_REBUILD_REQUIRED`) and added portable archive-first single-ref CAS checkpoint rebuild publication without writer-namespace locks ([#1478](https://github.com/git-stunts/git-warp/issues/1478), [#1132](https://github.com/git-stunts/git-warp/issues/1132)).

### Performance

- The writer frontier is read with one Git process, whatever the number of writers. `getFrontier` listed the writer refs and then read each ref: one `git for-each-ref` and one `git rev-parse` for each writer, which is 11 Git processes at 10 writers and 1,001 at 1,000 writers. It now reads every writer tip from one `git for-each-ref`, which is 1 process at both sizes. Materialization, `status`, `hasFrontierChanged`, and sync requests and responses read the frontier this way. The answer is the same: the same writers, the same tips, in sorted writer id order. The internal `RefPort` and `GraphPersistencePort` gain `readRefTargets(prefix, options?)`, which the Git history adapter already had, and `readWriterTips` turns that listing into writer tips. This is the first of the per-writer read loops of [#1228](https://github.com/git-stunts/git-warp/issues/1228).
- A runtime host that opens on a graph with no current checkpoint checks the writer tips for schema 1 patches with two Git processes, whatever the number of writers. The check read each writer ref and each tip commit by itself: one `git for-each-ref`, then one `git rev-parse` and one `git show` for each writer, which is 21 Git processes at 10 writers and 2,001 at 1,000 writers. It now reads every tip from one `git for-each-ref` and every tip commit from one `git log --no-walk=unsorted --stdin`, which is 2 processes at both sizes. The answer is the same, and so is the error for an unreadable tip: when Git refuses the batched read, the check reads tip by tip in writer id order as before, and logs a warning. The internal `CommitPort` and `GraphPersistencePort` gain `getNodeInfos(shas)`, which answers what `getNodeInfo` answers for each commit, or rejects. This is the second of the per-writer read loops of [#1228](https://github.com/git-stunts/git-warp/issues/1228).

### Content reads

Optic reads node and edge content metadata. Each attachment stream checks current permission for the captured content identity before accessing storage.

### Release notes

v21.0.0 ships with one capacity limit, one known write failure and one support policy
that the maintainer accepted for this release
([rulings 13 to 15 on #1253](https://github.com/git-stunts/git-warp/issues/1253#issuecomment-7358022156)).

- **Writer frontier limit: 4,194,304 encoded bytes.** A clone stores the frontier of its
  writer chains, which every write retains, as one encoded blob. That blob's size is the
  binding limit. How many writer chains fit depends on the object format, the length of
  the writer IDs and the other encoded fields. For example, with SHA-1 object IDs about
  36,800 chains with 64-character writer IDs fit, and about 72,300 with 9-character IDs;
  with SHA-256 object IDs, about 30,400 and about 51,100. These counts are examples only.
  When a clone's frontier is larger than the limit, every write is refused explicitly
  and publishes nothing. For a writer ID already in the frontier,
  `warp.as(writer).execute()` returns an `UnpublishedWriteReceipt` with cause
  `retention-refused-frontier-limit` and the repair hint code `frontier_limit_reached`.
  Such a frontier always holds more than 4,096 writers, so a new writer ID is refused
  earlier, with `writer-limit-reached`. Existing history is kept. The frontier
  is never truncated, and no writer is silently omitted. v21.0.0 has no supported
  recovery: no git-warp command reduces the frontier, and no option raises the limit.
  Keep the total number of writer IDs across all clones of a graph well below the limit
  ([Getting started](docs/topics/getting-started.md)). This capacity limit is separate
  from the newcomer-admission rule: a new writer ID on a frontier that already holds
  4,096 writers is refused with `writer-limit-reached`, and the writers already in the
  frontier keep writing up to the byte limit.
- **Concurrent anchor writes can fail under a lowered unpack limit
  ([#1252](https://github.com/git-stunts/git-warp/issues/1252)).** When the repository
  or user Git configuration lowers `fastimport.unpackLimit` or `transfer.unpackLimit`,
  two writes that create the same new frontier anchors at the same time can race, and
  one of them can fail with an error. The losing write fails before it publishes, and
  no corruption is reported. v21.0.0 does not report this failure as a typed retryable
  refusal and does not recover from it automatically. Do not treat every error from a
  write as retryable. At Git's default unpack limit of 100, Git stores
  these anchors as loose objects, and both writes succeed. The fix is planned for v21.1.0.
- **Forward-fix only for the frontier anchor representation
  ([PR #1205](https://github.com/git-stunts/git-warp/pull/1205)).** v21.0.0 Coordinates
  are backed by frontier anchors. For this representation the project chose a
  forward-fix-only support policy: later fixes must keep the ability to interpret
  anchor-backed Coordinates with their original meaning. A source revert that strands
  anchor-backed Coordinates is not supported. A downgrade to a release without this
  representation needs reader compatibility retained in that release, or a separately
  validated migration; v21.0.0 ships no downgrade tool. This is a support policy chosen
  for this representation, not a claim that persisted formats cannot be reverted.

### Breaking

- The package root no longer exports the type name `ObservationReceipt`
  ([#1052](https://github.com/git-stunts/git-warp/issues/1052)). For an
  observer-bound Optic read, use `OpticReceipt`. For a read that still goes
  through `Lane.observe()`, use the root type `Receipt`, which names the same
  receipt, or let TypeScript infer it.
- Each terminal status of an Optic read is its own frozen receipt class
  ([#1052](https://github.com/git-stunts/git-warp/issues/1052), decision D3 on
  [PR #1273](https://github.com/git-stunts/git-warp/pull/1273#issuecomment-7384588980)).
  An `OpticObservation` settles to a `CompletedObservationReceipt`,
  `CancelledObservationReceipt`, `RefusedObservationReceipt`, `FailedObservationReceipt` or
  `BudgetExhaustedObservationReceipt`. Each extends `OpticReceipt`, which is now abstract in
  TypeScript: `new OpticReceipt(...)` no longer compiles. Plain JavaScript can still call it,
  and gets an unfrozen object with no `status`, so do not construct `OpticReceipt`. The five
  subclasses are public and can be constructed directly, for example in tests; a read makes
  its own receipt. Branch on the class with `instanceof`.
  The `status` field stays as a display name that the class fixes. `repairHints` moved to
  `FailedObservationReceipt`, the only receipt that has them. The package root adds the five
  classes as values.
- `warp.as(writer).reconcile(attempt)` keeps final answers instead of answering
  once ([#1074](https://github.com/git-stunts/git-warp/issues/1074), maintainer rulings
  of 2026-12-02 and 2026-12-03, decision A). A final receipt now comes back the same on every
  ask, also after a reopen, whether `execute`, an earlier `reconcile` or a recovery sweep
  finalized the attempt. Attempt records use layout 3 and read layout 2. Final outcomes
  are kept in one atomically updated ref per graph, `refs/warp-local/<graph>/write-outcomes`,
  with a persisted finalization sequence, in a bucketed tree (`layout.1`) so that each
  finalization writes 3 Git objects, or 4 with an eviction from another bucket. Retention keeps
  the 4,096 most recently finalized outcomes and at most 256 MiB of record blobs, each record at
  most 5 MiB. It evicts the lowest sequence first and never evicts an unresolved attempt.
  `execute` works out the largest size of the finalized record before it saves or publishes
  anything, and refuses a write over 5 MiB with an `UnpublishedWriteReceipt` whose cause is
  `write-outcome-too-large`, so a published write always keeps its final outcome. Before it
  answers a kept outcome, `reconcile` checks it against custody and the writer chain (review
  F-11): it answers indeterminate while they cannot be read, and rejects with
  `E_WRITE_OUTCOME_EVIDENCE_MISMATCH` when they contradict the outcome. The check covers the
  recorded reason and cause (review F-26): `evidence-too-large` and `evidence-undecodable` must
  be the reason that settling the record's core gives now, worked out without writing, and an
  unpublished cause must belong to the family that custody's cancelled or never-reserved state
  allows. A sweep keeps the pending record of an attempt whose kept outcome is not established.
  `reconcile` and the sweep settle custody with a commit that a saved record names only after
  the writer chain shows it is the attempt's own commit (review F-25); a record that names another
  commit answers indeterminate and stays. A final unretained outcome whose finalization failed
  keeps its commit on its record, so a later sweep or `reconcile` still finalizes it after the
  writer chain moves past a probe's reach (review F-27), and the attempt stays visible through
  `attempts()` and `reconcile` without a logger (review F-28). A settlement conflict is never
  a final outcome (review F-27(1), maintainer ruling): custody and the chain cannot show which
  races are true, and the record that holds them can be altered. `execute`, `reconcile` and the
  sweep answer `IndeterminateWriteReceipt` with the chain-verified commit, finalize nothing, and
  keep the pending record and its commit for a later `reconcile`. A kept `settlement-conflict`
  outcome is answered indeterminate, or rejected when custody contradicts it. Every later
  `reconcile`, sweep and reopened Warp answers the same `IndeterminateWriteReceipt` with that
  commit while custody holds the other core, and the record stays (review F-45). Known limit:
  such an attempt never gets a final answer. A record whose core custody contradicts and that
  names no commit the chain verifies still rejects with `E_WRITE_CORE_MISMATCH`. A defect met while checking the
  writer chain now rejects instead of reading as unavailable evidence (review F-39). Unpublished
  causes are kept whole: a revocation cause is no longer replaced by `access-revoked` when it is
  long (review F-34). Because retention also bounds bytes, an answer can be evicted after about
  51 later outcomes of 5 MiB each, before 4,096 (review F-32). Pre-release builds that read only
  layout 2 refuse a layout 3 record. See the
  [v21 migration guide](docs/migrations/v21/README.md#write-attempt-recovery) and
  [How long `reconcile` keeps an answer](docs/operations/README.md#how-long-reconcile-keeps-an-answer).
- `IndeterminateWriteReceipt` has a new field, `publication: WritePublication | null`
  ([#1074](https://github.com/git-stunts/git-warp/issues/1074), maintainer decision B on
  2026-12-03). When `reconcile` cannot read custody's settlement, it now checks the writer
  chain. If the chain shows the attempt's own commit, the indeterminate receipt names that
  commit. It never carries races, because custody's settlement cannot be compared (#1072),
  and a later `reconcile` can still give the final receipt. The commit comes from the chain,
  never from the attempt record alone, which can be altered. See the
  [v21 migration guide](docs/migrations/v21/README.md#api-changes).
- `/diagnostics` `inspectReceipt` inspects read receipts only
  ([#1251](https://github.com/git-stunts/git-warp/issues/1251), decided on
  [#1122](https://github.com/git-stunts/git-warp/issues/1122)). A write or join receipt is
  refused with `E_RECEIPT_INSPECTION_UNSUPPORTED`, and the `write` and `join` variants of
  `ReceiptInspection` and `ReceiptSubstrateInspection` are removed; 19
  `public-surface-ratchet` rows shrink. No supported consumer used them: provenance lives
  only in the issuing process, so no saved or historical receipt could reach them;
  `git warp receipt show`, the migration commands and MCP do not import `/diagnostics`; and
  v21 has no public write or join receipt they accepted. The internal write and join runtimes
  no longer record diagnostic provenance, and the internal `Receipt` union is deleted. The
  read path, with its checkpoint identity, is unchanged. The v21 migration guide states the
  inspection boundary.
- Remove the whole-state `Observer` fold: `accumulate()`, `emit()`, `readingEnvelope()`,
  and the `ObserverAccumulation`, `ObserverEmission` and `ObserverReadingEnvelope` classes
  ([#1223](https://github.com/git-stunts/git-warp/issues/1223)). The fold listed every
  visible node before its first step. Nothing in the package called it, but its types were
  reachable from `./advanced` through the legacy `captureCoordinate` and `Coordinate`
  path that #1054 retires; eight `public-surface-ratchet` rows shrink. The structural fold
  moves to the `witness(observer)` executor, which must stream over a budgeted cone source
  (#1052). The receipt anchor type moves into `GitWarpReceiptEnvelopeBoundary.ts`.
- Remove the legacy write, strand and settlement capabilities of `Runtime` and `Lane`
  ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). Write with
  `warp.as(writer).execute(intent)`. `Runtime` keeps only the read path until #1052 adds
  the Optic read: `Runtime.open()`, `runtime.lane()`, `Lane.observe()`, the legacy
  `Optic` read through `captureCoordinate`, and `close()`. Removed: `Lane.write`,
  `Lane.stageContent` (`AuthoredWarp.stage` stages text), the `Lane` identity getters,
  `Runtime.writer`, `Runtime.fork`, `Runtime.strand`, `Runtime.previewSettlement`,
  `Runtime.settle`, the v20 `WriteReceipt`, `AdmissionOutcome`, `EntityOccurrence`,
  `EntityCausalRelation`, `ContentInput`, the `Lane` descriptor and reference types, the
  settlement types and the fork, strand and settlement options. `AuthoredWriteReceipt` is
  renamed `WriteReceipt`. The CLI loses `write`, `fork`, `settle` and `--strand`; MCP
  loses `warp_lane_describe`, `warp_intent_write`, `warp_settlement_preview` and
  `warp_settlement_apply`. Iterator and content stream signatures declare their
  completion types. See [the v21 migration guide](docs/migrations/v21/README.md#api-changes).
  A new `lint:source-reachability` gate fails on any `src/` file that no package entry point
  reaches; the 255 existing ones are listed with their owning issue in
  `policy/unreachable-source-allowlist.txt`, and the list can only shrink. The package entry
  ceiling falls (see Packaging).
- Reserve `write-attempts` as a graph-name segment for clone-local write attempt refs.
  Patch commits made through `Warp` carry an `eg-publication-attempt` trailer; existing
  decoders read only the trailers they know
  ([#1051](https://github.com/git-stunts/git-warp/issues/1051)). A released v20 reader
  refuses a v21 repository on its substrate marker (`E_SUBSTRATE_VERSION_UNSUPPORTED`)
  before it reads any patch; v20's commit message decoder ignores the trailer
  ([#1079](https://github.com/git-stunts/git-warp/issues/1079)).
- Reserve `cone` as a graph-name segment for clone-local cone basis refs
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).
- Give every strand an immutable id and every strand writer its own dots.
  A strand id is now the sha256 of a genesis record naming a creation
  occurrence reserved from the creating writer's lane counter, so two strands
  never share an id and renaming a strand keeps it. The former `strandId`
  option of `createStrand` is now the strand's name; strand operations accept
  either a unique name or the id. Each writer advances its own chain at
  `refs/warp/<graph>/strands/<strand-id>/writers/<writer>` and mints dots
  spelled `@w.<writer>@s.<strand-id>`, so a lane writer and a strand with the
  same name, or two writers on one strand, no longer share dots. Descriptors
  move to `strands/<strand-id>/descriptor` (schema 2) and braid pins to
  `strands/<strand-id>/braids/<support-id>/<writer>`. Lane writer keys and lane
  history are unchanged. `renameStrand` is new. The substrate marker advances
  to version 21: a v19 or v20 repository is refused with
  `E_SUBSTRATE_MIGRATION_REQUIRED` until the v20-to-v21 migration
  ([#1015](https://github.com/git-stunts/git-warp/issues/1015)) has run
  ([#1014](https://github.com/git-stunts/git-warp/issues/1014)).
- The HTTP sync server limits the request rate of each socket peer before it
  parses the body or does authentication work, and the limit is on by default
  ([#1090](https://github.com/git-stunts/git-warp/issues/1090)): a burst of 60
  requests and a refill of 10 requests per second for each peer address, with at
  most 4096 tracked peers. There is no off switch. A peer over its limit receives
  `429` with `{"error":"PEER_RATE_LIMITED"}` and a `Retry-After` header;
  `syncWith` reports it as a non-retried `E_SYNC_PROTOCOL` "Protocol error: 429".
  Before you upgrade a server whose clients reach it through a reverse proxy or
  one NAT gateway, raise
  `peerRateLimit` on `serve()` or `HttpSyncServer`: all its clients share one
  budget, and one of them can use all of it. `HttpRequest` has a new
  `peerAddress` field that the Node, Bun and Deno adapters fill from the
  connected socket; forwarding headers such as `X-Forwarded-For` are never read.
  A custom `HttpServerPort` adapter must fill `peerAddress` from the connected
  socket, or all its clients share one budget (the server logs one warning when it has a logger). When
  the runtime has a logger, each refusal is logged. A caller that constructs
  `HttpSyncServer` directly can read the count as
  `HttpSyncServer.getMetrics().peerRateLimitRejects`; `serve()` exposes no
  metrics.
  `HttpSyncServer` now requires a top-level `clock` (`ClockPort`); `serve()`
  supplies the runtime clock. The per-key `auth.rateLimit` is unchanged, and the
  limiter is not distributed. See
  [Peer Admission Limit](.github/SECURITY.md#peer-admission-limit).
- HTTP sync authentication moves to signature v3. The client signs a wall-clock
  epoch-millisecond timestamp instead of a Lamport counter, and the server
  accepts it within an inclusive 300,000 ms of its own clock. The durable nonce
  reservation lasts 600,001 ms, so a captured request stays refused across a
  server restart while its timestamp is fresh. A v21 server refuses signature v2
  with `400 SIG_VERSION_RETIRED` in every mode, and a v20 server in enforce mode
  refuses signature v3 with `400 INVALID_VERSION`, so authenticated HTTP sync
  between a v20 peer and a v21 peer fails in both directions: upgrade both.
  `signSyncRequest` takes an injected `ClockPort` in place of the `lamport`
  parameter. `SyncAuthService` requires `clock` and refuses to construct without
  one (`E_SYNC_AUTH_CLOCK`). A `SyncReplayProtectionPort` reservation must report
  the store time on entry and after the store answers (`reservedAtMs`,
  `completedAtMs`); the server judges a reserved request on those readings, so a
  caller-supplied runtime clock cannot reopen the replay window. Opening a
  runtime with no `clock` and no installed default runtime ports is refused with
  `E_CLOCK_REQUIRED`. See the
  [v21 sync authentication migration](docs/migrations/v21/README.md#http-sync-authentication)
  ([#1089](https://github.com/git-stunts/git-warp/issues/1089)).

### Changed

- Lane cones use layout 8 with bounded selection-directory branches and buckets
  ([#1347](https://github.com/git-stunts/git-warp/issues/1347)). Sparse writer
  counters no longer fill a single directory root. The runtime refuses layout 7.
  Maintainers with a layout-7 development store can rehearse a rebuild from
  writer history using the [operator procedure](docs/operations/README.md#a-cone-write-refuses-with-e_cone_layout_unsupported).

- The default `pre-push` hook now runs only `Gate P`
  (`scripts/check-machine-local-paths.ts --pre-push`), scanning outgoing Git
  objects for machine-local paths before remote publication while CI and the
  merge queue enforce the full static and test firewall. Setting
  `WARP_FULL_PUSH=1` (or `true`) runs the full local pre-push sweep, and
  `WARP_QUICK_PUSH=1` continues to skip Gate 9 unit tests within
  `WARP_FULL_PUSH=1` ([#1225](https://github.com/git-stunts/git-warp/issues/1225)).

- The full-scale test witnesses now run in a scale-verification lane
  (`npm run test:scale`, `.github/workflows/scale.yml`, every day and on demand), not
  in pull request CI: the frontier anchor witness at 70,000 writer heads and the
  lifecycle shard encoder's production item limit (117,646 records). That encoding
  exceeds the writer's separate 16 MiB byte limit.
  Pull request CI checks the same invariants at 64 and 4,096 heads, and at an injected
  item limit that fits one record. See `docs/operations/scale-verification.md`
  ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).

- The `/testing` entry point's `overrideWarpComposition` gains a `sweepPage` option, a
  positive safe integer that replaces the page of pending write attempts one sweep reads
  (`SWEEP_LIMIT`, 64) for the Warps that later open with one access port. A value that
  is not a positive safe integer is refused with `E_WARP_COMPOSITION_OVERRIDES`.
  Production composition does not change. The integration suites run more of their
  invariants at the smallest scale that can falsify them: the sweep page at an injected
  page of 2 (the production page keeps its 65-attempt witness), retained checkpoints at
  one 2,000-node case, checkpoint fan-in at 64, 65 and 129 SHA-1 heads and 65 SHA-256
  heads, the crash witness as a 17-step sequence that holds every ordered pair of kill
  points, and the write-recovery and outcome-tamper fixtures as immutable seeds that each
  test copies. The custody fixture writes its writer commits with one `git fast-import`
  ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The npm release workflow packs and publishes public workspace packages from
  the root release tag and verifies each workspace version before publishing the
  root package ([#519](https://github.com/git-stunts/git-warp/issues/519)).

- The documentation topology gate checks that the [public page catalog](docs/topics/catalog.yaml)
  covers the live corpus, that listed pages and source files exist, that required metadata is
  non-empty, and that page types and freshness policy values are recognized. The planned
  freshness gate uses this inventory to check paths and selected count claims
  ([#669](https://github.com/git-stunts/git-warp/issues/669), [#419](https://github.com/git-stunts/git-warp/issues/419)).
- The public-surface scanner and the publish build's declaration prune no longer
  type-check the files in TypeScript's own library directory. They still type-check
  every package and dependency declaration, also one that carries a `no-default-lib`
  directive, and refuse on any error there. The packed-artifact smoke still compiles
  every public type surface with `skipLibCheck: false` against the ESNext library and
  `@types/node`. The unit suite also installs the default runtime ports lazily,
  shares one ESLint instance per lint test, parses each file once in the storage
  ownership check, and reuses immutable seeds in two slow fixtures, to shorten the
  `coverage-threshold` CI job
  ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).
- The `/testing` entry point's `overrideWarpComposition` gains a `writers` option, a
  positive safe integer that replaces the writer limit (`WARP_WRITER_LIMIT`, 4,096) for
  the Warps that later open with one access port. A value that is not a positive safe
  integer is refused with `E_WARP_COMPOSITION_OVERRIDES`. Production composition does
  not change. The writer-limit integration tests now run at a writer limit of 2 and no
  longer seed 4,095 writer chains
  ([#1329](https://github.com/git-stunts/git-warp/issues/1329)).
- The documented guarantee of a `Warp` write is now recovery from the termination of its
  process, not power-loss durability (maintainer ruling on
  [#1077](https://github.com/git-stunts/git-warp/issues/1077), 2026-12-04). git-warp writes
  loose objects and loose refs, sets no `core.fsync`, and Git's default hardens packs only.
  `RetainedWriteReceipt`, the write-attempt journal port and the custody comments no longer
  say "durably". The behavior and the configuration do not change. See
  [Failure model](docs/operations/README.md#failure-model-process-termination-not-power-loss).
  Real multi-process witnesses now cover SIGKILL recovery at three kill points, concurrent
  writers and sweeps, the 64-record sweep page and the `execute` byte ceilings. Power-loss
  durability is investigated in [#1319](https://github.com/git-stunts/git-warp/issues/1319).
- The issue templates in `.github/ISSUE_TEMPLATE/` are now copies of the
  canonical Taskalisk templates: Feature, Bug, Decision, Investigation,
  Research and Spike are replaced, and Task is new. Each body starts with the
  `issue-dag/2` frontmatter and the six sections that `taskalisk doctor`
  checks (Outcome, Scope, Out of scope, Prerequisites, Safe intermediate
  state, Acceptance). Only `.id` and the `labels:` header are local.
  `AGENTS.md`, `docs/plans/README.md` and `ROADMAP.md` describe the new
  format, and `AGENTS.md` names the valid `.type` values.
- `AGENTS.md` records the maintainer's 2026-12-01 rulings. An out-of-scope
  review defect gets a new issue that links back to the PR thread, and the PR
  gets the comment "Out of scope. Posted a new issue as a follow-up <link>."
  Pull requests join the merge queue through the `enqueuePullRequest`
  mutation. The `JSON.parse` / `JSON.stringify` ban in `AGENTS.md` and in
  section 14 of `docs/ANTI_SLUDGE_POLICY.md` now names the scope that the
  Semgrep gate enforces, `src/domain/**` and `src/ports/**` (#1239). Issues no
  longer carry `domain:*` labels; #1245 records them. `status:*` labels follow
  the actual work state, the orchestrating session removes leftover worktrees
  that are integrated and inactive, and a recorded ruling authorizes its whole
  execution path.
- Depend on `@git-stunts/plumbing` `4.0.0-rc.1` and `@git-stunts/git-cas` `8.0.0-rc.1`
  exactly, in `package.json` and in the Deno test import map (`test/runtime/deno/deno.json`),
  which `test/unit/scripts/dependency-hygiene.test.ts` keeps on the same ranges. git-warp's own
  code needs no change for plumbing 4: it does not retry plumbing timeouts, it reads every
  stream it opens, it accepts 64-digit object ids already, its CLI's `SIGINT` and `SIGTERM`
  listeners are ordinary `process.once()` listeners that plumbing counts on Node, and it has no
  custom command runner. git-warp hands its plumbing instance to git-cas, which recognises
  plumbing's errors (`GitProtocolError`, `GitObjectMissingError`) by `instanceof`, so both must
  share one installed plumbing copy. The two must move together: git-cas 7.2.0 requires plumbing
  `^3.3.3`, so upgrading plumbing alone makes npm nest a second, 3.3.3 copy for git-cas, under
  which a broken mktree pipe is not retried and a missing object is not reported as
  `GIT_OBJECT_NOT_FOUND`. git-cas 8.0.0-rc.1 requires `^4.0.0-rc.1`, so the lock resolves one
  deduplicated 4.0.0-rc.1 copy, and `dependency-hygiene.test.ts` fails if the lock ever nests a
  second copy. git-cas 8 also starts `readBlobStream()`'s one-shot
  `git cat-file blob` lazily, on first read; git-warp's only caller,
  `GitCasGraphReaderAdapter.readBlob()`, reads the stream to completion at once, so it is
  unaffected. git-cas 8 keeps the stored data format, and 7.x readers accept the manifests it
  writes.
- `CHANGELOG.md` merges with Git's union driver (`.gitattributes`), so
  concurrent PRs that add entries no longer conflict on it. `AGENTS.md` now
  says that valid review findings inside a PR's declared scope are fixed in
  that PR. Issues no longer carry `area:*` labels; the subsystem goes in the
  issue body.
- Touched-line coverage evidence comes from CI, not from a local full coverage
  run ([#1297](https://github.com/git-stunts/git-warp/issues/1297)). The
  `coverage-threshold` job checks out the exact head (not the pull request merge
  ref), and uploads `clover.xml`, `coverage-summary.json` and
  `measured-commit.txt` as the artifact `coverage-<head SHA>`, also when the
  threshold fails; a rerun replaces it. The unit suite on a pull request now
  tests the head itself; only the merge-queue run tests the head merged with
  current `main`.
  `npm run coverage:touched -- --head <SHA> [--pr <N>]` downloads the artifact of
  exactly that head, by the ID it verified, and prints the per-file touched-line
  table for the PR body; it refuses a missing or expired artifact, one that
  names another SHA or records another measured commit, and one from a coverage
  job that did not succeed, and it says whether to wait, fix, or rerun.
  `npm run coverage:ratchet-from-ci` raises the line ratchet from that head's CI
  summary with the local rule. Both commands need `gh` and `unzip`.
  `AGENTS.md` no longer requires a local `npm run test:coverage` for the gate.
- CI is faster. Outside docs-only PRs, the unit suite runs once per change,
  inside `coverage-threshold`, instead of three times (`test-node`, `coverage-threshold`
  and the Release Preflight job). The integration suite runs in parallel lanes:
  three shards, the writer-frontier convergence file on its own, and the
  attachment test with BATS; `test-node (22)` is now their aggregate check.
  Release Preflight runs only on `release/vX.Y.Z` pull requests. A new push
  cancels a pull request's older CI run. A pull request that changes only
  documents skips the integration, BATS, Bun, Deno and coverage jobs and runs
  only the unit tests that read those documents (`scripts/ci/CiTestPlan.ts`);
  a document that an integration test or helper runs gets the full plan.
  Docker test-image layers, including the ShellCheck and shfmt downloads, are
  cached in the GitHub Actions cache. CI and the link check also run on
  `merge_group` for a merge queue, and `AGENTS.md` lets a review approval carry
  to a head that only merges `main` without conflicts.
- CI uses fewer jobs and less wall time
  ([#1327](https://github.com/git-stunts/git-warp/issues/1327)). A full run
  started 22 jobs, more than the organization's 20 concurrent hosted jobs.
  The unit coverage suite runs as 4 shards (`coverage-shard`), each with the
  single instrumented worker of #939; `coverage-threshold` merges their Vitest
  blob reports, refuses an incomplete shard set or file set, applies the
  threshold, and uploads the same `coverage-<head SHA>` artifact
  (`npm run test:coverage:shard -- <k>/<N>`, `npm run test:coverage:merge -- <N>`).
  The integration lane runs as 2 shards planned from measured file durations
  (`scripts/test-shards/`), so `WriterFrontierOverflow` no longer delays the
  files that shared its shard. Nine short `type-firewall-*` jobs and the
  advisory test typecheck became `type-firewall-static` and
  `type-firewall-docker`; every gate still runs after an earlier gate failed.
  The required check names do not change.
- Bound crash recovery's publication probe and the writer frontier
  ([#1075](https://github.com/git-stunts/git-warp/issues/1075)). The probe
  reads a writer chain in one `git log` (three Git processes a probe, however
  deep the chain), and the probes of one sweep list at most 16,388
  commits. A Warp sweeps once, inside its first granted `execute` or `reconcile`. An unresolved attempt whose predecessor lies more than 4,096
  commits behind its writer's tip, armed or not, gets the indeterminate
  requirement `publication-walk-exhausted`. Recovery keeps its record and
  does not abandon it; it reports the attempt cancelled only when custody already
  holds a cancellation. Once that answer is saved, later sweeps do not
  read for it again. `reconcile` runs the same bounded probe and returns the
  same indeterminate answer, unless custody already holds the attempt's outcome.
  Nothing resolves such an attempt yet, so asking again does not help. A new
  writer on a graph whose frontier already holds 4,096 writers is refused
  before anything is reserved, with cause `writer-limit-reached` and repair
  `reuse_writer_id`; writers already in the frontier keep writing. A frontier
  can still pass the limit: through first writes that new writers make at the
  same time, or through writer chains fetched from another clone. Every writer
  in such a frontier keeps writing
  ([#1197](https://github.com/git-stunts/git-warp/issues/1197), under Fixed).
- Close the four accepted risks in `.github/SECURITY.md` whose acceptance
  expired on 2026-08-01, as the Option B decision on
  [#1032](https://github.com/git-stunts/git-warp/issues/1032) requires:
  `roaring-wasm` bitmap faults (closed by #1128), the `cbor-x` parser on
  untrusted payloads (#1148 for git-warp's own codec, #1187 for the blobs
  that git-cas decodes for git-warp), the nonce cache lost on restart
  (#1149), and no rate limiting on the sync endpoint (#1162). Each closed row
  cites the source files that hold its mitigation, and a test compares the
  limits that each closed row states with the code. The `cbor-x` row records
  the v18-to-v19 checkpoint migration decoder, which an operator runs once and
  which has wider size and item limits, as a documented exception. Two
  narrower rows record what remains; the maintainer accepted both on 2026-11-11.
  Their review date is 2027-02-16, with reassessment required before v21.0.0
  ships if earlier. They cover the full in-process expansion of one admitted
  edge bitmap (up to 2^32 values) and the unmatched writer
  shard size ([#1159](https://github.com/git-stunts/git-warp/issues/1159),
  Medium), and senders with more addresses than the peer admission limit
  tracks, with no global flood bound
  ([#1165](https://github.com/git-stunts/git-warp/issues/1165),
  [#1164](https://github.com/git-stunts/git-warp/issues/1164), Low). The
  Availability boundary and the `cbor-x` dependency row now describe the
  shipped limits.

- Validate every serialized Roaring bitmap before the bitmap library reads
  it, and bound it
  ([#1087](https://github.com/git-stunts/git-warp/issues/1087)). The bitmap
  loader throws `RoaringShardRejectedError`. The class is not a package
  export, so match on `error.code`:
  - `E_ROARING_SHARD_MALFORMED`: the stored value is not a byte string, or
    the bytes are not a valid portable encoding (no bytes, truncated bytes,
    unknown cookie, unordered keys, wrong offsets, unordered array values,
    bitmap or run contents that disagree with the header, or trailing bytes).
  - `E_ROARING_SHARD_CARDINALITY`: an alive bitmap (the live nodes of one
    meta shard) holds more than 2^24 values, which is more than one meta
    shard can address.
  - `E_ROARING_SHARD_TOO_LARGE`: one bitmap has more than 34,086,920 bytes.
    A stored bitmap cannot reach that size: an index shard file above the
    16 MiB index-shard bound is refused first, with its own error.
  - `E_ROARING_SHARD_FORMAT`: a caller asked for a format other than the
    portable format.

  Alive bitmaps are bounded at 2^24 values. Edge bitmaps (the neighbours of
  one node in one bucket) are bounded by bytes and by structure, not by
  cardinality, because neighbours come from every meta shard. No write is
  refused: the boundary checks a bitmap only when it is read. The byte limit
  applies to one bitmap, not to an index shard file such as
  `fwd_<shard>.cbor` or `shards_*.cbor`. One file holds many bitmaps, and
  memory still grows with the number of bitmaps in a file. The index-shard
  bound and the in-process reads that no longer expand an edge bitmap are
  [#1159](https://github.com/git-stunts/git-warp/issues/1159) (see Fixed).
  A checkpoint neighbourhood page visits at most 4 × `limit` + 256
  stored candidates. The budget bounds only stored-candidate visits, not total
  page work. Whole shards are decoded before candidate selection. When a stored
  edge bitmap names many ids that are not live nodes, a page can therefore be
  `truncated` with fewer than `limit` edges, or with none; its cursor continues the read.
  `LogicalIndexReader` and the index updaters do not catch a rejection. When
  the runtime builds or updates its in-memory view index, it catches any error
  from them, logs the warning `index build failed` and continues without the
  index. The incremental index update reads its shards
  through the shard tree adapter, which refuses a stored value that is not a
  byte string with `IndexError` `E_INDEX_SHARD_MALFORMED` and not with
  `E_ROARING_SHARD_MALFORMED`; malformed bytes and an alive bitmap above the
  bound still raise `RoaringShardRejectedError` there. Checkpoint shard reads (node liveness and
  neighbourhood) report it as `QueryError` `E_OPTIC_NO_BOUNDED_BASIS` with
  reason `checkpoint-shard-invalid` and keep the rejection as `cause`.
  `BitmapIndexReader` also catches it: in strict mode (the default) it throws
  `ShardCorruptionError` with the rejection message in
  `context.originalError`, and in non-strict mode it logs a warning and
  returns no neighbours from that bitmap. It reports a stored value that is
  not a byte string the same way, without the `E_ROARING_SHARD_MALFORMED`
  code. No consumer change is necessary. An index that a released writer
  produced is read as before.
- `Warp.open` no longer writes to the repository, so a deny-all opener opens and changes nothing.
  Opening a repository that the process cannot write to is not tested. A granted `execute` or
  `reconcile` opens the write path if no earlier call has, so an error from opening it rejects
  that call instead of `open`. If the write path cannot open, the call rejects, having published
  nothing. Each later granted `execute` or `reconcile` tries the open again, and rejects only
  while the open still fails. This step is outside the receipt rule of the
  `AuthoredWarp.execute()` entry below: an unavailable store here rejects. Only a retention store
  that did not open has a typed error, `E_WARP_RETENTION_OPEN`, which says why; a cone store
  that did not open rejects with its own error, which is not classified. Nothing was published
  in either case, so it is safe to call again. The `refusal` of `E_WARP_RETENTION_OPEN` is
  `policy-mismatch` when the graph's saved retention capacity differs, which no retry clears, or
  `contention`, which a retry can clear. When the
  store could not answer, for example because of a held ref lock, `refusal` is `null` and `cause`
  is the store's failure; a retry can clear that too. In-flight write attempts and support under
  construction move to `refs/warp-local/<graph>/`, so a `refs/warp/*` lane fetch no longer copies
  them ([#1078](https://github.com/git-stunts/git-warp/issues/1078)).
- Operator note: a clone that ran a build of `main` after #1051 and before this change can hold
  in-flight refs under `refs/warp/<graph>/write-attempts/` and
  `refs/warp/<graph>/observations/construction/`. No release wrote them, so there is no automatic
  migration. This build does not read them: the sweep does not see them, `reconcile` returns
  `null` for such an attempt although its record still exists, and no error names the ref.
  Deleting a `write-attempts` ref abandons that attempt's answer: the write may have published,
  and its receipt is lost. Before you delete one, finish the attempt with the build that wrote
  it, or move the ref to `refs/warp-local/`. The listing and move commands are in
  [Finish in-flight refs from pre-release builds](docs/topics/sync.md#finish-in-flight-refs-from-pre-release-builds)
  ([#1078](https://github.com/git-stunts/git-warp/issues/1078)).
- The `git-warp-v18-to-v19` migrator checks the `--repo` path before discovery
  ([#811](https://github.com/git-stunts/git-warp/issues/811)). A path that does not exist,
  is not a directory, or is not a Git repository stops with `Repository not found: <path>`
  and the reason. If Git refuses the path for another reason, the error reads
  `Could not open <path> as a Git repository` and keeps the Git diagnostic as its cause.
  Before, these cases gave a Git process-spawn error or a raw Git diagnostic. An empty value
  for a flag that takes one, such as `--repo ""` from an unset shell variable, is refused
  with `<flag> requires a non-empty value`; before, an empty `--repo` selected the current
  directory. `--help` lists `--repo` and `--graph`, says when the command lists graphs,
  says that `--yes` without `--dry-run` migrates and promotes without asking, and names the
  rollback after a failed verification. The migration guides quote the help text and five
  command outcomes from this source, and say how the pinned `19.1.0` package differs.
- `AuthoredWarp.execute()` reports an unavailable store while it fixes the write
  basis or reads the premise records as an `UnpublishedWriteReceipt`
  (`write-basis-unavailable`, `write-premise-unavailable`) and does not reject.
  At those steps, invalid input, a throwing access port, defects, broken
  invariants and repository corruption reject, and a store failure that the
  adapter cannot identify as transient rejects. #1109 classifies the
  attempt-journal and custody-support steps the same way (next entry). Corrupt patch
  history met while reading the premise rejects as `WriteHistoryCorruptError`
  instead of a missing-basis refusal. Every failure of the patch feed or the
  writer's runtime host now rejects too, transient or not, and so does an error the
  fast-import writer creates above the store host; on unreleased `main` such a failure
  returned `write-basis-unavailable`. The patch feed and the runtime host are not
  classified by type yet. A held
  lock during fast-import still gives `write-basis-unavailable`. A git-cas `GIT_OBJECT_NOT_FOUND` read through the
  history adapter is now typed as `PersistenceError` `E_MISSING_OBJECT`, so on the
  checkpoint-shard read it becomes `E_OPTIC_NO_BOUNDED_BASIS`
  (`checkpoint-shard-unavailable`)
  ([#1079](https://github.com/git-stunts/git-warp/issues/1079)).
- `AuthoredWarp.execute()` classifies the attempt-journal and custody-support steps by
  type, as #1079 classified the basis-open and premise-read steps
  ([#1109](https://github.com/git-stunts/git-warp/issues/1109)). The write-attempt
  journal, when it saves a record, and the observation support adapter type a failure a
  retry can clear as `WriteAttemptJournalUnavailableError` or
  `ObservationSupportUnavailableError`, which still gives `attempt-journal-unavailable`
  or `retention-unavailable`. That covers the shared list (`PersistenceError`
  `E_REF_IO`, `GitRepositoryLockedError`) as it reaches the journal or the support host,
  and a real held ref lock at either step: at the journal, the history adapter's retry
  wrapper `OperationPolicyExhaustedError` whose typed `cause` is on the list; at
  support, a git-cas `CasError` with code `PUBLICATION_REF_UPDATE_FAILED` whose
  `meta.originalError` is a `GitProtocolError` or on the list. Every other failure at
  those steps now rejects. On unreleased `main` each of these gave
  `attempt-journal-unavailable` or `retention-unavailable` instead:

  - a defect (`TypeError`, `RangeError`) or a thrown non-error;
  - corruption, such as `PersistenceError` `E_MISSING_OBJECT`, and every git-cas code
    other than the one above, integrity errors included;
  - a retry wrapper around a defect or corruption, and an exhausted retry whose last
    attempt failed with something not on the list, such as `resource temporarily
    unavailable` from a failed spawn: the journal reads only the last attempt's cause;
  - the journal's retry policy timing out (`OperationPolicyTimeoutError`);
  - `PUBLICATION_REF_UPDATE_FAILED` around a defect, a non-error, another class or no
    original error, and a bare `GitProtocolError`;
  - an error a fast-import writer creates above the support host. The frontier-anchor
    writer (`GitFastImportCommitWriter`, which runs on every write whose frontier gained a
    head) and the support-page writer (`GitFastImportTreeWriter`) re-type an exit-128
    failure, for example a permission failure, as `PersistenceError` `E_REF_IO`, and that
    error rejects;
  - a construction ref that holds no object id;
  - an error neither adapter can identify.

  A rejection at the journal step has reserved nothing. Before a rejection while support
  is built, the write cancels its reservation; if the cancel itself fails, the call still
  rejects with the original failure. Once custody confirms the cancel, the slot is free,
  and the write releases the support construction ref and removes its attempt record,
  each best effort. If custody cannot confirm the cancel, or the removal fails, the
  record stays and the recovery sweep finishes the attempt, so attempt records and
  retention slots stay accounted for. The construction ref
  (`refs/warp-local/<graph>/observations/construction/<id>`) can stay behind, however,
  when its release meets a held ref lock or the cancel acknowledgement is lost, because
  the recovery sweep does not release it. `main` leaves it the same way through the
  sweep. On unreleased `main` a failure while support was built gave
  `retention-unavailable` and left the record and the reserved slot for the sweep. A
  `retention-unavailable` from unavailable support, a held construction ref lock
  included, keeps the attempt record and its reserved slot until the recovery sweep
  finishes the attempt. A failure of the custody ledger itself still gives
  `retention-unavailable`, whatever its type.
- Generated writer ids, default strand names, fork names, index-verification
  seeds, and sync request nonces now come from the runtime's injected entropy
  source instead of host crypto globals. Their formats and validation are
  unchanged. `Runtime.open`, `createRuntimeHarness` and the CLI supply the
  default entropy source, so code that uses the package entry points needs no
  change. Only code that imports internal modules directly, such as this
  repository's scripts and tests, can open a runtime host with its own ports.
  If such code installs no default ports, it now fails with
  `E_RANDOM_REQUIRED`. Fix it by passing `random: new HostRandomAdapter()`
  beside `crypto`, or by calling `installDefaultRuntimeHostNodePorts()` first.
  The package entry points export neither name
  ([#184](https://github.com/git-stunts/git-warp/issues/184)).
- Move incremental index shard encoding behind `IndexStorePort`. The new
  `IndexStorePort.openShardTree()` opens a synchronous typed view over an
  in-memory index tree; `IncrementalIndexUpdater` now reads and returns
  `MetaShard`, `EdgeShard`, `LabelShard`, and `PropertyShard` values and
  never encodes or decodes shard bytes. `MaterializedViewService` then still
  decoded the updated tree to rebuild its reader; the next entry
  ([#228](https://github.com/git-stunts/git-warp/issues/228)) removes that
  decode. The adapter
  refuses a malformed meta, edge, or label shard with
  `E_INDEX_SHARD_MALFORMED`. A refusal does not fail the materialize or the
  local commit that updates the index: the runtime marks the index degraded,
  logs the warning `index build failed` when a logger is configured, and
  rebuilds the index on a later materialize or local commit. Query results stay
  correct in between. The tree given to `openShardTree()` is always one that the running
  process built, so index shards stored in existing repositories do not pass
  through the new validation at this release. Rewritten index trees stay
  byte-identical.
  `IndexStorePort` implementations must add `openShardTree()`, and
  `MaterializedViewService.applyDiff()` requires the `indexStore` option. No
  package entry point exports `IndexStorePort` or `MaterializedViewService`,
  so only implementations in this repository need the change
  ([#192](https://github.com/git-stunts/git-warp/issues/192)).
- Remove the last index shard encode and decode from `MaterializedViewService`.
  `build()` encodes its shards through `IndexStorePort.openShardTree({}).withShards()`,
  and `applyDiff()` rebuilds its readers from typed shards: the new
  `IndexShardTreePort.readIndexShards()` returns every meta, edge, and label
  shard of the updated tree in path order, and the property reader reads
  through `readProperties()`. The legacy encoder (`shardToEntry`) and the
  domain decode paths for an in-memory tree (`LogicalIndexReader.loadFromTree()`
  and `PropertyIndexReader.setupTree()`) are deleted. `MaterializedViewService`,
  `LogicalIndexReader`, and `PropertyIndexReader` no longer take a codec, and
  `build()` now requires the `indexStore` option, as `applyDiff()` already did.
  `BuildResult.receipt` is the `ReceiptShard` of a full build and `null` after
  an incremental update; before, an update returned the receipt of the last
  full build, which did not describe the updated tree. The adapter checks from
  the previous entry now run on every meta, edge, and label shard of the tree
  at each update, not only on the shards that the diff touches, and refuse an
  index shard path whose shard key is not two lowercase hex digits. A refusal
  degrades the index as before. The tree is always one that the running
  process built, so stored data does not reach these checks. Index trees stay
  byte-identical. No package entry point exports these types
  ([#228](https://github.com/git-stunts/git-warp/issues/228)).
- Document garbage collection for repositories that git-warp writes to. The
  runtime never runs `git gc` and starts no `git gc --auto`. Measured with
  git-cas 7.2.0 and Git 2.39.5, a retained write adds about 55 loose objects
  (about 220 KiB on a filesystem with 4 KiB blocks) and one permanent ref.
  Schedule `git gc --cruft` (Git 2.37 or later), for example daily; on Git
  2.37 to 2.40 also set `gc.cruftPacks=true`. See
  [Operations: Garbage collection](docs/operations/README.md#garbage-collection).
  When #1052 Slice 3b lands, a read will retain, at about 30 objects and one
  ref, only when its query asks for a Coordinate
  ([#1080](https://github.com/git-stunts/git-warp/issues/1080)).
- Document what a caller does when `AuthoredWarp.reconcile` returns `null`.
  `null` never means that the write did not publish. The `reconcile` JSDoc and
  [Operations: When `reconcile` returns `null`](docs/operations/README.md#when-reconcile-returns-null)
  give each path to `null` and its caller action. On one path a sweep finished
  the attempt because its `reported` mark was not saved, for example because a
  lock that a concurrent `git gc` held on the attempt ref outlasted the retries.
  The outcome is then unknown: do not submit the intent again until a read of the
  graph shows that its effect is absent
  ([#1125](https://github.com/git-stunts/git-warp/issues/1125)).
- Adopt published `@git-stunts/git-cas` 7.2.0, compressing the reservation index
  to shortest unshared route prefixes so a native ledger update writes ~log16(records)
  trees instead of 64 ([#1080](https://github.com/git-stunts/git-warp/issues/1080)).
  Coordinated rollout requirement: upgrade every process reading or writing a shared
  clone before any 7.2.0 reservation-ledger write occurs; git-cas 7.1.0 cannot safely
  read the resulting reservation index, and git-warp has no runtime gate preventing
  mixed-version access ([#1083](https://github.com/git-stunts/git-warp/pull/1083)).
- Adopt published `@git-stunts/git-cas` 7.1.0. It stamps its version into new content
  manifests, so a newly stored attachment's handle differs from one stored by 7.0.0,
  though its chunks and payload match. Stored manifests are not rewritten, so existing
  handles still name the same objects, but writers on different git-cas versions now get
  different handles for identical content
  ([#1067](https://github.com/git-stunts/git-warp/issues/1067)).
- Add the private shared observation identity and custody that the final write and
  observation receipts will consume, on that version's persisted record-slot reservations
  ([#1067](https://github.com/git-stunts/git-warp/issues/1067)). It is not exported or
  wired into `Warp` yet, so no public API changes.
- Upgrade `zod` from 3 to 4 (`^4.6.7`) to clear GHSA-mrhx-c7xc-m3w5, an
  out-of-memory risk when validating oversized constrained collections
  ([#1042](https://github.com/git-stunts/git-warp/issues/1042)). Where a schema
  sets no custom message, CLI and sync validation errors now use zod 4 wording,
  for example `Invalid input: expected string, received number`. Checkpoint
  envelopes keep accepting absent optional fields. Adopt published
  `@git-stunts/plumbing` 3.3.3 and `@git-stunts/git-cas` 7.0.0 to remove
  the remaining Zod 3 copies; the locked graph resolves Zod 4.6.7.
- Update Vitest and its V8 coverage provider to 4.1.12, Puppeteer to 25.16.0
  with its matching browser manager 3.2.6, and the locked DOMPurify to 3.4.17.
  This resolves the mock-registration and redirect advisories, removes
  Chromium BiDi's Zod 3 dependency, and fixes the reported DOMPurify issues
  without weakening the complete dependency audit
  ([#1042](https://github.com/git-stunts/git-warp/issues/1042)).
- Move development linting to ESLint 10 and its compatible TypeScript plugin,
  retaining the current recommended-rule baseline. Scoped minimatch 11.0.3
  and glob 14.0.3 overrides fix pattern amplification and traversal after
  cancellation, with caller behavior covered by bounded compatibility tests.
  Development linting now requires Node 22.13 or later on the Node 22 line;
  the published runtime requirement is unchanged
  ([#1042](https://github.com/git-stunts/git-warp/issues/1042)).

### Added

- Graph references and the `ReferenceAttach` patch operation
  ([#819](https://github.com/git-stunts/git-warp/issues/819), ruling on
  [#1200](https://github.com/git-stunts/git-warp/issues/1200#issuecomment-7370863471)). An owned
  reference pins a child graph manifest. A live reference names an external locator. An owned
  attach records a grow-only ownership fact and reasserts the owner's structural closure with
  fresh membership dots. Removal, clearing, property reclamation and compaction do not remove
  the fact. A live attach is last-writer-wins per slot. A slot with different owned targets
  reads as a `ReferenceSlotPlurality` obstruction. The patch builder refuses a removal that
  would invalidate an observed ownership fact, including endpoint, cascading and bulk removal
  (code `E_REFERENCE_OWNERSHIP_REFUSED`). It also refuses an attach to an owner, owner edge or
  endpoint that the same write removed earlier (code `E_GRAPH_REFERENCE_OWNER_UNOBSERVED`).
  A materialization that starts from a checkpoint, a retained replay basis or a cached state
  keeps that state's references, and every rebuilt `WarpState` must name its references, so
  no path reads a missing field as empty. Checkpoints that hold references use `full-v8`; a state with no
  reference keeps its `full-v7` bytes. Older readers refuse the operation explicitly. Owned
  admission stays closed (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`) until #821 retains the referenced
  manifests, on these paths (ruling M6, Baker Street F-8, F-14 to F-16, F-23 to F-25):
  local execution, sync ingress with or without cached state, imported history, session
  replay, the bounded liveness read, checkpoint and boundary-record reconstruction, the cone
  fold, the content read projection, the checkpoint-tail patches of the public Observer read
  (`Runtime.open` then `lane.observe`) and the entity admission inventory.
  `ReferenceAdmissionPolicy` checks each whole patch before any of its ops is applied, so a
  patch with a live and an owned attach admits neither.
  A saved state that holds an owned fact is refused where it becomes a starting state: a
  checkpoint, a checkpoint head in the state cache, a retained replay basis, a state-cache
  exact hit or predecessor, the base of a reducer session or an in-memory fold, a boundary
  record's initial state, a temporal query's checkpoint start, and the cone records that a
  fold reads. Every refusal carries code `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, but each
  call reports it its own way. Materialization and sync throw the error (kind
  `admission-closed`). `lane.observe` with a property or neighbourhood Observer (after
  `Runtime.open`) throws the error. `lane.observe` with a content Observer resolves with no
  readings and an `obstructed` receipt whose reason is the code. The entity admission
  inventory resolves `obstructed` with the same reason: it can first list entities of newer
  admissible patches, but it never lists an entity of the refused patch and never reports
  `completed`. The Observer-bound Optic read (`Optic(warp.forObserver(observer))` and then
  `read()`) returns a `failed` receipt with cause `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, the
  repair hint code `await_owned_reference_admission` and no records. For
  `warp.as(writer).execute()`, an intent that adds an owned attach rejects with the error;
  a write on a lane whose history already holds an owned patch returns an
  `UnpublishedWriteReceipt` with that cause and hint, not `cone_writer_diverged`. On this
  version, history that holds an owned patch cannot be materialized, synced or written
  over through these calls, and no call returns a value of the refused patch. A retry or a
  rebuild of the cone basis gives the same result, and no supported repair exists before
  #821. The two clone-local saved bases of the bounded reads are refused too
  ([#1310](https://github.com/git-stunts/git-warp/issues/1310)). The checkpoint that is the
  basis of the Observer read: checkpoint creation writes an `eg-owned-references: held`
  trailer in the checkpoint commit itself when the state holds an ownership fact. The mark
  follows the state's grow-only ownership facts, not its visible property values. Both
  legacy checkpoint-tail basis readers take the mark from the bounded checkpoint basis (the
  commit message) and throw the error for a marked checkpoint before they admit it: the
  basis loader of the Observer read, and the basis verifier that prepares the optic basis of
  a coordinate capture, a tick or a fork. They never load or decode the checkpoint state for
  this check. The verifier passes the refusal through unchanged, so a fork does not
  materialize or write a checkpoint over a refused basis. An unmarked checkpoint was written
  before owned references existed or under the mark: a runtime with admission closed cannot
  materialize owned history, so it cannot write a checkpoint over it. One exception: a
  development build between [#1272](https://github.com/git-stunts/git-warp/pull/1272) and
  this change could write an unmarked checkpoint that holds owned facts, but only when a
  caller deep-imported `RuntimeHost` and injected an open admission policy; no public call
  can. A marked checkpoint is refused only by builds that contain this change; no released
  build reads graph-reference values, and running a development build from between #1272 and
  this change over a newer repository is not supported. Only the legacy checkpoint-tail path
  reads the mark; no cone read reaches it, and
  [#814](https://github.com/git-stunts/git-warp/issues/814) removes the mark with that path.
  A cone basis that an earlier fold published: the basis records whether it holds an owned
  fact (an `owned-references` entry in its tree, written only by a fold with admission
  open), and a cone advance refuses a marked basis before it reads any record, also when no
  writer is behind. The Observer-bound Optic read over it then returns the `failed` receipt
  above, and no write or new fold goes on over it. Cone bases are clone-local, and no release
  wrote one. A development build from the same window could write an unmarked cone basis over
  owned records only with the same internal injection; a rebuild of the basis folds the
  history again under the closed gate, which refuses the owned patch. Pre-mark builds that
  support layout 7 ignore the optional `owned-references` entry. This downgrade is unsupported. A refused sync
  response is refused whole, even when only one of its patches is owned (one refused patch
  blocks the admissible patches of the same response). The caller gets
  `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, sync status events end in `failed` and never report
  `applied` or `complete`, and the state and frontier do not change, so the refused history
  stays eligible for a later sync. Refused patches are not persisted locally: a later sync
  can admit them only while the peer still has them. A refused checkpoint or replay basis
  stays where it was found. The reducer's op semantics do not read the gate. Cone reads
  (`ConeReadExecutor`) do not hydrate reference records. The CBOR full-state codec also writes `full-v8` for a state with references.
  The cone fold keeps each node's and edge's references in a graph-reference record (cone
  layout 7, which no release wrote), so a cone write basis loads the ownership facts that
  its removal guard needs. The `./advanced` intent builders add `reference.attach`
  (`intent.node.attachReference`, `intent.edge.attachReference`); a live attach publishes
  through `warp.as(writer).execute()`, and an attach on an owner that the write does not
  observe is an unpublished receipt. The package root exports `GraphReference`,
  `OwnedGraphReference`, `LiveGraphReference` and `ReferenceSlotPlurality`;
  `OwnedGraphReference.of` and `LiveGraphReference.of` build references from plain fields.
  The graph-reference error classes stay internal
  ([#1285 ruling](https://github.com/git-stunts/git-warp/issues/1285#issuecomment-7390007454)):
  every graph-reference error carries a stable `code` and `kind`. A malformed or refused
  reference has a code that starts with `E_GRAPH_REFERENCE_` and one of the kinds `invalid`,
  `undecodable`, `non-canonical`, `resolution-mismatch`, `self-owned`, `admission-closed` or
  `owner-unobserved`. A refused ownership change has code `E_REFERENCE_OWNERSHIP_REFUSED`
  and kind `owner-removal`, `endpoint-removal` or `owned-slot-change`. Session replay applies
  the operation ([#1283](https://github.com/git-stunts/git-warp/issues/1283)), so the default
  Git runtime materializes, checkpoints, reopens and repairs
  (`git warp repair --action materialization`) a graph that holds references, with the same
  result as the in-memory reducer. See
  `docs/topics/structural-attachments.md`.
- `warp.as(writer).attempts()` lists the attempts that `reconcile` can answer for that
  writer in this repository ([#1074](https://github.com/git-stunts/git-warp/issues/1074)):
  first the unresolved attempts in attempt-id order, then the final outcomes in finalization
  order. A writer without a grant gets `WarpAccessDenied`. A writer whose process stopped
  after its write published, but before `execute` returned, can find the attempt and ask
  `reconcile` again. Listing and asking change no answer, order or count.
- The `reported` mark is saved only while the attempt record is still unresolved, by a
  compare-and-swap on the record ref ([#1074](https://github.com/git-stunts/git-warp/issues/1074)).
  An `execute` or `reconcile` that saves the mark after a concurrent sweep finalized the
  attempt no longer writes the record back.
- The `/testing` harness has a stated v21 contract
  ([#1250](https://github.com/git-stunts/git-warp/issues/1250), decided on
  [#1122](https://github.com/git-stunts/git-warp/issues/1122)): a new real-Git repository
  per harness at `harness.at`, a `Runtime` open on it, a `close()` that closes the runtime
  before it removes the repository (concurrent calls share one close; after a failed close the next call
  retries the repository removal), and no repository left behind when the runtime does not open. The API topic page
  lists it and says what is implementation; the v21 migration guide summarizes it.
  `RuntimeHarness.contract.test.ts` pins each item. The harness is supported, not unstable.
- `/testing` exports `overrideWarpComposition(access, options)` and its
  `WarpCompositionOverrideOptions` type ([#1249](https://github.com/git-stunts/git-warp/issues/1249),
  decided on [#1122](https://github.com/git-stunts/git-warp/issues/1122)). A test can replace
  the clock, the attempt-id source (a function that returns each 32-character hex id, so a
  package consumer needs no internal class), the retention slot limit and a custody wrapper
  for the Warps that later open with one access port. The packed-artifact smoke writes
  through the installed package with a deterministic attempt source. The seam left
  production composition: the values are a validated `WarpCompositionOverrides` class, and the export refuses an access
  value that is not a `WarpAccessPort` (`E_WARP_COMPOSITION_ACCESS`) and unknown or
  ill-typed options (`E_WARP_COMPOSITION_OVERRIDES`). No other entry point exports it.
  `ObservationCustodyPort.attempts` now declares its generator completion types, so the
  export adds no `public-surface-ratchet` row.
- Release maintainers open the release-prep PR with a body from
  `scripts/release-pr/ComposeReleasePullRequest.ts`. The helper requires the exact number
  of the release goalpost issue (`--goalpost 804`) and writes `Goalpost: #804`, so the
  required `PR Issue Reference` check passes when the PR opens. The body has no closing
  keyword, so the merge leaves the goalpost open. A unit test runs the hosted check's own
  script against the generated body. Ordinary PRs do not change
  ([#804](https://github.com/git-stunts/git-warp/issues/804)).
- Observer-bound Optic reads of node presence and node properties
  ([#1052](https://github.com/git-stunts/git-warp/issues/1052)). `warp.forObserver(observer)`
  returns an `ObservedWarp` for an `ObserverIdentity`, and
  `Optic(view).forPurpose(purpose).node(subject)` or `.node(subject).prop(key)` builds an
  `OpticQuery`. Its `read()` returns an `OpticObservation` that streams `OpticReading` values
  and settles to one `OpticReceipt`, whose status is an `OpticReceiptStatus`: `completed`,
  `cancelled`, `refused`, `failed` or `budget-exhausted`. A completed receipt has no
  `Coordinate` yet. `Warp.close()` cancels the reads it holds and waits for reads that are
  starting.
  The injected port decides each read before anything is read, through the new
  `WarpAccessPort.authorizeRead(request)`. Its `WarpReadRequest` names the graph, observer,
  `Purpose`, question, subject, key and requested `ReadBudget`, so a port can allow one
  subject or property and refuse another. It returns a `WarpReadGrant` or a
  `WarpAccessDenied`. The default `authorizeRead` refuses every read, so an existing port
  must override it to allow reads.
  A node or property read reads the subject's node record only. An edge read reads the edge
  record and its endpoint records, and an `edgesAround` page reads the records described in
  the `edgesAround` entry. No read does repair, checkpoint, fork or whole-state fallback. A reading larger than the granted `bytes` limit ends the read with
  `budget-exhausted`. A reading's size counts its value and every value that its
  `RegisterPlurality` carries (the winner and each sibling). The `work` limit is validated but not enforced yet.
  A granted read can write refs. On a graph that has no refs under `refs/warp/<graph>/`, it
  writes the substrate marker `refs/warp/<graph>/substrate-version`. When writer patches are
  not yet folded into the read cone, it folds them and moves `refs/warp/<graph>/cone/head`.
  The write path writes the same refs. A refused read writes nothing.
  The package root adds the values `Optic`, `ObserverIdentity`, `Purpose`, `ReadBudget`,
  `WarpReadGrant`, `OpticReceipt` and `OpticReading`, and the types `ObservedWarp`,
  `OpticQuery`, `WarpReadRequest`, `OpticReceiptStatus` and `OpticObservation`. `OpticReading`
  is a value export so that a consumer can narrow with `instanceof`.
  Each question an `OpticQuery` builds is a validated, frozen runtime value: a
  `NodeQuestion` or a `NodePropertyQuestion`, both subclasses of `OpticQuestion`. The read
  uses `instanceof` to find the node and property that the question names, and gives
  both to the access port. It then answers a presence reading when no property is named,
  and a property reading otherwise. An invalid question (an empty subject or key, a
  property asked before a node, or a read without a question) throws `OpticQuestionError`,
  a subclass of `OpticError` with code `E_OPTIC_QUESTION`. A read that is given an object
  that is not an `OpticQuestion` throws the same error before the access port decides
  anything. No entry point exports the question classes or `OpticQuestionError`: an
  `OpticQuery` builds the questions, and a consumer identifies the error by
  `code === 'E_OPTIC_QUESTION'`, not by `instanceof`.
  An `OpticReading` reports the concurrency behind its answer in `plurality`, a frozen list.
  A property reading reports a `RegisterPlurality` when writes that did not observe each
  other set the property; the reading's value stays the last-writer-wins value. When the
  node's latest remove made that value stale (the node was removed and added again, and
  nothing set the property after that), the reading reports no `RegisterPlurality`. A presence
  or property reading reports a `LifecyclePlurality` when a remove of the node raced an add
  or an edit. The list is empty when nothing raced, and the read then does not decode the
  stored sibling sets. No entry point exports the plurality classes. A consumer tells the
  entries apart by their `kind` field: `'register'` for a `RegisterPlurality` and
  `'lifecycle'` for a `LifecyclePlurality`.
  `OpticQuery.edge(from, to, label)` asks whether one edge is present. It names the edge
  the way a write does (decision D1 on
  [PR #1273](https://github.com/git-stunts/git-warp/pull/1273#issuecomment-7384588980)), and
  its question is an `EdgeQuestion` (`edge.presence/v1`). The read emits one
  `OpticEdgeReading` with `from`, `to`, `label`, `present` and `plurality`. An edge is present
  when it is alive and both endpoints are alive. A `LifecyclePlurality` reports a remove of
  the edge that raced an add. The read reads the edge record and its endpoint records (two
  records for a self-loop) and charges them to the `records` limit; a smaller limit ends the
  read with a `BudgetExhaustedObservationReceipt` before it reads anything. The
  `WarpReadRequest` of an edge question has `subject` and `key` null and names the edge in
  `edge`, so a port can decide on the edge. `subject` is now `string | null`. An observation
  now yields an `OpticAnswer`, which is an `OpticReading` or an `OpticEdgeReading`; narrow it
  with `instanceof`. `prop(key)` after `edge(...)` throws `OpticQuestionError`: v21 asks no
  property of an edge ([#1277](https://github.com/git-stunts/git-warp/issues/1277)). The
  package root exports `OpticReading` and `OpticEdgeReading` as values, so a consumer can
  narrow with `instanceof`, and adds the type `OpticAnswer`.
  `node(subject).edgesAround()` asks for the edges around one node, in pages
  (`node.edges-around/v1`). Each present edge is one `OpticEdgeReading`, outgoing first and then
  incoming; a self-loop is read once. In each direction, edges come in the order of their first
  add-dot: by writer ID, then by counter. An edge that several writers added comes once, at the
  least add-dot of the first such writer, even when that add was later removed. Within one
  patch, edges come in the order the patch added them, because each add has its own counter.
  Edges that share one legacy add-dot ([#1022](https://github.com/git-stunts/git-warp/issues/1022))
  come in edge-key order instead. The order is the same for every fold
  order, because the adjacency selection index of a node is a function of the edge records.
  `.page(PageSize.of(n))` sets how many readings a page emits; without it a page holds
  `PageSize.DEFAULT` (64). A `CompletedObservationReceipt` now has `coverage`: a
  `CompleteCoverage` when the read reached the end, or a `ContinuedCoverage` whose
  `continuation` reads the next page through `query.resume(continuation).read()`. Every page
  reads at the first page's basis, so later writes do not move a paged read. A continuation
  admits one read: a second resume is refused with `continuation-consumed`, a resume that
  asks another question, observer or purpose with `continuation-binding-mismatch`, a
  continuation from another `Warp` with `continuation-unrecognized`, and any resume after
  `warp.close()` with `continuation-session-closed`. Each resume asks the access port again.
  The `WarpReadRequest` of an `edgesAround` read names only the centre node as `subject`; the
  port does not see each edge or neighbour, and a grant discloses the ID, label and liveness
  of every neighbour.
  A continuation preserves progress, not permission. The first grant's `records` limit caps the
  whole paged read, and every page's records count against it. A resumed page may read at most
  the smaller of the new grant's `records` limit and what is left of the first grant: a narrower
  new grant caps that page, and a wider one does not extend the read. With a first grant of 100
  records and 60 spent, a new grant of 100 or 500 lets the page read 40, and a new grant of 20
  lets it read 20. A grant cannot carry a `records` limit of 0, so a withdrawn grant is a denial,
  and a denied resume is refused. `ContinuedCoverage` is abstract, and its class says what
  stopped the page: a `PageSizeContinuedCoverage` (with `pageSize`) when the page emitted its
  full size, or a `GrantLimitedContinuedCoverage` (with `recordLimit`) when the new grant's
  limit, below what the first grant has left, stopped it. Narrow with `instanceof`; check
  `instanceof ContinuedCoverage` to know only that more pages exist. A grant-limited page
  completes with a continuation at the position after the last one it finished, so a resume under a wider grant
  reads the remaining edges once each, still within what the first grant has left. A page whose
  next record would pass what the first grant has left ends with a
  `BudgetExhaustedObservationReceipt` and no continuation, because the read's allowance is
  spent. Every receipt has
  `bytes`, the bytes charged against the grant, and an `aggregate` `ReadAccounting` (`pages`,
  `records`, `bytes`) up to and including its own page. A reading is charged before it is
  delivered, so a read cancelled while the consumer's `next()` is pending can report bytes it
  never delivered. A refused resume reads nothing and counts no page: when the `Warp` issued
  its continuation, the receipt reports the aggregate of the receipt that issued it, a
  snapshot that a later page can exceed; a continuation from another `Warp` reports the
  default of one page with zero records. Edge readings carry no value, so an `edgesAround` page reports `bytes: 0`, and
  the `bytes` limit does not end it. A page reads the node record, then for each direction it
  charges the hash and ordinal roots of the node's adjacency selection directory together
  before reading either (two records even when both are absent). The page walks the ordinal
  tree in chunk order and visits the hash tree to get each reached chunk's block mask. It
  opens blocks and address pages on demand and reads each address page at most once per page.
  A member is one add-dot. The page reads one edge record for each reached member and each
  edge that the member names. It can read the same record more than once when several reached
  members name the edge. An edge that W writers added has one member for each writer,
  so it costs up to W edge-record reads, unless a legacy shared add-dot (#1022) names it again
  at another member of the same writer: each such member adds one read. The page also reads
  the record of a removed edge. It does not read
  the record of an incoming self-loop. It reads one endpoint record for each live edge it
  reaches at that edge's first add-dot, except a self-loop. A page that has emitted its full
  size walks on to the next edge position to tell a continued page from a complete one. This
  read-ahead spends no records when the next edge position is already available. Otherwise
  the page charges the records it needs, within its remaining record grant. Entering the `in`
  direction after `out` charges both `in` roots together. Each opened ordinal child, each hash
  child opened on a cache miss, each bitmap block, and each address page first opened on the
  page costs one record. The page caches up to 64 hash children per direction. An empty mask
  lets the walk advance without opening a block for that chunk. A member with no incident edge
  makes the page fail with `E_CONE_RECORD_CORRUPT`. When the page has spent the session's entire
  record budget, it ends budget-exhausted without a continuation if it needs another record.
  It can complete when it needs none. An invalid page size
  throws `PageSizeError` (`E_PAGE_SIZE`, a subclass of `OpticError`). The package root adds
  the values `PageSize`, `CompleteCoverage`, `ContinuedCoverage`, `PageSizeContinuedCoverage`
  and `GrantLimitedContinuedCoverage`, and the types
  `PageContinuation` and `ReadAccounting`.
- Optic has an explicit traversal aperture ([#1052](https://github.com/git-stunts/git-warp/issues/1052)).
  `node(origin).traverse({ maxDepth: 0 }).read()` requires a matching
  `WarpTraversalReadGrant` and completes with no edge readings, no continuation, and zero
  charged records. Warp captures writer-ref metadata before authorizing the request and
  passes its opaque `revision` to the access port. The request also carries the origin,
  `maxDepth`, direction and label filter.
  Positive-depth traversal is temporarily unavailable, including with direction, label
  or depth restrictions. Warp refuses it after the access decision and before opening the
  cone or reading protected records. This preserves the authorization guarantee across
  receipt counts, budget exhaustion, page boundaries and completion while the
  authorization-aligned read path is designed. The same admission policy applies on resume
  and preserves any existing session accounting.
  The package root adds `TraversalAperture`, `TraversalDirection`, `EdgeLabelFilter`,
  `WarpTraversalReadGrant` and the `TraversalBounds` type. `maxDepth` must be a finite
  non-negative integer. Invalid bounds throw `TraversalApertureError`
  (`E_TRAVERSAL_APERTURE`).
- Add the hermetic contributor test service `docker/docker-compose.hermetic.yml`. It
  builds the slim Node 22 image and mounts no host checkout. Its `network_mode: "none"`
  setting gives its tests no network, so in that service no test can reach the host
  checkout or a real remote. Other services that run the slim image keep their own
  network settings. As a separate guarantee, the slim image build now fails if any
  repository under `/app`, bare or with a working tree, has a Git remote, so the image
  ships with no configured remote.
- `Warp.open(address, access, { logger })` accepts an optional `LoggerPort`, now exported from
  the package root with the `LogFields`, `LogFieldValue` and `WarpOpenOptions` types. The `warn`
  removal policy reports to it, and a logger that throws or rejects cannot affect a write. Without a
  logger, a `Warp` prints nothing. Options that are not a plain object, or that name an unknown
  option, are refused with `E_WARP_OPEN_OPTIONS`, and a logger that is not a `LoggerPort` with
  callable methods with `E_WARP_OPEN_LOGGER`
  ([#1078](https://github.com/git-stunts/git-warp/issues/1078)).
- Add the internal retained graph manifest over the cone basis: a schema-1
  commitment over the record-trie layout, ordinal geometry and writer frontier,
  equal for every fold order that reaches that frontier, plus graph-local
  ordinals (one dot of the node or edge OR-Set) that resolve through one
  bounded 256-counter dot page each. A retained checkpoint and the live head of
  the same basis are one manifest. No persisted record or basis format changes.
  A cone basis whose `records` entry is not a tree now refuses with
  `ConeRecordError` `E_CONE_RECORD_CORRUPT` when it opens. A records root or
  trie directory whose object is not a tree refuses with the same code at the
  first read. Both used to fail with an untyped git-cas error.
  See [Retained graph manifests](docs/topics/retained-manifests.md)
  ([#815](https://github.com/git-stunts/git-warp/issues/815)).
- Add the internal liveness selection plane over the cone basis
  ([#816](https://github.com/git-stunts/git-warp/issues/816), slice S1). The cone fold now keeps
  the live dots of each OR-Set in the new `selection` record family, under "selection geometry v1:
  chunk 65536, block 1024": a directory of the chunks of 65,536 ordinals that have a dot with an
  owner, 256 entries to a page, each with a 64-bit mask of its blocks that have a live member; and
  one record per block of 1,024 ordinals, its members stored as a canonical 128-byte bitset. A patch
  rewrites only the blocks of the dot pages it changes; a patch that only sets properties writes
  none. A stored bitset or mask of the wrong length is refused as corrupt. The record trie moves to
  layout 5. A layout-4 cone head refuses with `E_CONE_LAYOUT_UNSUPPORTED` and is not rebuilt
  automatically: a write to that lane throws and stores nothing, so submit it again after you
  delete the lane's clone-local refs under `refs/warp/<graph>/cone/`; git-warp then folds the lane
  again from the writer chains. A revert does not undo layout 5: older code refuses a layout-5 head,
  so a revert needs the same deletion. No published release wrote layout 4. See
  [Selection blocks](docs/topics/retained-manifests.md#selection-blocks).
- Add internal edge indexes by direction and label to the selection plane
  ([#816](https://github.com/git-stunts/git-warp/issues/816), slice S2). No public API exposes
  them yet. Three edge indexes replace the adjacency pages: `out/<node>`, `in/<node>` and
  `label/<label>`, kept in the same blocks and directories as the liveness index. Each holds the
  representatives of its edges: the least add-dot of each writer that added the edge, which in a
  normal history is the writer's first add of it
  ([#1288](https://github.com/git-stunts/git-warp/issues/1288)). A writer's later re-adds of an
  edge it already added change only the liveness index. A smaller add-dot that arrives later (a
  reused counter, or another writer's patch that carried the dot) replaces the larger one, so every
  fold order gives each block the same members. Node records no longer carry degrees, so an edge
  add no longer rewrites its two endpoint node records. A neighbourhood read resolves each member
  of the marked blocks through the dot address pages to every edge its dot tagged, keeps the edges
  incident to the node, and opens their records, which decide liveness; a legacy dot that tagged
  two edges ([#1022](https://github.com/git-stunts/git-warp/issues/1022)) selects both. The label index has no production reader yet. A marked block
  that is absent or has no members, a member that no add tagged, a member none of whose edges has
  the index's node or label, an edge whose record is absent, or a directory that ends on a full
  page (it lost its next page) refuses with `E_CONE_RECORD_CORRUPT`. A fold that replaces a
  representative also refuses with `E_CONE_RECORD_CORRUPT` when the dot's page does not claim the
  dot for the edge or another edge that the dot tagged has no record, so it never drops a live
  edge from the index. A directory whose entry
  count is a multiple of 256 now ends with an empty page. Edge labels are the only label
  concept; no property values are indexed in v21.0.0. On the F1 workload the whole write falls from
  6,520.5 to 6,237.0 bytes per write (−4.35%). The added plane cost (+1,153.1) is smaller than the
  non-plane cost it removes (−1,436.6). Every representative workload stays within the 10%
  net-write stop: `history-8w` −25.45%, `margins` +5.01% and `edge-upsert` +8.25%. The hub diagnostics grow. At the writer limit, a newcomer
  that sorts first writes 545,650 bytes against 186,752 (+192%), because it now rewrites three
  directories instead of one. 4,096 successive newcomers write 2.91 times the bytes. A listed
  writer whose first edge comes from a populated node, goes into a populated node or uses a
  populated label also rewrites that index's directory from its entry onward, once for each
  chunk of 65,536 of its counters that lands in that index. A writer's first add of an edge
  that another writer added writes three more blocks, once per writer and edge. The topic page
  gives a charging certificate for both costs. `npm run test:selection-cost -- <baseline-ref>` prints
  this cost displacement ledger for each workload, with directory pages rewritten, directory
  bytes, index block bytes and write latency as separate figures. A regression fixture holds the
  directory pages that a newcomer, a listed writer in its own blocks, a listed writer's first
  edge into a populated index, a new block and a new chunk rewrite. The record trie moves to
  layout 6. A layout-5 cone head refuses with `E_CONE_LAYOUT_UNSUPPORTED` and needs the same
  deletion of the lane's clone-local cone refs as layout 4. No published release wrote layout 5.
  A revert does not undo layout 6: older code refuses a layout-6 head, so a revert needs the same
  deletion.
- Store each selection directory in content-defined leaves under one root
  ([#1292](https://github.com/git-stunts/git-warp/issues/1292), #816 slice S3a, #1281 ruling C2).
  Dense pages of 256 entries by rank are gone. A chunk ends a leaf when the first 4 bits of its
  BLAKE3 boundary route are zero, so a leaf holds 16 entries on average. The root lists the leaf
  ends, and the tail records whether a root exists. A new entry rewrites its own leaf, and also
  the new leaf and the root when it is itself a boundary. A mask change rewrites one leaf. No
  other leaf moves, whatever the number of entries. The root grows with the directory (about 8 KB
  with 4,096 generated writer ids), and about 1 new entry in 16 rewrites it. In a directory with a
  root, a lost root, tail or listed leaf, or a leaf that lists an entry of another leaf, refuses
  with `E_CONE_RECORD_CORRUPT`; a directory without a root that lost its tail reads as empty. One
  directory record must decode under the cone record bound (5 MiB, 1,000,000 items): a root holds
  at most 73,842 ends with 64-character writer ids, about 1.18 million entries. A fold that would
  publish a larger root or leaf returns `E_CONE_DIRECTORY_CAPACITY` (receipt reason
  `cone_directory_capacity`) and publishes nothing; the patch stays in its writer chain, and a
  retry or a rebuild of the cone basis meets the same limit. Ordinary workloads do not reach it, but
  a writer chain with gapped dot counters can, through sync; #1344 tracks a directory of more than
  one level. A full read of one directory opens more, smaller records: at 4,097 entries, 244
  records and 215,071 bytes against 17 pages and 181,405 bytes. The hub
  diagnostics fall by about 99%: a newcomer that sorts first at the writer limit writes 3,314
  bytes against 545,650. The mean of 4,096 successive newcomers falls from 273,660.4 to 4,705.3
  bytes per write. Every representative workload stays within 0.5% of its net write: F1 +0.45%,
  `history-8w` +0.17%, `margins` +0.45% and `edge-upsert` +0.36%. The ledger reports the root
  costs apart from the leaf costs. This slice moved the record trie from layout 6 to layout 7.
  The current layout is 8. Layout-6 and layout-7 lane heads refuse with
  `E_CONE_LAYOUT_UNSUPPORTED`. Follow the [archive-first rebuild procedure](docs/operations/README.md#a-cone-write-refuses-with-e_cone_layout_unsupported)
  for an unsupported lane head. The procedure preserves authoritative and retained evidence.
- `Warp.open(WarpAddress.of(GitStorage.root(), name), access)` and
  `warp.as(writer).execute(intent)`: cone writes through persisted observation custody,
  with an injected `WarpAccessPort` and no implicit access. `execute` returns
  `RetainedWriteReceipt`, `UnretainedWriteReceipt`, `UnpublishedWriteReceipt` or
  `IndeterminateWriteReceipt`; only the retained one has a `Coordinate`.
  `AuthoredWarp.reconcile` asks again after an indeterminate or unretained write, and
  `AuthoredWarp.stage` stages text
  ([#1051](https://github.com/git-stunts/git-warp/issues/1051)).
- Add the private causal-cone engine foundation: validated records, incremental
  folding and ingest, admission indexes, concurrency/plurality, scoped bases,
  and a Git record trie with object-session reads and fast-import writes.
  This prepares the final Warp/Optic cutover; it does not expose that API or
  establish repository-lifetime Coordinate retention. The existing capability
  inventory stays unchanged
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).
- Guard executable package exports and reachable declaration capabilities against
  the accepted Optic boundary. Exact legacy allowances must shrink, with a
  built-package witness and merge-base history check; existing public APIs remain
  available until their replacements land
  ([#1050](https://github.com/git-stunts/git-warp/issues/1050)).
  The Coordinate exception checks every parse/serialize overload for opaque text
  signatures, including aliases; an allowed method name cannot expose parts.
  Constructor checks also reject protected construction through inheritance,
  type-only exports and receipt-returned instances.
  Bootstrap history includes every merge parent so a deletion merge cannot
  reset the shrinking inventory.
  Type-declaration and constructor-variable aliases resolve the underlying
  Coordinate class before applying its restrictions; non-class identities refuse
  analysis.
  Intermediate import/export alias names retain Coordinate identity across
  re-export chains, including type-only exports.
- Define the v21 observer-bound Optic implementation contract, including write
  premises, cancellation, page continuation, memo identity, retained Coordinate
  retention, and independently mergeable delivery responsibilities. This is a
  design record; the target API and its acceptance witnesses remain unimplemented
  ([#1049](https://github.com/git-stunts/git-warp/issues/1049)).
- Refuse writes that would extend recorded duplicate-dot damage. A write that
  removes a node or an edge carrying a duplicate dot that the v21 migration
  recorded for the lane is refused with `E_PATCH_REMOVE_SHARED_DOT`. A lane
  whose history already removes a shared dot returns an
  `UnpublishedWriteReceipt` with cause `cone_shared_dot` for every write.
  `repair.` writer ids are reserved (`E_WRITER_ID_RESERVED`). v21.0.0 has no
  supported duplicate-dot repair: the internal repair has no package or CLI
  route ([#1022](https://github.com/git-stunts/git-warp/issues/1022),
  [#1154](https://github.com/git-stunts/git-warp/issues/1154)).
- Add the `git-warp-v20-to-v21` migration. It converts v19/v20 strands to
  immutable ids and per-writer chains without rewriting lane history,
  resolving every legacy dot by origin: a remove tombstones every identity
  its legacy dot denoted in its view. It persists allocation floors, records
  allocation provenance at `refs/warp/<graph>/migrations/worldline`, reports
  duplicate dots and collateral deletions without blocking on them, and
  advances the substrate marker last, so an interrupted run resumes. Ownerless
  strands wait for `--assign-owner`, and a strand whose view cannot be read is
  blocked while the rest of the graph migrates. `--check` reports v20 writes
  that arrived after the migration. No package entry point or CLI command reads
  the recorded allocation provenance in v21.0.0. See
  `docs/migrations/v21/README.md`
  ([#1015](https://github.com/git-stunts/git-warp/issues/1015)).
- Git Warp can run `git repack --geometric=2 -d` through its pinned Git plumbing.
  A Docker integration test verifies that the command reduces the pack count
  and keeps every object readable ([#1100](https://github.com/git-stunts/git-warp/issues/1100)).

### Fixed

- The pre-commit ESLint gate (`scripts/hooks/pre-commit` Gate 1) and the
  IRONCLAD M9 type policy checker (`scripts/ts-policy-check.ts`) now select
  TypeScript files (`.ts`, `.mts`, `.cts`) alongside JavaScript extensions
  (`.js`, `.mjs`, `.cjs`), so staged TypeScript lint violations and source
  policy violations fail locally instead of passing with zero files selected
  ([#1271](https://github.com/git-stunts/git-warp/issues/1271),
  [PR #1487](https://github.com/git-stunts/git-warp/pull/1487)).
- The retained-write cost witness
  (`test/integration/application/RetentionCost.integration.test.ts`) no longer
  fails at random ([#1332](https://github.com/git-stunts/git-warp/issues/1332)).
  It checked one ceiling of 64 loose objects per write, but a write costs a
  fixed base plus 4 objects for each level of its attempt in the git-cas
  reservation trie, and random attempt ids reach level 4 (67 objects) in about
  7% of runs. The ceiling was an observed maximum, not a bound. The witness now
  injects fixed attempt ids that reach levels 1 to 8. It checks that every
  write costs the same base plus 4 objects for each level, and that the base
  is at most 51. The runtime does not change.
- The Mermaid shutdown test (`test/unit/scripts/mermaid-shutdown.test.ts`)
  no longer fails when other heavy Docker work runs on the host
  ([#1295](https://github.com/git-stunts/git-warp/issues/1295)). Before, one
  15-second window covered the Chromium launch, the real render, and the
  browser-shutdown deadline, so a slow launch and render could use all of it.
  Now launch and render have a 120-second bound that ends when the browser
  probe writes its marker. The shutdown phase then has its own 30-second bound,
  which still holds the validator's 10-second shutdown deadline. Each bound
  fails with a message that names its phase. The assertions do not change.
- The ESLint case in `test/unit/scripts/dependency-glob-compatibility.test.ts`
  no longer fails with `spawnSync ... ETIMEDOUT` when other Docker test work
  runs on the host ([#1282](https://github.com/git-stunts/git-warp/issues/1282)).
  It used to start four ESLint processes, each with a 15-second limit, and the
  typed input alone takes about 6 seconds in an idle container. It now lints
  the four inputs in one child process
  (`test/fixtures/eslint-policy-probe.mjs`) that uses the ESLint API, so the
  configuration loads once and the typed program builds once. The four policy
  checks (valid, typed, invalid and ignored input) are at least as strict as
  before. The child has a 120-second limit and is killed with `SIGKILL` when it
  reaches it, and the test then fails with a message that names the limit.
- When `warp.as(writer).reconcile(attempt)` returns an `UnretainedWriteReceipt`
  that names an `attempt`, it now saves the published commit on the attempt
  record and marks the record `reported`, as `execute` does
  ([#1074](https://github.com/git-stunts/git-warp/issues/1074)). Before, a
  record without the mark, for example one whose mark `execute` could not save,
  stayed without the commit and the mark. Each later `reconcile` had to find the
  commit in the writer chain again, and a sweep could finish the attempt and
  remove the record before the caller asked again. The save is
  best-effort. If it fails, the receipt is the same and the record stays
  unmarked. A sweep that read the record before the mark was saved can still
  finish it. A later `reconcile` then finds the commit in the chain only while
  the record exists and the bounded probe reaches it; after a sweep removes the
  record, the outcome is unknown, and `null` does not mean that the write did
  not publish. With final-outcome retention (see Breaking), a sweep that
  finishes the attempt keeps its final outcome, so `reconcile` gives it until
  retention evicts it.
- Index shard writers and readers share one bound, so no writer stores an
  index shard file that its reader refuses
  ([#1159](https://github.com/git-stunts/git-warp/issues/1159)). The bound
  is 16 MiB and 2,000,000 CBOR items, with depth 34 and 1,000,000 entries in
  one container. It applies to the logical bitmap index, node lifecycle and
  node property shards that checkpoints and session materialization retain,
  to the in-memory view index, and to the legacy commit-DAG reader. The depth
  holds every property value that the patch codec reads back: a patch is read
  at depth 32 and adds 3 levels around a value, so a value can be nested 29
  levels deep, and a property shard adds 5 levels around it. A writer refuses
  a shard above the bound with `IndexError` `E_INDEX_SHARD_TOO_LARGE` (bytes)
  or `E_INDEX_SHARD_MALFORMED` (structure). The readers refuse one in two
  ways:
  - The index store (`decodeShard`, `decodeShardAt`, `scanShards`,
    `openShardAt`), which the materialization, property and logical index
    readers use, and the in-memory view index give the same `IndexError`
    codes, also when the content-addressed store refuses a page for its size.
  - The checkpoint neighbourhood reader, and the checkpoint fact reader for
    node lifecycle shards, decode the bytes themselves at the same bound and
    give `MessageCodecError` `E_CBOR_DECODE_BOUNDS`. Bytes that they read
    through `openShardAt` stop there first, with `E_INDEX_SHARD_TOO_LARGE`; a
    checkpoint shard stored as a direct asset stops with
    `E_BYTE_COLLECTION_LIMIT`. The fact reader reads meta and property shards
    through the index store and reports `E_INDEX_SHARD_MALFORMED` there as
    `QueryError` `E_OPTIC_NO_BOUNDED_BASIS` (reason `checkpoint-shard-invalid`).
    The legacy `BitmapIndexReader` reports a refused shard as
    `ShardCorruptionError` (reason `decode_error`) in strict mode, and logs it
    and reads the shard as empty in lenient mode.

  Before, the writer admitted 16 MiB and every reader decoded with the 5 MiB
  default bound: two hub nodes whose ids share a shard key, with 654,322
  neighbours each, gave a checkpoint whose neighbourhood reads failed with
  `E_CBOR_DECODE_BOUNDS`, and the in-memory view index failed on its next
  incremental update. Other repository blobs keep the 5 MiB default.
  Measured decode memory for one file: about 66 MiB of heap for 17.6 MB of
  bitmap entries (782,385 items), and about 205 MiB for 19.4 MB of 2.58
  million small items; a file within the bound holds at most 2,000,000
  items. The property root now has the structure limits of the logical index
  root: depth 34 in place of 64 (its readers enforced 32, so a value nested
  more than 27 levels deep was written but not read back), and 1,000,000
  entries and 2,000,000 items in place of 100,000 and 1,000,000.

  The in-memory view index now refuses at build a shard above the bound. A
  runtime whose view index holds one marks the index degraded and logs only
  the warning `index build failed`; its property and neighbour reads then scan
  the materialized state instead of the index. Before, the view index had no
  bound at build.

  Rollback: a checkpoint written by this version can hold property shards
  that readers before it, v20.0.0 included, refuse for the nodes in them. The
  older readers refuse a shard with more than 100,000 entries in one
  container (the new bound allows 1,000,000), for example a node with more
  than 100,000 properties, or with more than 1,000,000 items, with
  `E_INDEX_SHARD_MALFORMED`. They also decode at
  5 MiB and depth 32, so they refuse a shard above 5 MiB, or one that holds a
  value nested more than 27 levels deep, with `E_CBOR_DECODE_BOUNDS`.
- A neighbour read no longer expands an edge bitmap into an array and a
  `Set` ([#1159](https://github.com/git-stunts/git-warp/issues/1159)). The
  in-memory view index (`LogicalIndex.getEdges`) iterates the bitmap, or
  tests the nodes that the index knows for membership when the bitmap names
  more ids; the legacy `BitmapIndexReader` tests the nodes of the meta shards
  it scans; and the incremental purge of a removed node iterates its peers.
  Memory therefore follows the smaller of the bitmap and the known nodes.
  Result order is unchanged. Before, an admitted edge bitmap of 2^24 + 65,536
  values (3,635 bytes) made `BitmapIndexReader` throw an untyped `RangeError`,
  and one of 2^32 values (925,700 bytes) allocated about 2.5 GiB before it
  failed; a 1 GiB container killed the process. Measured after the change, a
  read of that bitmap against a small graph completes with about 155 MiB of
  resident memory.
- The Roaring bitmap class that the loader returns no longer extends the
  library class ([#1159](https://github.com/git-stunts/git-warp/issues/1159)).
  It wraps one library bitmap and exposes only the declared bitmap members and
  the two boundary statics (`deserialize`, `deserializeAlive`). Before, every
  bitmap was a library instance, so its inherited `deserialize` loaded bytes
  without the shard boundary, including the library's unsafe frozen formats,
  and statics such as `from` and `fromRange` were reachable. No call site used
  them.
- A checkpoint neighbourhood cursor at global id 4,294,967,295 over an edge
  bitmap that holds every id ends the read
  ([#1159](https://github.com/git-stunts/git-warp/issues/1159)). roaring-wasm
  returns a rank modulo 2^32, so the label restarted at its first candidate.
- The slim Node 22 test image makes copied source readable to every user. Before, a host
  umask such as `027` kept file modes like `640` in the image, and tests that run a child
  process as an unprivileged user could not import the source
  ([#1221](https://github.com/git-stunts/git-warp/issues/1221)).
- A clone that holds more than 4,096 writer chains writes again
  ([#1197](https://github.com/git-stunts/git-warp/issues/1197)). Before, a frontier past
  the writer limit, from first writes that new writers made at the same time or from
  writer chains that `git fetch` brought in, refused every write with
  `retention-refused-writer-limit` and the repair `compact_writer_frontier`, which did
  not exist. Custody now retains a write's frontier through shared frontier anchors:
  deterministic commits that group the writer heads by a fixed, versioned bucket of the
  writer ID (63 branches of 63 leaves, at most 63 heads for each commit). Every write
  and every clone over the same frontier shares them, so a write that changes one head
  adds two anchor commits and one carrier, however many writers the graph has, unless
  the writer IDs are chosen to collide in one bucket; then it costs about the same as
  before: one commit for each 63 heads, plus a branch anchor and the carrier (68 commits
  for 4,096 IDs in one bucket when the first head of that bucket moves, against 66
  before; moving its last head adds 3). The
  writer chains, the fold, the readings and the documented `git fetch` recipe do not
  change, and no patch, receipt, dot or tombstone is retired. The cause
  `retention-refused-writer-limit` and the repair `compact_writer_frontier` are gone. A
  new writer ID on a frontier of 4,096 or more is still refused with
  `writer-limit-reached`. One capacity limit remains, separate from that rule: a basis
  frontier is one blob of at most 4,194,304 encoded bytes. A clone whose frontier is
  larger refuses every write by a writer already in it with
  `retention-refused-frontier-limit` and the hint `frontier_limit_reached` (a new
  writer ID gets `writer-limit-reached` first), keeps its history, and truncates nothing; see
  [Release notes](#release-notes) for the limit, the refusal and the recovery. Anchors have no ref of their own, and a reused anchor keeps
  its age, so a `git gc` that runs during a write is not covered, as for the trees in
  #1127. If it deletes a reused anchor before the write's carrier lands, the write
  fails before it publishes. If it marked before the carrier landed and deletes after
  the check before arm, the patch publishes, but its receipt is unretained
  (`settlement-unverified`) or its Coordinate later reports `history-missing`; the
  patch, its dots and the writer chains are not affected. Two writes that build the same
  anchors at once can also fail on a keep-file race when `fastimport.unpackLimit` or
  `transfer.unpackLimit` is lowered (7 of 100 races in a review run, with
  `transfer.unpackLimit=1` in the repository's configuration); the losing write fails
  with an error before it publishes, and no corruption is reported. That failure has no typed
  retryable cause yet ([#1252](https://github.com/git-stunts/git-warp/issues/1252); see
  [Release notes](#release-notes)). The plumbing gives no way to set the limit per process. The
  custody carrier format changes with this; it was not in a release. v21.0.0 is the first
  release that writes it, and it is supported forward-fix only (see
  [Release notes](#release-notes)).
- The package's internal HTTP sync client, which `syncWith` uses, no longer reads a
  response of any size ([#1135](https://github.com/git-stunts/git-warp/issues/1135)).
  v21.0.0 has no public HTTP sync route; see the
  [v21 migration guide](docs/migrations/v21/README.md#http-sync-authentication).
  Before, the client read the whole body with `response.json()`, with no limit on the
  bytes that it read. The client now reads at most 512 MiB (536,870,912 bytes,
  `DEFAULT_MAX_SYNC_RESPONSE_BYTES`) and refuses a larger response before it parses it:
  from a decimal `Content-Length` over the limit, or when the streamed body passes the
  limit, because the header can be absent or wrong. The refusal is a `SyncError` with
  code `E_SYNC_RESPONSE_TOO_LARGE`, and `syncWith` does not retry it. No option changes
  the limit. The limit bounds the bytes that the client reads, not the memory that it
  uses: decoding an accepted response can take several times the response size. The
  limit is at the Node 22 JavaScript string limit that already bounded a response, so it
  refuses no response of ASCII JSON that a Node client could decode before. See
  [Sync: HTTP sync response limit](docs/topics/sync.md#http-sync-response-limit) for the
  measured basis.
- Refuse a `NodeRemove` without `node`, or an `EdgeRemove` without `from`,
  `to` and `label`, with `PatchError` (`E_PATCH_MALFORMED`). Before, the
  reducer dropped such an op without a receipt entry, even when it listed
  observed dots. Stored patches are not affected, because the patch decoder
  already refused these shapes. Sync responses do not pass through that
  decoder: `applySyncResponse` now refuses a whole response that contains an
  ownerless remove and leaves the caller's state unchanged. A remove that
  names its owner and lists no observed dots is still a lawful no-op, and its
  receipt reports `redundant`
  ([#193](https://github.com/git-stunts/git-warp/issues/193)).
- Make `materialize({ receipts: true })`, and `materialize()` without a
  retained earlier state (for example in a fresh clone that fetched the
  writer refs), agree with the patch history on Git storage. With two or
  more writers, a remove could be applied before the add that it observed,
  so a removed node or edge came back in the returned and cached state. A
  full replay still lists receipts in writer order, so such an early remove
  still reports `redundant`, but the element is now removed. A bounded
  checkpoint-tail node or node-property read now gives the same answer as
  `materialize()` after a checkpoint that holds the remove without the add,
  when the removed dot belongs to one element only; a dot that a later patch
  adds to another element is not covered (see the #1120 entry below): each
  node's lifecycle record (`life_XX.cbor`) now lists the tombstoned dots
  that the node's entry holds, and the read checks a tail add against them
  and against the receipt (`life_receipt.cbor`), which still lists only the
  tombstones that no entry holds. A dot that a node entry holds is listed
  only with that node, in the node's shard, so the receipt, the one member
  that is not sharded by node, does not grow with the number of removed
  nodes in the graph. Lifecycle shards and the receipt move to schema 3 (a
  record gains a field; the receipt keys do not change), and schema 2 roots
  are still read. A node that is removed and re-added many times grows its
  own record, as its trie leaf already does. A session seeded from a state
  that holds the tombstone without the add is fixed separately (see the
  #1153 entry below). Earlier
  versions can have stored the wrong state of a full replay in the
  checkpoint and in retained materializations, and the fix does not repair
  them. On an affected repository using the default Git storage
  configuration, close all runtime hosts and their backing storage
  instances. Delete `refs/warp/<graph>/checkpoints/head` and
  `refs/cas/caches/git-warp/materializations`, then reopen and materialize
  from history. A still-open host can retain the wrong state after both refs
  are deleted. The materializations cache ref is shared across graphs;
  preserve all writer refs and history, and close all runtimes using the
  repository. This procedure does not cover custom state-snapshot caches.
  It rebuilds the state from the writer refs, and sync writes no writer
  ref, so it loses every patch that the host received only through
  `syncWith`; where the checkpoint still holds such a patch's effect,
  deleting it discards the only local copy. On such a host, use the
  procedure in the #1153 entry below instead
  ([#1119](https://github.com/git-stunts/git-warp/issues/1119)).
- Refuse a patch in which a remove lists an observed dot that the same patch
  adds to a different element, with `CrossOwnerRemoveError`
  (`E_PATCH_CROSS_OWNER_REMOVE`, a `PatchError`), at the patch decoder and at
  sync ingress. No git-warp writer produces this shape. A remove that lists
  another element's dot from an earlier patch is not refused yet
  ([#1120](https://github.com/git-stunts/git-warp/issues/1120)).
- Refuse a sync response patch whose `ops` is not an array with `PatchError`
  (`E_PATCH_OPS`) again. After
  [#1116](https://github.com/git-stunts/git-warp/pull/1116), `applySyncResponse`
  threw a bare `TypeError` for it. Sync ingress also checks op types again
  before it hydrates ops, as it did before #1116: a patch that carries an
  unrecognised op type, or a canonical-only `NodePropSet` or `EdgePropSet`, is
  refused with `SchemaUnsupportedError` even when that op or another op in the
  patch has malformed fields, or holds a remove that lists a dot that the same
  patch adds to a different element. After #1116 such a patch was refused with
  `PatchError` (`E_PATCH_MALFORMED` or `E_PATCH_CROSS_OWNER_REMOVE`). An op
  element that is `null` or `undefined` and comes before the unrecognised op
  still gives a bare `TypeError`, as before #1116. In every case the whole
  response is refused and the caller's state does not change.
- Refuse to write a node lifecycle receipt (`life_receipt.cbor`) under a schema
  other than 3, the schema that this runtime writes, with `WarpError`
  (`E_INDEX_SHARD_SCHEMA`). A schema-2 receipt can still be read. No git-warp
  writer builds a schema-2 receipt; before, the index encoder would have written
  one unchanged, and so marked a root whose lifecycle shards hold schema-3
  records as schema 2.
- Keep a removed node or edge removed on Git storage when a materialize
  starts from a state that holds the remove's tombstone but not the add it
  observed. Sync applies patches with the in-memory reducer, so a host that
  receives a remove through `syncWith` before its add holds such a
  tombstone, and its checkpoint stores it. A session seeded from that state
  (a checkpoint, a replay basis or a state-cache snapshot), or reopened on
  retained trie roots beside it, copied entries only, so the tombstone was
  lost: the materialized state dropped it, and the element came back in
  `materialize()`, the cached state and `hasNode` when the add arrived
  later, for example by a ref fetch. The bounded checkpoint-tail node read
  already answered removed. The reducer frame now keeps such tombstones
  beside its session: an add of one of their dots arrives tombstoned, as in
  the in-memory reducer, and the projected state lists them again, so the
  next checkpoint, replay basis and snapshot keep them. `materialize()` and
  the cached state now agree with the in-memory reducer, and so does
  `hasNode` once the host has materialized at that frontier. A host that has
  not materialized since the add arrived answers `hasNode` from a bounded
  replay of its writer refs; sync writes no writer ref, so that replay does
  not hold a remove that arrived only through `syncWith`. No trie, state or
  index format changes; the `full-v7` state already stores a tombstone that
  no entry holds. A tombstone that is not a canonical dot (a sync peer's
  malformed remove) is skipped, because no add can carry it. This fix does
  not repair a state that an earlier version (v20.0.0, or a v21 build
  before this fix) stored after such a materialize, in a retained
  materialization or a later checkpoint: there the element is still alive.
  The procedure below applies when a host that received patches through
  `syncWith` reads a removed node or edge as alive, while a host that holds
  every writer ref reads it removed. Verified on Git storage in the default
  configuration, for nodes and edges: close the runtime hosts that use the
  repository; from a peer that has them, fetch the writer refs of every
  writer whose patches this host received through `syncWith`, for example
  `git fetch <peer> 'refs/warp/<graph>/writers/*:refs/warp/<graph>/writers/*'`;
  then reopen the hosts and run `materialize()`. The remove then replays
  from history, the element is removed in `materialize()` and `hasNode`,
  and the next `createCheckpoint()` stores the tombstone. No ref needs to be
  deleted. Do not use the #1119 procedure here: it rebuilds the state from
  the writer refs, which do not hold a remove that arrived only through
  sync, so the element stays alive. Custom state-snapshot caches and HTTP sync were
  not tested. See [Operations: A removed element is alive again after
  sync](docs/operations/README.md#a-removed-element-is-alive-again-after-sync)
  ([#1153](https://github.com/git-stunts/git-warp/issues/1153)).
- A rebuilt cone head no longer names a tree that a concurrent `git gc` deletes, unless
  that GC selects what to delete while the rebuild's fast-import process runs or prunes
  with `--prune=now`. `git fast-import` uses an object that it finds in any pack, a
  cruft pack too, and does not refresh its age. So a cone head rebuilt after it was
  deleted, the recovery for `E_CONE_LAYOUT_UNSUPPORTED`, named an old tree; a GC that
  overlapped the update left the cone head pointing at a missing tree, every later
  `git gc` failed, and the lane could not write until the ref was deleted
  ([#1110](https://github.com/git-stunts/git-warp/issues/1110)). Each fast-import
  program that git-warp runs to build a cone or custody tree now writes its scaffolding
  commit with a random message, so the program always writes a new object that names its
  tree. A GC that selects what to delete after the program ends keeps the tree while
  that commit is newer than the prune date; the ref names the tree long before the
  commit ages past it. A cone ref update that fails because Git removed its tree first,
  for example under `git gc --prune=now`, now gives `ConeStoreUnavailableError`: a write
  returns `UnpublishedWriteReceipt` with `write-basis-unavailable` instead of rejecting
  with a raw `GitPlumbingError`, and the next write builds the tree again. A GC that
  runs while a fast-import process of a cone rebuild runs can still delete a reused
  object; see [Operations: Garbage
  collection](docs/operations/README.md#garbage-collection)
  ([#1127](https://github.com/git-stunts/git-warp/issues/1127)).
- git-warp no longer writes a trust record that its bounded CBOR reader refuses
  ([#1188](https://github.com/git-stunts/git-warp/issues/1188)). Before, a record outside
  the read limits, for example one with a `meta` of more than 5 MiB, was written, and then
  every read of the chain tip failed with `E_CBOR_DECODE_BOUNDS`, so the trust chain could
  not be read or appended to. The trust write now checks the encoded record against the
  same limits as the reader: 5 MiB, depth 32, 1,000,000 items, 1,000,000 entries in one
  container, definite lengths only, and the tag allow-list. A record outside them fails
  with a `TrustError` whose code is `E_TRUST_RECORD_OUT_OF_BOUNDS`, and whose context holds
  the `recordId` and the `reason`, before git-warp stores the record or moves the trust
  ref. git-cas encoding and manifest writes do not change.
  See [CBOR input limits](docs/topics/sync.md#cbor-input-limits).
- The determinism gate scans the TypeScript domain and runs in `npm run lint`
  ([#1084](https://github.com/git-stunts/git-warp/issues/1084)). `scripts/ban-nondeterminism.ts`
  matched only `src/domain/**/*.js`; after the TypeScript conversion that was no file at all,
  so it passed on every tree, and no script or workflow ran it. It now reads every file under
  `src/domain/`, whatever its extension, and refuses to pass (exit 2) when `src/domain` is
  missing, holds no file, or holds a symbolic link. `npm run lint:determinism` runs it, and
  `npm run lint` (pre-push hook and the CI lint job) chains it. The `JSON.stringify` ban now
  matches calls only, as the Semgrep rule `ts-no-json-stringify-in-core` does, and honours that
  rule's 0025B inline quarantine markers; no other ban has an exception, and the unused
  `.ban-nondeterminism-allowlist` mention is gone. The current tree passes: 1045 files scanned.
- git-cas cache entries, workspace leases and their expiry checks use the runtime clock
  instead of the host wall clock. `GitCasRepositoryAdapter` now requires a `ClockPort` and
  passes it to git-cas and to the seek-cursor, sync-replay and cache-diagnostics adapters it
  builds, so every stamp and expiry comparison uses one clock. `GitStorage` supplies the
  default host clock, so applications need no change
  ([#1179](https://github.com/git-stunts/git-warp/issues/1179)).
- The incremental bitmap index now agrees with a full rebuild in two cases where it
  lost data. `addEdge` does not require its endpoints to exist, so a patch can add an
  edge before any patch adds one of its endpoints; the incremental index now indexes
  that edge when the endpoint is added. A node or an edge that one local commit
  removes and then adds again now stays in the incremental index. Before, until the
  next full rebuild, `neighbors()` left out such an edge, and the index marked such a
  node as not alive. A generated multi-writer differential now compares incremental
  updates with full rebuilds after every patch
  ([#192](https://github.com/git-stunts/git-warp/issues/192)).
- A write receipt rebuilt by `AuthoredWarp.reconcile` after an interrupted write now
  reports the same `outcome.races` as the original receipt, rather than none. Retained
  receipts keep their races as durable evidence. `outcome.races` is now always in one
  canonical order, on every receipt, and each race names each writer once, sorted, by a
  valid writer id. A saved race that names an invalid writer id fails closed
  ([#1072](https://github.com/git-stunts/git-warp/issues/1072)).
- A write attempt record in a non-negative integer layout version other than 2 is not read.
  Attempt records live under `refs/warp-local/<graph>/write-attempts/`
  ([#1078](https://github.com/git-stunts/git-warp/issues/1078), under Changed).
  `AuthoredWarp.reconcile` of such an attempt rejects with code
  `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED`, and the error names the ref and the remedy. A record whose layout version is not a non-negative integer cannot be decoded: it
  rejects with `AdapterValidationError`, names no ref, and is kept.
  - Layout 1 came only from clones built from `main` before this fix. Those builds saved it
    under `refs/warp/<graph>/write-attempts/`, which this build does not read: there,
    `reconcile` returns `null` and no error names the ref (see the operator note under
    Changed). So this error names a layout-1 record only after its ref was moved to
    `refs/warp-local/`. Delete only the ref the
    error names: run the `git update-ref -d` command that the error message prints, in the
    repository that holds the graph. That command quotes the ref for the shell, so do not
    retype it from a template. The ref holds only that attempt's recovery record, not graph
    data: a patch the attempt published stays on its writer's chain, and only that attempt's
    receipt is lost. Do not delete the whole `refs/warp-local/<graph>/write-attempts/`
    prefix, which can also hold current attempts. Deleting the ref frees nothing in custody; it abandons that attempt's fate,
    which is harmless at the current unlimited retention capacity.
  - A newer layout came from a newer git-warp. Keep the ref and finish the attempt with that
    build.
  - Any other layout, such as 0, was never written by a release: the record is corrupt. Keep
    the ref and report it.

  The recovery sweep passes over at most one page of these refs without counting them
  against that page, and does not report them yet
  ([#1072](https://github.com/git-stunts/git-warp/issues/1072); reporting is [#1107](https://github.com/git-stunts/git-warp/issues/1107)).
- `AuthoredWarp.reconcile` rejects with code `E_WRITE_CORE_MISMATCH` when a saved write
  attempt record does not rebuild, byte for byte, the receipt core that custody retained for
  it, and names no commit that the writer chain verifies (a record that names one answers
  `IndeterminateWriteReceipt` with that commit instead; #1074 review F-45). The record is altered
  or corrupt, so it is kept. Report it. The sweep does not report it
  yet ([#1072](https://github.com/git-stunts/git-warp/issues/1072); reporting is [#1107](https://github.com/git-stunts/git-warp/issues/1107)).
  - Recovery builds a receipt from the record's races only when custody reports that it holds
    no settlement for the attempt, or when custody's retained core matched the record.
  - In every other case, such as a failed custody read, the attempt stays indeterminate and the
    record is kept. A later ask that can read custody's copy makes the comparison.
  - After custody reports no settlement, recovery calls `settle`, and its outcome stands as
    before: a final outcome such as `evidence-too-large` gives an unretained receipt and removes
    the record, because custody holds no core for those races to disagree with. A `settle`
    conflict is the exception: it answers indeterminate and keeps the record.
  - After custody reports no settlement, recovery trusts the record's races, because custody
    holds nothing to compare them with. So a tampered record's races can be retained. The
    receipt and the retained core then agree, so a rebuilt receipt still never disagrees with
    the retained core.

- Refuse unexpected CBOR tags before decoding peer-controlled repository
  blobs. Only supported Date, bigint, and `Uint8Array` tag encodings are
  accepted; regular expressions, shared references and other tag extensions
  fail with a typed bounds error. Tag 1 now refuses eight-byte integer epoch
  encodings with the owning boundary's typed error instead of a raw TypeError;
  smaller integer and floating epoch encodings remain supported. Existing byte,
  depth and item limits remain unchanged
  ([#1088](https://github.com/git-stunts/git-warp/issues/1088)).
- Run the installed `npm run upgrade` command directly from its compiled
  entry, without rebuilding or deleting the package's `dist` directory.
  Source-checkout operators must run `npm run build` first. The packed smoke
  now covers the npm command and verifies that help and dry-run preserve the
  installed package ([#1136](https://github.com/git-stunts/git-warp/issues/1136)).

- Discover every supported test file recursively under `test/unit/` before
  partitioning the default unit run. New directories no longer need a runner
  allowlist entry. The runner refuses missing, unexpected or duplicate paths
  before starting Vitest and retains the explicit neighbor-provider contract
  ([#1063](https://github.com/git-stunts/git-warp/issues/1063)).

- Restore the private cone engine's bounded concurrent payloads after partial
  retirement, making node and edge record bytes converge across arrival orders
  and persisted reloads. Recovery validates exact source events with at most
  sixteen direct patch reads per affected register; missing or inconsistent
  evidence prevents basis publication. Lifecycle roles recover without I/O
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).

- Refuse register/lifecycle member-family mismatches at cone ownership and
  write boundaries, including evicted evidence and deferred record loads.
  Stored eviction evidence from the wrong family is reported as corrupt
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).

- Preserve evicted cone events' identity, causal qualification, and lifecycle
  role. Reads and writes now report evicted removes and uncertain register
  races; stored overflow retains that evidence without retaining discarded
  property payloads
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).

- Protect retained cone clocks, membership, property registers, dot claims,
  footprints, and captured write/strand bases from caller mutation. Native
  collection accessors return detached snapshots, including nested register
  values; reducer hydration explicitly reads record accessors
  ([#1062](https://github.com/git-stunts/git-warp/issues/1062)).

- Detach retained cone concurrent property values from constructor inputs and
  returned composites so caller mutations cannot change recorded writes.
- Keep acquired cone element effects immutable when later operations update
  the same element; every effect now carries a validated lifecycle event (#1062).
- Compare historical release verification receipts independently of per-run
  elapsed measurements in the regression suite, while retaining raw timing
  evidence and rejecting changes to identity or verification outcomes
  ([#1020](https://github.com/git-stunts/git-warp/issues/1020)).

- Build the COPY-based test runner's context from existing indexed paths and
  their working-tree bytes, excluding untracked and locally ignored files.
  Failed Git inventories and symlinked parent directories stop the run before
  Docker starts. Stage new files before testing them
  ([#1047](https://github.com/git-stunts/git-warp/issues/1047)).
- Make the quarantine graduate-check fail closed. A branch whose merge-base
  with the target cannot be resolved now fails the gate (exit 2) instead of
  skipping it, CI checks out full history and no longer swallows a failed base
  fetch, renames count both their old and new paths (`--no-renames`), and
  touched paths stay byte-exact
  ([#1030](https://github.com/git-stunts/git-warp/issues/1030)).
- Mint above every counter a writer has used, not only the counters in its
  chain head. Chains written before the dot-mint fix could reset their
  counter, so the head can sit below counters already used and an
  unmaterialized write could reuse one. Opening a writer now walks the chain
  back to the last stored allocation floor, mints above the highest counter
  found, and stores the floor at `refs/warp/<graph>/allocation/<writer>`, so
  later opens read only new commits. Floors are clone-local and never enter a
  patch's causal context. Reservations (`reserveAllocation`) persist a counter
  before it is used, and a lost race recomputes the floor so a reservation is
  never reissued ([#1021](https://github.com/git-stunts/git-warp/issues/1021)).
- Mint every new CRDT dot through one per-writer `DotMint` that continues
  above the writer chain's head instead of incrementing whatever version vector
  a caller seeded. Lane writes, `writer().beginPatch`, strand writes and the
  v17 visible-state upgrade share the mint, so a stale or empty caller vector
  no longer lowers the counter below the chain head, and a builder refuses a
  mint for another writer. Strand overlay mints also continue above queued
  intents, so two intents queued before one tick, or a queued intent followed
  by a direct strand patch, no longer commit the same dot. The chain head is
  a safe starting point only for chains written with this mint: a legacy chain
  whose counter was reset by the earlier bug can have a head below counters it
  already used, and an unmaterialized write on such a chain can still reuse
  one. Establishing a persisted allocation floor for legacy chains is
  [#1021](https://github.com/git-stunts/git-warp/issues/1021)
  ([#1013](https://github.com/git-stunts/git-warp/issues/1013)).
- Stop graph-first writers from reusing CRDT dots. `createPatch`, `patch`,
  `patchMany` and `writer().commitPatch` now continue the writer's dot counter
  from its parent patch, and a commit advances the host version vector by every
  dot the patch used instead of by one. Before, a writer that had not
  materialized gave the same dot to nodes or edges in different patches, so
  removing one silently removed the others. Patches already written with
  duplicate dots are not repaired
  ([#995](https://github.com/git-stunts/git-warp/issues/995)).
- Open GitHub Release notes with the version's `CHANGELOG.md` synopsis and its
  compatibility, breaking and migration subsections before the generated PR
  history, which can list superseded intermediate designs. Workflow reruns
  recompose the notes instead of dropping everything above the generated
  history ([#803](https://github.com/git-stunts/git-warp/issues/803)).
- Give release closure a 300-second exact-version visibility window across npm
  and JSR instead of six ten-second polls, which failed while npm was still
  processing an accepted publication. Only not-found, transport and timeout
  lookups retry; authentication and other rejections fail at once. The receipt
  records attempts, elapsed time and the last failure class per registry
  ([#956](https://github.com/git-stunts/git-warp/issues/956)).
- Reject unrecognized `Runtime.strand` options with `E_RUNTIME_STRAND_OPTIONS`
  before reopening the strand, matching `Runtime.fork`. A JavaScript caller's
  `at` field was silently ignored
  ([#1006](https://github.com/git-stunts/git-warp/issues/1006)).
- Strip source comments from the published JavaScript while keeping them in
  the public declarations. The packed payload drops from 3,297,802 to 2,870,940
  unpacked bytes and from 756,533 to 616,005 compressed bytes, restoring room
  under unchanged ceilings that a single new source file had crossed
  ([#1009](https://github.com/git-stunts/git-warp/issues/1009)).
- Report a missing substrate marker as `E_SUBSTRATE_MARKER_MISSING` instead of
  telling the operator to run the v18 migration. A Lane without a marker now
  requires migration only when a writer head is a v18 patch commit. Current
  writer chains fetched without their marker, or refs with no writer patch, get
  the transfer recovery instead. No marker is created over existing refs
  ([#977](https://github.com/git-stunts/git-warp/issues/977)).
- Reject unrecognized `Runtime.fork` options with `E_RUNTIME_FORK_OPTIONS`
  before any strand ref changes. Before, a JavaScript caller's `at` field was
  silently ignored and the strand started at the live coordinate. The error
  names the rejected key and the supported keys. Symbol keys, inherited keys and
  accessor properties are rejected too
  ([#971](https://github.com/git-stunts/git-warp/issues/971)).
- Remove the unused `docker/Dockerfile` alias, whose relative target pointed at
  a nonexistent `docker/docker/Dockerfile.node22-slim`. A source-context test
  now rejects any Dockerfile alias whose target is missing or outside the
  context. Named Dockerfiles and Compose routes are unchanged
  ([#954](https://github.com/git-stunts/git-warp/issues/954)).
- Replace the published lane-wide WARP fetch and push recipes, which deleted a
  clone's unpublished writer chain under `fetch.prune` and published derived
  checkpoint heads. Sync now documents ref ownership and transport per ref
  family. Each clone pushes only its own writer chain and the substrate marker,
  and receives other writers with `--no-prune`, no `+`, an exclusion for its
  own chain, a required marker, and a local checkpoint rebuild. A Docker
  witness runs the documented commands against a bare hub under local, global,
  and remote prune settings
  ([#975](https://github.com/git-stunts/git-warp/issues/975)).

- Retain checkpoints whose retention root set exceeds one Git metadata
  request. git-cas 6.5.12 validates retention targets in ordered windows of at
  most 1000 objects and 64 KiB of cat-file commands, including SHA-256 names,
  so Lanes with roughly 1600 or more live nodes no longer fail with "Workspace
  staged an object but could not establish retention". Missing and mismatched
  targets still block publication ([#958](https://github.com/git-stunts/git-warp/issues/958)).

- Keep Mermaid validation working on macOS hosts whose kernel reports EPERM
  for an owned browser process group that is still exiting. Reclamation now
  polls that group until it disappears within the existing deadline instead
  of failing the docs lint and pre-push gate; EPERM stays fatal elsewhere
  ([#996](https://github.com/git-stunts/git-warp/issues/996)).

- Load the installed CLI in its current Node process instead of starting a
  second Node process, preserving entry selection, arguments, standard streams
  and command-owned shutdown ([#984](https://github.com/git-stunts/git-warp/issues/984)).

- Carry the narrow disposable-library dependency in emitted Runtime declarations
  so strict ES2022 consumers can import the installed package and use close or
  async disposal without a broad ESNext library override
  ([#981](https://github.com/git-stunts/git-warp/issues/981)).

- Capture a coherent observed writer basis before public live writes, advancing
  Lamports beyond inspected patches and retaining frontier evidence with the
  admitted operations across restart ([#957](https://github.com/git-stunts/git-warp/issues/957)).

- Publish checkpoints for more than 64 writer heads through bounded immutable
  Git anchors, retaining every writer and the exact checkpoint frontier. Empty
  anchor trees use the repository's object format in both checkpoint and
  coverage publication ([#990](https://github.com/git-stunts/git-warp/issues/990)).

- Show bounded typed CLI failure causes and cleanup details in human, JSON, and
  JSONL output. Preserve the primary failure identity, refuse private raw cause
  dumps and accessors, terminate cyclic formatting safely, and report signal
  shutdown failures without reporting success
  ([#978](https://github.com/git-stunts/git-warp/issues/978)).

- Create absent refs in both SHA-1 and SHA-256 repositories without assuming
  a 40-digit null object ID. Fresh SHA-256 Runtimes can publish their substrate
  marker and admit Lane writes while stale ref-CAS expectations still refuse
  publication ([#985](https://github.com/git-stunts/git-warp/issues/985)).

- Restore the full locked dependency audit with patched KaTeX 0.18.2,
  smol-toml 1.9.0, and source-map-js 1.2.2 while keeping the existing developer
  tool versions, platform constraints, and runtime dependency graph. Verify
  mathematical rendering, TOML configuration, and bounded indexed source maps
  ([#987](https://github.com/git-stunts/git-warp/issues/987)).

### Security

- Update development dependencies for two new advisories: `semver` 7.7.4 to
  7.8.6 (GHSA-rfgr-cjwv-66j6, moderate) and the locked `vite` 8.3.5 to 8.3.7
  (GHSA-p4f5-76q4-ffq7, critical), which moves `rolldown` 1.2.16 to 1.2.19.
  Vitest reaches `vite`; the repository starts no Vite development server.
  Neither package is in the published dependency tree.
- Update the locked development dependency DOMPurify from 3.4.17 to 3.5.1 for
  GHSA-qm7q-q8h9-jg8q (moderate) ([#1287](https://github.com/git-stunts/git-warp/issues/1287)).
  Only `@mermaid-js/mermaid-cli` reaches it, through `mermaid` and `@zenuml/core`, inside
  their ranges. It is not in the published dependency tree.
- Override `tar` to 8.0.4 under `@mapbox/node-pre-gyp` for GHSA-25mm-r35j-6hgm (high,
  synchronous unpack never completes after a failing entry)
  ([#1262](https://github.com/git-stunts/git-warp/issues/1262)). No 7.x release is patched,
  so the override leaves node-pre-gyp's `^7.4.0` range. Only the development package tracer
  reaches it; it is not in the published dependency tree.
- Update the development dependency `ws` from 8.22.1 to 8.23.1 for GHSA-37g9-w4hg-h9qr
  (high, memory exhaustion through automatic pong responses)
  ([#1257](https://github.com/git-stunts/git-warp/issues/1257)). Only `puppeteer-core`
  reaches it, inside its `^8.22.0` range. It is not in the published dependency tree.
- Move the scoped `minimatch` overrides for `eslint`, `@eslint/config-array`,
  `@typescript-eslint/typescript-estree` and `markdownlint-cli` from 11.0.3 to 11.0.10
  ([#1246](https://github.com/git-stunts/git-warp/issues/1246)), for GHSA-cf2h-pxjq-68xw
  (high, quadratic compile time for long wildcard patterns in 11.0.0 to 11.0.6). The four
  nested copies now dedupe to the hoisted 11.0.10. All are development tools; none is in
  the published dependency tree. minimatch 11.0.7 and later refuse an over-budget
  `**/..` split with a `RangeError` instead of truncating it, so
  `test/fixtures/minimatch-security-probe.mjs` now checks both sides of the budget: a
  split that fits compiles within it, and one that does not is refused.
- Update development dependencies for two new advisories
  ([#1237](https://github.com/git-stunts/git-warp/issues/1237)): `cross-spawn`
  7.0.6 to 7.1.2 (GHSA-ghv9-86vm-4v8m, critical) and the `@vercel/nft` `glob`
  override from 14.0.3 to 14.0.7 (GHSA-qxr8-q827-836c, moderate). Neither
  package is in the published dependency tree.
- Bound the CBOR that git-warp reads through git-cas's CBOR codec. Asset manifests, Merkle
  sub-manifests, bundle descriptors and trust records now pass the same decode limits as
  git-warp's other repository blobs before cbor-x reads them: 5 MiB, depth 32, 1,000,000
  items, 1,000,000 entries in one container, definite lengths only, and the tag allow-list.
  Before, only a blob size limit applied to these blobs, which peers replicate: 10 MiB for
  manifests and sub-manifests, and 64 MiB for bundle descriptors and trust records.
  The `git-warp-v18-to-v19` migration reads legacy manifests with the same limits.
  Encoded bytes are unchanged, so manifest bytes and tree OIDs do not change. A read of a
  refused manifest, sub-manifest or trust record fails with `E_CBOR_DECODE_BOUNDS`; for a
  bundle descriptor, git-cas reports a `BUNDLE_CORRUPT` error whose `meta.originalError`
  is that `E_CBOR_DECODE_BOUNDS` error. git-warp also validates a Merkle root manifest
  before git-cas reads its sub-manifests: at most 10,000 sub-manifest references, unique
  references, contiguous coverage from chunk 0 and at most 1,000 chunks per reference;
  a refused root manifest fails with `E_CAS_MANIFEST_SHAPE`. git-warp limits one stored
  asset to 1,048,576 chunks, at least 64 GiB at git-cas's smallest chunk size of 64 KiB:
  a write of a larger asset fails with `E_ASSET_TOO_LARGE`, and a read of a Merkle root
  manifest that lists more chunks fails with `E_CAS_MANIFEST_SHAPE`. An asset of more than
  1,048,576 chunks that an earlier version stored can no longer be read; read or copy it
  with v20 before you upgrade.
  See [CBOR input limits](docs/topics/sync.md#cbor-input-limits)
  ([#1186](https://github.com/git-stunts/git-warp/issues/1186)).
- `serve()` now passes `allowedWriters` to the HTTP sync server. From v11.0.0 to v20.0.0
  it did not, so the writer list that `.github/SECURITY.md` documents had no effect: the
  server answered a signed request whose frontier named an unlisted writer, and an invalid
  or empty list, or a list without `auth`, did not stop the server from starting. In
  v11.0.0 to v18.2.1 `serve()` was public: on `WarpGraph` in v11.0.0 to v14.16.2 and through
  `openWarpGraph()` in v17.0.0 to v18.2.1, and on `WarpCore` in v15.0.0 to v18.2.1. v18.1.0 to
  v18.2.1 also passed `git warp serve --allow-writer` to it. v19.0.0, v20.0.0 and v21.0.0 publish no
  route to `serve()`; the fix applies when a route is published again. An operator who set `allowedWriters` now gets the documented behaviour: a
  request whose frontier names an unlisted writer gets HTTP 403 `FORBIDDEN_WRITER` in
  `enforce` mode, and an invalid list stops `serve()` at startup. `.github/SECURITY.md`
  now states that the check reads the requester's frontier, that a request with an empty
  frontier passes it, and that `serve()` does not expose the `forbiddenWriterRejects`
  metric ([#1163](https://github.com/git-stunts/git-warp/issues/1163)).
  The list does not limit which patches the server sends; see `.github/SECURITY.md`.

### Packaging

- The published root reaches `Warp` as well as `Runtime`. After #1054 removed the legacy write,
  strand and settlement surface, the ceilings are 1,000,000 compressed bytes, 4,500,000
  unpacked bytes and 1,750 entries. These are local regression alarms, not registry limits;
  they were raised so normal feature growth stops tripping them (#1193).

## [20.0.0] - 2026-10-03

This major release provides the observed-remove membership / node-wide LWW
property-clear interpretation, restores supported node and edge byte attachments,
and bounds allocation and admission work without rewriting authoritative history.
Publication evidence is tracked in [#876](https://github.com/git-stunts/git-warp/issues/876).

Upgrade all readers and writers together, preserve historical receipts with their
original interpreter, and rebuild derived checkpoints from retained patches.
See [v20 upgrade guidance](docs/migrations/v19/README.md#upgrade-v19-to-v20)
and the compatibility section below. Membership compaction preserves evidence;
property reclamation does not establish a constant bound on total metadata.

### Fixed

- Register the existing `checkpoint-basis-unavailable` optic failure cause so
  checkpoint verifier refusals can be represented by typed failure contexts.
  Bounded-basis helpers accept only registered cause identifiers (#895).

- Run the legacy v16-to-v17 upgrade command when invoked through file or
  directory symlinks instead of silently exiting without executing (#900).

- Keep in-memory adapter hash capabilities instance-owned; a successful or failed
  crypto probe can no longer determine another adapter's hashing behavior (#221).

- Retire the unsupported Node20 test script, Compose service and image from
  the advertised matrix; supported Node22, Bun and Deno routes and the public
  Node>=22 engine floor remain unchanged (#951).

- Public-registry release consumers install, verify signatures and execute
  imports and the installed CLI only in an owned COPY Docker image. Image
  preparation shares the closure deadline; validated receipts and diagnostics
  survive removal, and failed export or cleanup refuses verified closure (#922).

- Batch bounded precommit guard readings with at most four concurrent requests,
  share identical property readings within a batch, and preserve ordered refusal,
  captured causal evidence and all-or-nothing intent journal admission (#706).

- ORSet construction validates and snapshots membership collections, and LWW
  registers require admitted runtime event identities. Checkpoint readers
  reconstruct those concepts and refuse malformed registers and explicit metadata
  while preserving supported legacy missing-metadata ordering through checkpoint
  index capture and bounded reads, without changing wire formats (#189).

- Install the Bun test image's reviewed npm dependency graph with `npm ci`
  before copying it into Bun, include every current workspace manifest in the
  install layer, and refuse manifest or installed dependency drift (#865).
  Docker contexts exclude host dependency and Git metadata directories at every
  depth, including nested workspaces.

- Remove vulnerable generic patch tooling from dependency declaration setup.
  Publish complete declarations without replacing an existing target; interrupted
  writes remain private, and write failures can be retried (#948).
  Install the unchanged trailer-codec 2.1.1 declarations through an exact
  version/content check, preserve identical repeats and refuse conflicting
  files without modifying dependency runtime (#948). Competing exclusive-file
  creation uses the same identical/conflicting result without overwriting the
  winning declarations.

- Coverage runs bound instrumented workers and coverage processing to one task
  at a time. Thresholds can rise only after an argument-free full coverage
  command completes every selected file with zero errors and successful
  teardown; failed, incomplete and targeted runs cannot rewrite the ratchet
  (#882). Authorized update intent is carried through Docker command arguments
  rather than depending on npm lifecycle environment in the container. Failed candidate replacement removes the run-owned temporary file so later coverage updates can retry; pre-existing candidates remain untouched.

- Bound Mermaid validation rendering and browser shutdown separately, reclaim
  validator-owned worker/browser processes on success, failure, timeout and
  interruption, and fail the documentation gate if reclamation cannot be
  established. Node Docker images provide Chromium and reap adopted children.
  Completed SVG files alone cannot pass validation (#870).

- VersionVector construction validates writer/counter entries, omits zero
  counters and snapshots caller-owned maps so later mutations cannot corrupt
  causal state (#205).

- Bounded checkpoint-tail node reads honor checkpoint tombstones for late
  arriving adds and refuse unwitnessed adds instead of resurrecting a node
  already removed by the checkpoint (#894).

- Atomic Intent arrays reject descriptors exceeding 16 MiB before allocating
  their complete canonical string or UTF-8 buffer. Exact byte accounting covers
  aggregate members, escaping, Unicode, nested properties and inline binary
  values, including enumerable binary metadata and sparse array holes.
  Overridden getters and circular-reference errors preserve canonical behavior;
  admitted canonical bytes and receipt identities stay compatible (#916).

### Added

- Add `npm run test:deno:smoke` to exercise an installed npm tarball through
  public Runtime writes and observations in COPY-isolated Deno (#118).

- Document native package installation, a disposable Docker CLI, isolated
  contributor checks and source-install Git hook effects in the README (#125).

- Prove opaque session-event retention through public CLI process boundaries,
  exact-frontier candidate settlement, stale-basis refusal and retained source
  evidence. The Docker conformance oracle remains active with Python
  optimization enabled (#869).

- Publish the restored node/edge byte attachment guide and reuse the installed-
  package lifecycle example, with migration, history, concurrency, retention,
  cancellation and failure semantics. Structural ownership remains a separate
  contract and implementation rather than an implied byte capability (#904).

- Define finite structural attachment ownership, preservation, conflict and
  atomicity laws with paper-backed node/edge reference witnesses (#903). The
  executable model is test-only; the public Runtime still exposes opaque byte
  attachments rather than recursive structural ownership.

- Restore public node and edge content observers with frozen owner/metadata, historical streaming, bounded causal projection, and Runtime-owned stream cleanup (#901).

- `Lane.stageContent()` streams bytes into Runtime-owned storage and returns immutable identity, MIME and plaintext-size metadata without publishing a graph write. Worldline and strand lanes share the Runtime's staging provenance and shutdown lifetime. Staging alone does not establish durable attachment retention.
- Advanced `intent.node.attachContent` / `intent.edge.attachContent` and their `clearContent` counterparts support atomic attachment writes through `Lane.write()`. Attach replaces existing content and requires a value staged by the same Runtime. Publication retains the asset with its owner metadata; retained strand replay preserves the attachment intent and retention roots. Invalid owners obstruct the complete write, including owners removed earlier in that write.

- Publish builds now use `@vercel/nft` to prune unreachable emitted JavaScript
  after `tsc`, preserving retained bytes, compiler-selected declarations,
  supported commands, and runtime assets. Runtime roots come from package
  exports and executables plus the explicit CLI and legacy upgrade roots;
  unresolved traces and computed dynamic imports abort before deletion.

- Release Preflight PR comments now include an actual-tarball bundle analysis:
  measured sizes and file count, limit utilization and remaining capacity,
  warnings at 85% and critical headroom at 95%, largest files, payload
  composition, and static file/dependency findings. Reports update one bot
  comment and retain complete workflow evidence, including when gates fail.

- `Lane.write()` now accepts a non-empty ordered array of validated Intents.
  The complete array lowers through one `PatchBuilder`, publishes exactly one
  patch, advances the target publication ref once, and returns one admission
  outcome and one `WriteReceipt`. Validation or lowering failure publishes
  none of the edits.
  Worldline and Strand Lanes share the same contract, including retained
  Strand reopen and settlement. Several `Lane.write()` calls remain several
  independently admitted patches; the overload is not a transaction object or
  admission-window API.
- Atomic array requests are bounded to 50,000 Intents, a 16 MiB canonical
  sequence descriptor, and 50,000 lowered patch operations. The runtime copies
  and freezes caller arrays, binds proposal and law digests to the ordered
  sequence, rejects substituted or appended publication operations, and
  rehydrates retained patches without a canonical singular-Intent
  interpretation as one deterministic primitive sequence.
- `WriteReceipt.intents` exposes every normalized member in lowering order and
  `WriteReceipt.occurrences` exposes one causal occurrence per admitted
  `entity.add` member. The legacy `WriteReceipt.occurrence` convenience remains
  populated only when exactly one entity birth exists, so multiple graph
  subjects are never collapsed into one occurrence.
- The advanced API and CLI now expose a basis-bound entity admission
  inventory. It streams every retained `entity.add` birth exactly once with
  distinct occurrence and representation-subject references, complete initial
  properties, allocation origin, opaque support, and deterministic non-causal
  ordering. A terminal certificate is available only after complete stream
  consumption and binds the Lane, basis, count, selector, and stream digest.
  Empty Lanes certify zero; cancellation, unavailable support, and Strand
  overlays fail closed without a completeness certificate.

### Changed

- Test and benchmark entry points enforce COPY-based Docker execution (#921).
  Direct package commands resolve their installed binaries; watch mode copies
  source edits into its service. Coverage reports and ratchet snapshots survive
  cleanup, with original source identity retained for snapshots. Threshold
  updates require a successful full coverage run and unchanged host config.
  Performance CI copies both revisions into a pinned image, exports raw evidence
  and preserves failure status; owned containers are cleaned up on termination.
  Artifact destinations reject case aliases of Git metadata, dependency trees,
  and tracked files before starting Docker. Cleanup removes uniquely owned
  comparison and Compose project image tags without pruning shared images.
  Manual performance commands export their reports and source identity, forward
  measurement settings, and compare copied clean sibling checkouts without mounts.

- Reopened public writers prepare bounded node-removal observations through the
  journal, bind the captured frontier/context to admission, and publish real
  observed-dot removals (#912). Oversized or unsupported observations refuse
  without a whole-graph materialization fallback. Writer-parent context is
  restored before allocating additions so reopen cannot reuse removed dots.

- GC and checkpoint collection retain all node/edge membership evidence until
  a sufficient retirement contract exists (#911). Applied vectors alone no
  longer authorize dropping tombstones. Dominated property payloads are still
  reclaimed using retained lifecycle boundaries; session-only GC reclaims zero.

- **BREAKING:** Every qualifying node removal immediately clears property
  registers ordered before it, even while concurrent membership keeps the node
  alive. Adds assert membership only. Later-ordered property writes remain
  eligible, and empty observed-dot removals do not clear anything.
- **BREAKING:** Edges now also record their latest remove. An edge property
  written before that remove stays hidden even when a concurrent add, whose
  event id sorts below the remove, keeps the edge alive.
- **BREAKING:** `computeStateHash` changes for graphs where the node rule
  hides a node property that was visible before. The edge rule never changes
  it, because edge properties are not part of the hash. Other graphs hash as
  before.
- `subscribe()` and `watch()` diffs report a node property that the node rule
  hides as removed, and never report a hidden property as set.
- A checkpoint's index root now carries node lifecycle records: per node, its
  latest add, the monotone removal clear, and the event id of every property register that is not hidden.
  A checkpoint-tail node property read uses them, and the node's liveness, to
  answer as `materialize()` does in every delivery order, including a tail
  that removes and re-adds the node and a concurrent writer's tail events
  that sort below the checkpoint's.
- A checkpoint-tail node property read over an index root without those
  records refuses with `E_OPTIC_NO_BOUNDED_BASIS` when the tail adds the node
  (cause `tail-node-add-needs-checkpoint-lifecycle-witnesses`) or writes the
  property or removes the node (new cause
  `tail-property-needs-checkpoint-lifecycle-witnesses`), because such a tail
  event may sort below a checkpoint event it cannot see. A tail that touches
  neither still reads the checkpoint value. Creating a new indexed checkpoint
  recovers the read.
- With the records, a checkpoint-tail node property read still refuses when a
  tail remove may have removed the node's last live add
  (`tail-node-remove-needs-raw-liveness-witnesses`), or when a tail add makes
  a register visible whose value the checkpoint did not store because the node
  was not live there (`tail-node-add-needs-checkpoint-lifecycle-witnesses`).

### Fixed

- Low-level eager and trie membership compaction retains entries and tombstones,
  preventing stale additions from resurrecting removed nodes or edges (#911).
  Existing signatures remain available as no-op preservation calls; they perform
  no retirement or trie reshaping and do not bound retained metadata.

- Targeted content reads apply observed membership-removal dots independently of the declared owner, matching canonical retained-history reduction while charging tombstones against read bounds (#901).

- Retained strand recovery recognizes only complete, valid attachment triples; scalar writes resembling invalid attachment metadata remain scalar and can be reopened (#901).

- Asset staging preserves the original typed producer or validation error when storage wraps it as a stream failure. Unrelated storage failures retain their original error.

- Inline property snapshots reject absent array indexes even when a prototype supplies their values.

- Attachment metadata reports consumed plaintext size under framed encryption,
  independently of ciphertext overhead in CAS receipts. Staging rejects receipts
  returned before full input consumption and still checks unencrypted byte counts.

- Transfer plans retain attachment handles and metadata instead of loading and
  accumulating payload bytes. Existing canonical transfer digest inputs remain
  unchanged; planning no longer requires attachment storage reads (#818).

- Raw Git graph blob reads use the same explicit 64 MiB artifact budget and
  producer-buffer snapshots as semantic asset reads, while preserving empty-blob
  existence checks (#818).

- Remove eager `getContent` and `getEdgeContent` attachment reads from internal
  core, graph, app and query facades; callers use metadata, handles or streams.
  Small fixture assertions collect streams only in bounded test helpers (#818).

- Bound v18 migration patch-tree and Git output collection to 64 MiB; drain
  oversized batch objects in bounded windows while preserving synchronization.
- Reject malformed attachment input and non-byte stream chunks with typed domain
  errors before storage forwarding; finalize rejected producers.
- Snapshot inline property values while charging each binary copy against the
  64 KiB budget, preventing getter changes and caller mutation from bypassing it.
  Validate the resulting snapshot and traverse array indexes directly so changing
  getters and overridden array methods cannot inject invalid values or evade copying.
  Asset limits, plaintext accounting, collectors and direct-content metadata read
  native typed-array lengths rather than caller-shadowable `byteLength` properties.
- Reject new inline binary property writes exceeding 64 KiB in aggregate,
  including nested binary values, before intent copying or patch mutation.
  Larger binary payloads must use streaming content assets (#818).

- Internal artifact collection now requires an explicit byte ceiling and rejects
  overflow before copying the excess chunk. Collection snapshots producer buffers
  instead of retaining mutable aliases; readable stream cancellation releases the
  producer and reader lock. Legacy whole-artifact decoders refuse above 64 MiB,
  while checkpoint optic shards retain their 16 MiB limit (#818).

- Declared attachment sizes are enforced as bytes arrive: storage never receives
  an overflowing chunk, truncation rejects staging, and invalid size declarations
  fail before storage or the producer starts. Producer iteration closes on overflow.

- Attachment reads after checkpoint and Git GC recover from a stale mktree
  process with one fresh-process retry. Broken-pipe and closed-input errors are
  classified at the dependency protocol boundary; unrelated errors still fail.
  This now uses published git-cas 6.5.11 and Plumbing 3.3.2; the temporary
  source-checkout Plumbing patch is removed.

- Staged-file and committed-tree path guards now reject machine-local temporary
  worktree paths as well as personal home paths. A real pre-commit regression
  verifies that cleaning the working copy cannot conceal unsafe staged content.

- Developer hook installation now configures a working-tree-relative hooks path,
  so `npm prepare` (including npm 10 pack) in one linked worktree cannot redirect
  every other checkout to its hook scripts (#891). It repairs legacy absolute
  paths to registered worktrees' `scripts/hooks` while preserving explicit
  custom paths and global, worktree, or command-scoped configuration.

- Skip edge-property rows with invalid runtime identifier or slot fields, consistently across iterators and attachment projections, while retaining their stored registers.

- Validate checkpoint projection property values and preserve absent lifecycle witnesses instead of fabricating invalid birth events.

- Checkpoint property owners now pass runtime `NodeId` validation, including
  rejection of empty and NUL-containing identifiers before key encoding.

- Property keys that cannot be decoded now follow one policy across every
  surface. `\x01` marks a key as edge-owned and `decodeEdgePropKey` then
  demands exactly four `\0`-separated fields, but nothing validated that
  shape on the way in and the read paths disagreed on what to do about it:
  the node branch resolved an unreadable key to no owner and hid the row,
  while `attachmentRecords()`, `edgeProperties()`, `edgePropertiesFromMap()`
  and `edgePropertiesFromState()` threw and took the whole read with them.
  Readers now skip such a key, matching what the node branch already did, via
  the new `tryDecodeEdgePropKey`; the throwing `decodeEdgePropKey` remains for
  boundaries that can still refuse bad input. Skipping is a read decision and
  never deletes the register — only GC removes one.
  Checkpoint loading refuses a `props[].node` bearing the edge-property
  prefix with `E_CHECKPOINT_INVALID_PROP_OWNER`. The visible projection
  carries node properties only, so that shape is one this library never
  writes and can arrive only through corruption or a foreign writer.
- Keep validated checkpoint lifecycle register evidence private; mutating an
  exposed enumeration snapshot cannot alter subsequent reads or serialization.

- Update the locked development-tool `brace-expansion` resolutions to patched
  versions 1.1.21, 2.1.7, and 5.0.12; retain the full dependency audit gate.

- Garbage collection reclaims node property registers dominated by a retained
  removal clear, including live owners and stale values reintroduced after
  membership compaction. Clear evidence remains retained. Later-ordered writes,
  ambiguous keys, and registers without removal evidence remain intact. Edge registers use retained monotone birth/removal boundaries;
  membership evidence is retained for both nodes and edges. `propertiesPruned` reports the
  reclaimed count. The 25-generation, seven-property churn regression retains
  seven registers and reclaims 168 (#885).

- Validate full-state envelopes and entry keys at the CBOR adapter boundary; preserve supported legacy event defaults.

- Reject full-state property registers with missing or invalid values before hydration.

- Reject malformed persisted property shards during incremental lifecycle updates instead of silently replacing invalid bags.

- Both full-state readers validate every full-v7 lifecycle entry through the
  shared lifecycle decoder before hydration. Invalid event tuples fail with
  structured decode errors instead of default events or raw TypeErrors.

- Lifecycle index builders capture immutable records and floating tombstones
  at construction, so deferred shard emission cannot mix later state mutations
  with earlier property-register witnesses.

- Session reducer diffs no longer expose a lifecycle-hidden node register when
  an older property write loses to it. Before and after values use the same
  lifecycle visibility rule.

- Release promotion probes `@git-stunts/git-warp@latest` explicitly so npm
  default-tag configuration cannot substitute another publication channel.

- Release registry probes decode npm JSON responses and require a structured
  `E404` code before treating a lookup failure as an unpublished package.
  Error descriptions cannot authorize a `latest` publication.

- Release tag decisions validate complete SemVer inputs and compare precedence
  with npm SemVer, including prereleases and precedence-neutral build metadata.
  Unsupported prerelease channels and malformed registry answers fail closed.

- Maintenance releases now inspect their existing npm channel and refuse to
  move it backward or publish when that channel cannot be inspected.
- Release publication shares one non-cancelling concurrency group across tags,
  keeping registry inspection and publication serialized between releases.
- A stable release tag no longer claims the `latest` npm dist-tag
  unconditionally. `latest` is what a bare `npm install` resolves to, so a
  maintenance release of an older major would have moved every new install
  backwards — irreversibly, since a published version cannot be withdrawn, and
  silently, since nothing in the pipeline inspected the dist-tag. A tag now
  claims `latest` only when it is at or above the version the registry serves,
  and publishes under `maintenance-vX` otherwise. The decision refuses rather
  than guessing when the registry cannot be read or answers with no usable
  version, and treats `E404` as a first publish. It lives in
  `scripts/compute-npm-dist-tag.sh` so it is testable rather than trusted.
  `.github/RELEASE.md` already required "an explicit maintenance tag policy
  before publication"; that policy is now written down and enforced, alongside
  a procedure for releasing from a maintenance line.
- Clear the locked dependency audit for Markdown tooling by updating
  `markdown-it` to 14.3.2 and overriding only `markdownlint-cli`'s `js-yaml`
  dependency to 5.4.2. The scoped override bridges the CLI's vulnerable
  `~5.2.1` range; audit thresholds and production dependencies are unchanged.


- Idle Git reader retirement now completes when the child process closes
  before stdin reports its final flush. Storage shutdown no longer waits
  indefinitely for that missing stream event. Requires Plumbing 3.3.1.
- Runtime-backed Reading values now retain their exact named fields instead of
  declaring arbitrary dictionary keys to satisfy the recursive snapshot value
  algebra. Consumer type checks reject undeclared `EntityAdmission` fields,
  while nested snapshot records and arrays remain supported explicitly.
- Entity admission inventory bases now require an unmodified native Map
  frontier and the retained-patch scanner requires the runtime-backed basis
  class. Forged lookalikes, Map subclasses, and own iterator overrides can no
  longer execute caller-owned iteration code or enter an exact-basis scan.
- Ordered cleanup now normalizes non-Error Promise rejections into typed WARP
  failures, attempts every declared cleanup step, and aggregates only explicit
  Error values in deterministic declaration order.
- Entity admission inventory now retains an idempotent cleanup handle for each
  underlying journal cursor independently of its flattened admission iterator.
  Mid-scan rejection, open failure, normal exhaustion, and consumer
  cancellation therefore close the owned cursor exactly once and preserve any
  cleanup failure in deterministic order.
- Entity admission inventory now fails closed on an unmarked v19.1-shaped
  whole-patch footprint. Those retained operations cannot prove whether the
  caller used `entity.add` or equivalent manual node and property edits, so the
  runtime reports `E_ENTITY_ADMISSION_INVENTORY_LEGACY_AMBIGUOUS` instead of
  certifying a fabricated source birth.
- Retained patches carrying an entity-admission marker now rehydrate a
  cascading node deletion as the original singular `node.remove` Intent rather
  than exposing its generated edge removals as an atomic public Intent array.
- Entity admission inventory now closes writer cursors in deterministic
  frontier order and preserves a primary open or scan failure before every
  cursor-cleanup failure instead of exposing a timing-dependent rejection.
- V19 Reading and JSON presenters now preserve a caller-controlled `__proto__`
  key as frozen own JSON data without invoking the legacy object-prototype
  setter or dropping that field from CLI output.
- `Patch` now exposes readonly, runtime-frozen operation, read, write, and
  causal-context snapshots. Validated retained evidence can no longer be
  replaced or causally rewritten through a mutable cloned container.
- `RetainedEntityAdmission.context` is now an isolated frozen vector snapshot,
  preventing inventory consumers from rewriting causal evidence before an
  occurrence is issued.
- Inventory certificates now require a worldline Lane and one matching basis
  across their public basis, evidence Tick, evidence basis, receipt Lane, and
  registered inventory Observer. A completed unrelated Observation can no
  longer acquire a completeness certificate.
- Intent publication validation now runs against the fully built patch before
  the journal can publish it. A mismatched, truncated, or appended operation
  sequence therefore fails without advancing the target ref or losing the
  write receipt after durable publication.
- `WriteReceipt.intent` now types every array input as the immutable normalized
  snapshot the runtime actually retains, even when the caller supplied a
  mutable array.
- Retained atomic sequence replay now preserves entity-admission boundaries
  and original allocation witnesses instead of degrading each entity into
  primitive node and property edits. Auto-allocated subjects therefore remain
  verifiable after Strand settlement gives the target admission a new causal
  dot. A classified empty boundary list likewise keeps a manual
  node-plus-property array from being reinterpreted as an entity birth after
  reopen or Strand settlement.

### Compatibility

- **BREAKING:** Node membership remains observed-remove; every qualifying
  removal also advances a node-wide LWW property clear immediately. Adds only
  assert membership. A property ordered before the retained clear remains
  hidden even if a concurrent add survives. This deliberately clears earlier-
  ordered concurrent writes the remover did not observe. Later-ordered writes
  remain eligible. See `docs/topics/property-reclamation.md` for migration and
  the precise memory guarantee. Automatic GC remains disabled by default.
- Singular `Lane.write(intent)` behavior and its admission-law/digest path are
  unchanged. Atomic arrays reuse the existing writer publication mechanism, so
  existing v19 repositories require no retained-data migration. New patches
  persist an optional, bounded entity-admission classification field. An empty
  field distinguishes a classified manual operation array from an entity
  birth, while an absent ambiguous whole-patch footprint obstructs inventory
  completeness until explicitly migrated or classified.
  Reopened multi-operation Strands recover their ordered primitive graph
  transformation from the retained patch; no caller-owned JavaScript array is
  persisted. Because the Patch stores graph operations rather than call syntax,
  reopen cannot distinguish a canonical single-Intent patch created by
  `write(intent)` from one created by `write([intent])`; its graph
  transformation and one-patch boundary remain intact.
- Materialized state now uses `full-v7`, descriptors use schema 7, and node
  lifecycle shards/receipts use schema 2. Clears are independent of births;
  the reserved pending-removal slot is empty in canonical current state.
  Older descriptors miss or trigger checkpoint replay. Direct `full-v6`
  decoding is refused; legacy `full-v5` decoding remains available without
  invented removal evidence. Rebuild derived checkpoints from patches.
- Public readings and observation/read receipts identify `observed-remove/node-lww-clear` through
  `reducerVersion`; bounded read identities include the same interpretation.
  Upgrade readers and writers together. Old clients replaying identical
  patches can still produce old readings; schema bumps do not fence them.
  Preserve historical hashes/receipts with their original interpreter identity
  and recompute new evidence, rather than relabeling old evidence.
- Lifecycle shards retain clear metadata, subject to existing 16 MiB and
  2,000,000-item bounds. With two properties a live record costs 25 items;
  a cleared record costs 15. Retiring property payloads does not establish
  constant total metadata memory, and does not remove historical Git data.
- Under `.github/RELEASE.md` the visibility, state hash and storage format
  changes above are breaking, so the release that ships them must be a MAJOR
  version.

### Packaging

- npm publication uses an explicit allowlist retaining the five public
  JavaScript/type entrypoints and their dependencies, both published
  executables, legacy upgrade, installer/uninstaller, post-merge hook,
  `README.md`, the v19 migration guide, `docs/READINGS_AND_OPTICS.md`,
  `LICENSE`, and `NOTICE`. `CHANGELOG.md`, topic and operator docs, compiled
  tests, fixtures, maintainer utilities, performance drivers, policy documents,
  and plans stay outside the artifact. Withheld documentation remains in Git;
  retained documents link to it using commit-pinned repository URLs.
- The publish build uses `tsc`, compiler-based declaration pruning, and NFT
  whole-file JavaScript tracing. It retains 161 required declarations and
  excludes 80 executable declarations plus 581 private declarations.
  `dist/bin/` and `dist/scripts/` publish JavaScript only. NFT excludes the
  77 audited unreachable JavaScript outputs without rewriting retained code.
  Maintainer programs use a separate build profile.
- Release and prepack gates reject unrecognized paths and enforce final
  ceilings of **760,000 compressed bytes, 3,300,000 unpacked bytes, and 1,050
  entries**. The inventory boundary tolerates npm 10 prepare output only before
  a terminal schema-valid JSON frame. The external packed-consumer smoke checks
  all public exports and declarations with `skipLibCheck: false`, metadata,
  both executables, private-subpath restrictions, relative imports, hook
  installation, CLI and migration behavior, assets, and documentation links.
- Remove unused direct production dependencies on `boxen`, `chalk`,
  `cli-table3`, `elkjs`, `figures`, `string-width`, and `wrap-ansi`.
  Supported runtime and command imports retain their dependencies.
- Bundle advisories recognize `*`, `x`, and `X` wildcard ranges. Report tests
  enforce descending file sizes and deterministic ties. Release Preflight's
  artifact upload and PR comment actions are pinned to verified commit SHAs.

## [19.1.0] - 2026-08-25

### Release notes

`v19.1.0` turns the retained materialization path from a storm of
per-commit, per-page, per-bundle, and per-ref Git crossings into bounded
history reads, persistent object sessions, ordered trie dependency waves, and
compound git-cas workspace admissions. On the final hosted 65-patch base plus
five-patch suffix corpus, cold Git commands fell from `781` to `50` and
incremental commands from `372` to `60`; CPU medians fell by `67.4%` and
`48.3%`. Warm materialization remained deliberately modest at `30` to
`25` commands and `2.0%` CPU improvement. Every scenario preserved the
same semantic fingerprint and exact `65 / 0 / 5` replay evidence.

The v19 patch, trie, and retained-materialization storage representations are
unchanged. Existing v19 repositories require no migration. Repositories that
still contain retained v18 state continue to require the established one-shot
v18-to-v19 migration before any v19 process opens them.

Two compatibility notes are explicit:

- An omitted `checkpointPolicy` now means `{ every: 64 }`; use
  `checkpointPolicy: null` for the existing explicit opt-out.
- The already-merged `entity.add` and `EntityOccurrence` surface ships as
  an **unofficial, unstable preview**. It is not adopted by Think in this
  release campaign. TypeScript consumers that exhaustively switch on
  `Intent['kind']` must add an `entity.add` arm or stop treating the preview
  union as closed.

The deeply source-anchored architecture, trie-byte topology, benchmark method,
Code Lawyer audit, compatibility matrix, and reproduction commands live in the
[v19.1.0 release witness](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/v19-1-performance-architecture-witness.md).

### Performance

- Retained materialization now joins dependent trie pages and bundles, derived
  index shards and roots, workspace roots, replay/provenance support, the
  descriptor, and the terminal materialization bundle through bounded
  git-cas compound admissions. Logical artifact identity and causal replay
  evidence are unchanged; the optimization amortizes workspace publication
  without turning the physical batch into a domain transaction. In a
  counterbalanced five-run local arm64 comparison against the same git-warp
  commit on the previous git-cas 6.5.9 singleton path, cold Git commands fell
  from `139` to `50` and incremental commands from `149` to `60`; CPU medians
  fell by `35.5%` and `40.6%`, and wall medians by `52.2%` and `49.9%`.
  Warm materialization remained at `25` commands; its small timing movement is
  treated as host noise rather than an improvement. Every run retained the
  exact semantic fingerprint and `65 / 0 / 5` replay evidence. The v19 storage
  format and publication authority are unchanged, so existing repositories
  require no migration. A counterbalanced five-run hosted comparison against
  current `main` independently reproduced `50 / 25 / 60` commands, down from
  `781 / 30 / 372`; hosted CPU medians fell by `67.4%` cold and `48.3%`
  incremental while the warm path moved by `2.0%`. The reviewed
  command ceilings are now `60 / 30 / 72`.
- Retained trie flushes now stage leaf pages, leaf bundles, and branch bundles
  through ordered git-cas write waves instead of one storage operation per
  trie page. The domain boundary caps each serialized leaf wave at 256 items
  and 32 MiB and each same-depth branch wave at 64 items before the Git adapter
  applies its tighter member, object, and byte limits. Stores without the
  optional batch capabilities retain the existing ordered singleton fallback.
  Root identity, publication authority, and the v19 storage format are
  unchanged; existing v19 repositories require no migration. On the hosted
  reference runner, cold/warm/incremental Git commands fell from
  `781 / 30 / 372` to `139 / 25 / 149`; CPU medians fell by
  `57.9% / 1.6% / 32.9%`. A five-run local arm64 comparison reproduced the
  exact command counts and measured CPU improvements of
  `66.4% / 8.0% / 41.3%`. Both comparisons retained exact `65 / 0 / 5`
  replay evidence and identical semantic fingerprints.
- Patch-chain traversal (`PatchDiscovery.loadPatchChainFromSha`,
  `PatchDiscovery.discoverTicks`) now reads chain metadata with a single bulk
  `logNodesStream` history read per chain instead of one `getNodeInfo` call per
  commit. On the Git adapter every `getNodeInfo` call is a `git show`
  subprocess, so materializing a graph previously spawned one subprocess per
  patch commit, serially — O(history × spawn latency) for every read. Patch
  payload reads now run with bounded concurrency (8) while preserving
  chronological order and read-error behavior. When several payload reads fail,
  the error raised is the one belonging to the earliest patch in chain order
  rather than whichever rejected first in wall-clock time, so the failure a
  caller observes is deterministic. Persistences without a usable bulk log
  surface (or commits missing from the bulk read) fall back to the legacy
  per-commit walk and its error surface. Both degradations are logged — a bulk
  read that throws, and a bulk read that succeeds while omitting commits — so a
  silent return to per-commit cost is observable rather than merely correct. Measured as an A/B on two
  fresh copies of one real graph whose largest writer chain holds 745 patch
  commits, three reads and two captures each: median read time went from
  80.0 s to 9.3 s, and median capture from 59.0 s to 17.1 s. Upgrading the
  runtime dependency from `@git-stunts/git-cas` 6.5.5 to 6.5.7 also completes
  the payload half of the fix: on twin disposable copies of the same current
  Think mind, a consumer-level spawn census on this branch fell from 3,205 Git
  child starts to 27. All 3,179 one-shot `git cat-file blob` children became
  zero; two bounded persistent `git cat-file --batch-command` sessions covered
  the object-read path instead. The 54 emitted JSON events had the same semantic
  digest after removing only their per-run timestamps. This is process-topology
  and output-equivalence evidence, not a claim that arbitrary large payloads
  are buffered or that every Git process has been eliminated.

### Changed

- The minimum `@git-stunts/plumbing` runtime dependency is now 3.3.0. The
  performance harness requires its persistent `update-ref` session and carries
  concrete protocol-session types instead of accepting opaque session values.
- The minimum `@git-stunts/git-cas` runtime dependency is now 6.5.10. Because
  git-cas includes its package version in newly written manifest metadata, the
  verified v17 migration-reading fixture's content handle advances with the
  dependency while its legacy equivalence facts remain unchanged. Versions
  6.5.8 and 6.5.10 supply the ordered write-wave and bounded compound workspace
  APIs used by retained trie and materialization publication; previously
  written manifests remain readable.
- `LogNodesOptions` gains `firstParent` and `stopAt`. Chain readers advance by
  first parent and stop at a known boundary, so the history read is now
  constrained the same way: a merge's side branch is never streamed, and the
  read is bounded to `stopAt..ref` rather than running to the root of history.
  Both options are opt-in and default to the previous behaviour.

### Added

- The materialization performance harness accepts a version 2 corpus with
  independent base and suffix patch counts. Version 2 results must replay the
  exact declared patch count, so increasing node payload volume can no longer
  impersonate causal-chain depth. The checked-in comparison now uses 65 base
  nodes across 65 patches and five suffix nodes across five patches. That
  crosses the default 64-patch checkpoint interval and makes the incremental
  scenario exercise a bounded tail. Version 1 remains accepted for historical
  and ad hoc fixtures.
- The v19 performance gate now blocks on Git command counts as well as CPU.
  `benchmarks/v19/policy.json` gains `absolute.gitCommandMedian` per scenario and
  `relative.gitCommandRegressionRatio`, and the gate summary reports head and base
  counts. The benchmark plumbing delegates and counts persistent `cat-file`,
  `mktree`, and `fast-import` sessions, so instrumentation preserves the same
  session topology as production instead of degrading a session-capable adapter
  into one-shot commands. Persistent `update-ref` sessions are delegated and
  counted by the same wrapper. Command counts are structural: they are decided by
  which code paths run, not by how fast the runner is. This is measured rather
  than assumed: the ubuntu-24.04 reference runner and a local arm64 machine report
  identical counts per scenario (1521 / 30 / 1409) despite differing in
  architecture, OS, Node version, and Git version, while their CPU medians differ
  materially. Five measured runs on each machine returned the same count every
  time (MAD 0). The checks therefore carry no noise floor, and the absolute
  ceilings sit about 1.15x above the observed count — tight enough to force review
  of a structural change to the storage path, loose enough to absorb a small
  legitimate addition. On the reference runner, the dependency and benchmark
  plumbing change reduced cold/warm/incremental Git commands from
  2758 / 543 / 2788 to 1521 / 30 / 1409 and CPU medians by
  28.4% / 59.0% / 33.5%. Together the gates catch a subprocess-count regression
  that leaves the CPU envelope untouched.
  Those before/after numbers belong to the preceding one-patch version 1
  compatibility corpus: they measure object and payload traffic, not traversal
  depth, and would not by themselves have caught the per-commit walk fixed
  above. The version 2 release gate adds the independently calibrated 65-patch
  base and five-patch suffix. The first calibrated reference run reported
  `781 / 30 / 372` cold, warm, and incremental Git commands. Ordered retained
  write waves reduce those counts to `139 / 25 / 149`; reviewed ceilings of
  `160 / 30 / 175` preserve about 15% structural headroom. Raw absolute counts
  are not compared across different corpus versions.
- `intent.entity.add({ subject, properties })` creates one entity occurrence and
  its initial payload in a single patch. The lowered patch declares an empty
  read set and exactly one subject write. That declaration describes the
  operands encoded by the patch; it does not prove that the caller made no
  prior graph read to choose the subject or payload. An application-supplied
  semantic subject may intentionally receive more than one occurrence.
  Previously the only
  way to create a node with properties was `node.add` followed by
  `property.set`, which costs two patches and records a self-read on the payload
  patch.
- `PatchBuilder.addEntity(nodeId, properties)` lowers that intent. It requires a
  non-empty payload (`E_PATCH_ENTITY_EMPTY`) and refuses an id the builder can
  already see (`E_PATCH_ENTITY_EXISTS`).
- `intent.entity.addAuto({ namespace, properties })` and the CLI's
  `entity.add` namespace form allocate an opaque subject from the same
  writer-local dot used by `NodeAdd`. Applications without an independent
  semantic key no longer need to mint a timestamp/counter tuple or maintain a
  shadow writer counter.
- Admitted entity `WriteReceipt`s carry an `EntityOccurrence` with the resolved
  subject and opaque occurrence id. `relationTo` uses version-vector context for
  `before`/`after`/`concurrent`; `compare` uses the canonical `EventId` order for
  deterministic listing. Application timestamps remain payload metadata only.
- `intentFromPatch` recovers an entity capture from its persisted evidence: a
  leading `NodeAdd`, property writes on that same node, no repeated key, and a
  recorded footprint of no reads and exactly one write naming the created
  subject. A patch that merely resembles the shape without declaring that
  footprint is not recognised; it falls through to the one-operation rule and
  fails hydration rather than being promoted to a stronger claim.

  Payload keys are ordered canonically at both ends, so two payloads differing
  only in construction order produce identical operations. Property maps are
  built with a null prototype, so a key such as `__proto__` stays ordinary data.

  Scope of these guarantees, stated because the shape is easy to over-read:
  - **Initial payload, not complete entity.** Which fields make an entity
    complete is an application schema concern; the substrate checks only that
    properties exist.
  - **Creation, not lifetime.** An auto-allocated subject's cone is a singleton
    until something else writes the id. `property.set` and `node.remove` remain
    available, so an immutable-entity lifetime is a law an application adopts,
    not one this constructor imposes.
  - **No uniqueness on the lane path.** `E_PATCH_ENTITY_EXISTS` fires only for
    an id the builder can see: added earlier in the same patch, or alive in the
    materialized basis it was opened against. A `Runtime` lane writer has
    neither — nothing on `Runtime` materializes, and one intent lowers to one
    patch — so the guard never fires there. Re-creating a subject is admitted
    on one lane by one writer, across writers sharing a frontier, and by a
    writer opening after the first creation is durable; the join merges them
    into one entity with a multi-patch cone. The guard is a mistake-catcher for
    a directly constructed `PatchBuilder` opened against a materialized state.
    Supplied semantic-subject uniqueness remains the application's invariant;
    substrate allocation is available when no such semantic key exists. Every
    admitted addition still has a distinct substrate occurrence.

### Changed

- **BREAKING:** `checkpointPolicy` now defaults to `{ every: 64 }` instead of
  being disabled. Auto-checkpointing is what bounds replay depth, so leaving it
  off unless a caller opted in made unbounded growth the default: a graph opened
  without a policy replayed every patch since its last explicit checkpoint on
  each materialize, forever, and reads paid for it. Observed in practice at 262
  unreplayed patches, where a single read spawned 5,267 Git subprocesses and the
  backlog grew by two commits per write with no upper bound.

  An omitted policy now takes the default. `checkpointPolicy: null` remains the
  explicit opt-out and is unchanged, so callers that genuinely want no
  compaction keep it by asking for it rather than by forgetting.

  This alters observable write behaviour for any consumer that never supplied a
  policy: such graphs will begin writing checkpoint commits
  once their replay depth reaches or exceeds 64 patches. State hashes are
  unaffected — a checkpoint is a snapshot, not a semantic change.

- Repository lint now rejects personal-home and Darwin temporary absolute
  paths in tracked or unignored text and binary files, and the pre-commit hook
  inspects exact staged additions and modifications rather than mutable
  working-tree bytes. The pre-push hook inspects every outgoing Git object, so a
  later safe branch tip cannot conceal an earlier leaking blob or commit.
  A dedicated required CI lane independently inspects the exact commit tree
  before merge. Contributor doctrine also forbids publishing machine-local paths
  in generated evidence, issues, pull requests, comments, or reviews. Exact-tree
  blob inspection now consumes `git cat-file --batch` through a bounded read
  window instead of materializing the aggregate response, while retaining
  cross-window token detection and fail-closed protocol validation.
- Node and edge content attachment share one staging helper, so the asset
  storage precondition is stated once instead of duplicated per target shape.
- Effect id validation and derivation moved to `PatchBuilderValidation`.
- Permissive `PatchBuilder` effect and property values now use method type
  parameters instead of leaking boundary-level `unknown` into the domain API.
  Runtime validation and accepted JavaScript inputs are unchanged.

### Fixed

- Release preflight now suppresses npm lifecycle scripts during validation-only
  pack dry-runs and reuses its prepared `dist` tree for the packed-artifact
  smoke. The coverage, lint, unit, and consumer-type gates no longer rerun
  through `prepack`; standalone `npm pack` and `npm publish` retain the full
  lifecycle safety gate.
- JSR validation and publication now use a locked `jsr@0.14.3` wrapper with its
  expected Deno `v2.6.7` installed before proof. Classified transport and
  bootstrap failures receive at most three attempts; deterministic package
  validation failures remain single-attempt failures.
- The locked development-tool graph now resolves fixed `brace-expansion`,
  `js-yaml`, `nanoid`, `dompurify`, and `mermaid` releases. A full-graph npm
  audit is now a required CI and release gate instead of a runtime-only
  advisory, while the published runtime graph remains unchanged.
- Docker-backed tests now build from the invoking checkout root instead of a
  parent context with a literal `git-warp/` source path. `npm test` and the
  Node/Bun/Deno matrix therefore test linked worktrees rather than silently
  substituting a sibling checkout. Git metadata is excluded before container
  repository seeding, test images skip unused Puppeteer browser downloads, and
  the default Node image installs the exact lockfile with `npm ci`.
- Content attachment now rechecks the builder lifecycle after asynchronous
  asset staging. Publication that overtakes staging can no longer be followed
  by late property operations or attachment handles on an already committed
  patch.
- Live strand settlement now replays the canonical Intent recovered from the
  published draft patch. An auto-allocated entity therefore keeps the subject
  named by its write receipt, matching settlement after a Runtime reopen.
- Entity occurrence identity and ordering now include their worldline scope.
  Equal writer dots in independent worldlines are concurrent instead of being
  misreported as the same occurrence; cross-worldline lists order the worldline
  before applying canonical `EventId` order.
- Dots and version-vector counters now reject integers beyond JavaScript's exact
  range. `Dot.decode` also rejects counter spellings that `Dot.encode` cannot
  produce, so suffixes, decimal points, exponents, signs, leading zeroes, and
  whitespace cannot alias a canonical Dot. Counter exhaustion fails before
  mutation instead of reissuing a writer Dot and colliding an auto-allocated
  entity subject.
- Version-vector serialization now preserves prototype-named writers such as
  `__proto__` as own data properties instead of invoking inherited object
  setters and silently dropping their causal coordinates.
- `PatchBuilder.addEntity` now enforces the committed-builder lifecycle before
  reading snapshot state or validating entity input, matching every other
  builder mutation.
- Admitted entity receipts now require the occurrence-owned causal coordinate,
  bound to the exact Intent, causal Evidence, lane, and writer for which it was
  issued. The runtime adapter retains no ambient occurrence registry, and the
  domain object owns its comparison and relation behavior instead of accepting
  injected callbacks. Neither an arbitrary `EntityOccurrence` instance nor a
  genuine occurrence transplanted from another receipt can forge authoritative
  receipt identity. Receipt binding records that public writer separately from
  the Dot/EventId writer, so a strand overlay remains a valid causal coordinate
  without impersonating the receipt writer. Evidence canonicalization is
  structurally idempotent without a process-local membership registry, and
  occurrence validation uses the exact frozen Evidence exposed by the receipt,
  so the genuine public pair remains self-authenticating after construction.
- Canonical retention evidence now revalidates policy, reachability, and root
  kind before preserving object identity. A frozen forged prototype cannot
  bypass the same field invariants enforced by `RetentionEvidence` construction.
- Entity occurrence issuance now hydrates the complete published patch as an
  entity capture and binds every normalized payload value, plus any supplied
  subject, back to the requested Intent. A publication callback cannot
  substitute an unrelated node or payload while retaining the original receipt
  Intent.
- Auto-allocated entity receipts now bind the published subject to the
  requested namespace and the published `NodeAdd` Dot. A publication callback
  cannot substitute another subject while retaining the legitimate causal
  coordinate.
- Entity conflict receipts no longer require or accept an occurrence. Only
  `derived` and `plural` outcomes identify admitted entity writes.
- Entity Intent construction and direct PatchBuilder capture now share one
  payload-record boundary: both reject arrays, primitives, and class instances.
  Only plain or null-prototype property records are admitted.
- Entity Intent identity selection treats explicitly `undefined` optional
  `subject` or `namespace` fields as absent, matching ordinary optional-field
  semantics for spread-built inputs.
- Invalid Dot counters now report the enforced positive-safe-integer constraint
  instead of describing the weaker integer-only rule.

### Unofficial preview compatibility

- **`entity.add` widens the `Intent` discriminated union.** `IntentKind` and
  `IntentDescriptor` are not exported by name, but both are structurally
  reachable through `Intent['kind']` and `Intent['descriptor']`, so a consumer
  that switches exhaustively over intent kinds stops compiling. Measured against
  this branch's published surface:

  ```text
  error TS2345: Argument of type '"entity.add"'
                is not assignable to parameter of type 'never'.
  ```

  The runtime surface is purely additive, and this repository's own consumer
  contract (`test/type-check`) still compiles because it does not switch
  exhaustively. The type-level break is nonetheless real for any consumer that
  opted into exhaustiveness checking. By explicit maintainer decision, the
  already-merged surface ships in v19.1.0 as an **unofficial, unstable
  preview**, outside the stable application vocabulary. Consumers should not
  build authority-sensitive production semantics on it yet.

  Migration: add a `case 'entity.add':` arm, or stop treating the union as
  closed.

## [19.0.2] - 2026-07-29

### Release notes

`v19.0.2` makes the safe v18-to-v19 migration observable and unambiguous
throughout long inventories and rewrites. It emits progress for every commit,
keeps terminal rendering bounded without hiding phase, writer, or final
transitions, and prints durable success, authority-change, scratch-verification,
and recovery-ref evidence after the framed application exits.

This patch does not change the v19 runtime API, storage format, package
entrypoints, or application grammar.

### Fixed

- Published inventory and rewrite progress for every migrated commit while
  coalescing only terminal redraws on a bounded cadence.
- Preserved phase, writer, named-step, and final progress at rendering
  boundaries so long migrations no longer appear frozen.
- Printed an explicit post-TUI report with migration status, repository, graph,
  writer count, scratch verification, authoritative-ref change status, and
  recovery-ref prefix.
- Contained terminal and scheduled renderer failures so display I/O cannot
  replace, mask, or asynchronously terminate the migration outcome.

### Documentation

- Added the streaming indexed recursive WARP architecture plan as future design
  evidence; it does not claim that the runtime implementation has landed.

## [19.0.1] - 2026-07-28

### Release notes

`v19.0.1` replaces the unsafe retained-state migrator published in v19.0.0.
Do not use the v19.0.0 migrator on an authoritative repository. The corrected
command discovers every WARP graph, presents version and capacity posture,
asks for confirmation, translates and verifies in disposable repositories,
and promotes through one guarded ref transaction in the same invocation.

This patch does not change the v19 application grammar. Applications must
still replace the removed v18 graph-first API with `Runtime`, `Lane`, generated
`Intent` and `Observer` builders, bounded `Observation` streams, and retained
`Receipt`s before cutting over their authoritative data.

### Fixed

- Made `git-warp-v18-to-v19` discover graph namespaces instead of assuming a
  graph name. A missing selection now reports `Graph not found` and lists every
  discovered graph with its version posture, writer count, and ref count.
- Replaced the two-command rehearsal/apply experience with a one-pass default.
  Interactive execution uses Bijou 7's framed application, displays source and
  scratch capacity, renders per-writer progress, and requires confirmation
  before inventory. `--yes` supports automation; `--dry-run` remains an
  explicitly disposable full rehearsal; `--apply` is only a compatibility
  alias.
- Corrected scratch-space preflight to account for both complete object-store
  bytes and loose-object filesystem allocation. `--scratch-root` places the
  scratch and disposable verification repositories on an operator-selected
  volume.
- Isolated legacy v18 checkpoint decoding behind a migration-only 64 MiB
  encoded-byte ceiling with depth and item limits. Promoted verification no
  longer routes the retained full-state checkpoint through the normal 5 MiB
  application CBOR boundary.
- Batched v18 commit reads, patch-blob reads, and commit writes through
  persistent Git plumbing while preserving exact commit metadata and
  translation order.
- Bounded promoted-repository verification through reopen, disposable append,
  public reading, and Receipt evidence. Failed verification rolls authoritative
  refs back through a guarded transaction while retaining additive recovery
  refs.
- Rechecked every inventoried source ref after scratch verification and used
  compare-and-swap expectations during final promotion so concurrent writer
  movement aborts the cutover.

### Documentation

- Added the complete Git-level migration flow, scratch capacity formula,
  measured Think-shaped rehearsal, recovery-ref posture, one-pass semantics,
  and application-versus-substrate cutover order.
- Added an executable no-hardlink backup and maintenance-window checklist for
  operators, including idempotent `already-current` verification.
- Included the current topic, operation, and v19 migration documentation in npm
  and JSR publication so installed-package README links resolve locally.
- Added the public API class diagram and source anchors for Runtime, Lane,
  Intent, Observer, Observation, Reading, Receipt, and generated SDK ownership.
- Explained Wesley's domain-free compiler role, application-owned renderer
  boundary, pinned installation, generated files, executable `users` fixture,
  and why source generation does not migrate retained Git data.
- Corrected stale settlement guidance: `Runtime.previewSettlement()` and
  `Runtime.settle()` are implemented v19 surfaces with immutable,
  basis-revalidated plans.

## [19.0.0] - 2026-07-27

### Release notes

`v19.0.0` replaces the graph-first v18 application surface with one
intent-and-observer runtime boundary. Applications open `Runtime`, address
causal `Lane`s, write validated `Intent`s, consume bounded `Observation`
streams of `Reading`s, and retain `Receipt`s. Formal coordinates and optics,
receipt inspection, charts, and test harnesses live on explicit package
subpaths rather than widening the root.

This is an intentional breaking release. A repository with retained v18 state
must be migrated once, while all writers are stopped, with the packaged
`git-warp-v18-to-v19` command. The migration rehearses in a disposable
repository before a compare-and-swap promotion and preserves additive recovery
refs. No v18 compatibility runtime remains in the product code.

The exact merged-main Node 22/Linux release gate measured a representative
16-property scan over the authentic approximately 2 MiB migrated-v18 fixture at
31.1% lower cold wall time, 32.1% lower warm wall time, 20.0–21.3% lower
operation CPU, and 46.6% fewer Git commands than published v18.2.1. The
one-shot migration cost is measured and reported separately from steady-state
reads.

### Added

- Added the root `Runtime` value plus type-only contracts for `Lane`, `Intent`,
  `Observer`, `Observation`, `Reading`, `Evidence`, `Tick`, settlement, and
  `Receipt`.
- Added Wesley-generated domain `Intent` and `Observer` builders,
  `Lane.write(intent)`, and `WriteReceipt` results with the public
  `AdmissionOutcome` axis: `derived`, `plural`, `conflict`, and `obstruction`.
  Each variant carries its required typed witness and reports admission rather
  than completed settlement.
- Added synchronous `Lane.observe(observer)` construction, lazy single-execution
  `Observation` streams, strict bounded convenience consumers, and completed
  `ObservationReceipt`s.
- Added persisted `Runtime.fork()` and `Runtime.strand()` lanes plus immutable,
  revalidated `Runtime.previewSettlement()` plans and `Runtime.settle()`
  receipts for speculative workflows.
- Added idempotent `GitStorage.close()` and async-disposal support to release
  local Git and git-cas processes without changing history or retention.
- Added the one-shot `git-warp-v18-to-v19` retained-substrate migrator. It
  inventories without mutation, translates published-v18 blob-backed patches
  through git-cas asset handles in disposable repositories, proves v19 reopen,
  read, append, and receipts, then promotes through a compare-and-swap ref
  transaction while retaining additive recovery refs. Authentic published-v18
  fixtures cover both a small semantic proof and an approximately 2 MiB
  standalone operator sanity check.
- Added the `lint:test-law` gate to reject conditional bare `return;`
  statements in test bodies so skipped assertions cannot masquerade as passing
  tests.

### Changed

- Made `Runtime.open()` the sole production composition root and `Lane` the
  public causal-history handle, replacing `openWarp()`, `Warp`, and `Timeline`
  application vocabulary.
- Kept storage composition behind `Runtime`, moved formal WARP and operator
  inspection exports to the explicit `advanced` and `diagnostics` subpaths,
  and locked npm and JSR publication to the same root, charts, diagnostics,
  advanced, and testing contract. The package root rejects graph-first
  compatibility nouns through the v19 public API boundary audit.
- Moved formal coordinate capture to advanced `captureCoordinate()` so the root
  contracts expose opaque tick and coordinate-reference types but no coordinate
  machinery.
- Bound ticks to the exact timeline runtime that created them and made bounded
  traversal reuse one request-scoped checkpoint basis and tail support index.
- Locked the package root to the v19 facade allowlist so support ports,
  infrastructure adapters, memory helpers, cancellation utilities, sync
  internals, and canonical serialization helpers stay behind explicit subpaths.
- Changed schema:5 checkpoint publication to pin the exact retained
  materialization bundle. Checkpoints, live reads, logical/property index
  pages, replay state, and provenance now share one git-cas representation;
  released legacy Git-tree checkpoints remain readable behind the compatibility
  adapter without enabling new duplicate checkpoint writes.
- Reduced the `diagnostics` subpath to receipt-based `inspectReceipt()`;
  graph-diff and materialized-state helpers are no longer public contracts.
- Moved receipt canonical JSON and ORSet/full-state wire encoding out of
  domain types and storage adapters into infrastructure codec modules; `ORSet`
  no longer exposes `serialize()` or `deserialize()`.
- Raised the coverage ratchet from `92.10%` to `92.62%` after adding targeted
  coverage for bounded query node paging and memory-budget rejection paths and
  removing retired compatibility surfaces.
- Upgraded `@git-stunts/git-cas` to `^6.5.5` so Git-backed materializations can
  use managed `CacheSet` retention, opaque page and bundle handles, and
  persistent Git object sessions.
- Replaced the raw-Git grep check with a TypeScript AST gate that keeps
  git-cas/plumbing imports at the storage composition root and rejects
  WARP-owned CAS coordination, cache implementations, reflection, and direct
  object writers through mutation-tested CI policy.
- Added a Node subprocess gate that completes the blessed property and
  neighborhood Observers across a Runtime reopen under a 64 MiB old-space cap,
  while hard-failing on full materialization or whole-index scans.
- Moved shadow-trie leaf and branch storage from unretained raw Git blobs and
  trees to bounded git-cas pages and composable bundle handles. Production
  storage now shares one git-cas facade with the trie adapter, and the storage
  ownership gate rejects direct raw Git object writers.
- Bounded state-session dirty-page residency with periodic immutable root
  checkpoints. In-progress roots are retained only through a renewable,
  expiring git-cas `CacheSet` workspace, while the page memo is
  operation-local instead of shared across materializations. This bounds
  mutated-page residency only; removal of whole-state projection remains
  tracked by #738.
- Changed cold live-handle resolution to stream only node and edge liveness
  into bounded git-cas pages. Partial materialization handles carry
  `stateHash: null`, cannot masquerade as whole-state snapshots, and avoid
  constructing `WarpState`, adjacency, properties, receipts, diffs,
  provenance, or a state-cache snapshot.
- Changed cold live node-property reads to replay only the requested node's
  `NodePropSet` registers at the partial handle's exact coordinate when no
  retained property root can answer. The targeted reducer keeps only one
  node's winning LWW property bag and does not construct `WarpState`, graph
  adjacency, receipts, diffs, provenance, hashes, or snapshots.
- Changed cold live edge-property reads to prove both endpoints and the edge
  through retained liveness roots, then replay only matching `EdgeAdd` and
  `EdgePropSet` operations at the exact coordinate. The targeted reducer keeps
  one edge's birth event and winning LWW property bag so values from before an
  edge rebirth remain hidden without whole-state projection.
- Changed authenticated sync replay admission to an atomic, graph-scoped
  git-cas `ExpiringSet`. Accepted nonces remain retained for WARP's fixed
  ten-minute acceptance window across process restart, cannot be evicted under
  capacity pressure, and become collectible only after expiry and sweep.
- Changed active and named seek cursors from mutable WARP refs to immutable
  git-cas pages retained by one cache set. Active positions have a 30-day
  pinned lifetime; saved cursors remain pinned until explicitly dropped.
  Reads do not extend retention, and bounded opportunistic sweeps collect
  expired active pages.
- Delegated retained-materialization inspection and repair to git-cas
  `CacheSet.doctor()`, `sweep()`, and `repair()`. `git warp doctor` composes
  physical cache, RootSet, handle, policy, age, size, expiry, and reachability
  evidence with WARP lane and coordinate explanations.
- Delegated reusable trie-page, bitmap-shard, property-shard, and traversal
  residency to the configured storage backend. Domain readers now retain only
  operation-local working maps and opaque handles, while repeated independent
  reads cross the storage port so git-cas owns deduplication and warm-hit
  policy.
- Added a real-repository v19 Observer gate proving property and neighborhood
  observations reopen the same checkpoint materialization bundle and exact
  git-cas pages after `Runtime.close()`. The warm path scans no whole index,
  invokes no full materialization, and reduces no patches already covered by
  the checkpoint.

### Removed

- Removed the `browser` and `legacy` package entrypoints, the graph-first
  compatibility barrel, and their compatibility-only examples and tests.
- Removed the v18 graph-first package exports rather than carrying a deprecated
  second application API through v19.
- Removed migration and cleanup support for unreleased materialization
  descriptor schemas v2 through v4. Schema v5 is the first release contract;
  stale derived-cache entries miss and rebuild from authoritative WARP history.
- Removed checkpoint-schema 2 and 3 upgrade support. The offline bridge accepts
  schema 4 and released schema-5 Git-tree checkpoints, retains their
  authoritative state as a v19 materialization, and discards derived legacy
  index pointers so current page indexes rebuild from authoritative history.
- Removed the WARP-owned mutable state-snapshot index, GitCas state-cache
  adapter, graph-scoped RootSet coordinator, and retention report/repair
  protocol. The v19 CLI replaces `--repair-state-cache` with
  `--repair-materialization-cache`; missing derived bytes are never recreated.
- Removed `SyncAuthService`'s process-local nonce LRU, `nonceCapacity`,
  `nonceEvictions`, and the inert public `auth.wallClockMs` option. Authenticated
  serving now fails closed unless runtime storage supplies durable replay
  protection.
- Removed the `refs/warp/<graph>/cursor/*` protocol and its public ref builders.
  v19 intentionally does not migrate these operator-only v18 cursor refs; they
  are ignored as inert state while authoritative graph history remains intact.
- Removed WARP's generic `LRUCache`, cross-cursor `PageCache`, cache-size
  constructor knobs, and cache-shaped trie benchmark variants. The benchmark
  now reports storage reads directly instead of presenting WARP-local hit,
  fault, and eviction counters as physical-cache evidence.

### Fixed

- Prepared each Observation's timeline basis once, reused one coordinate optic
  across its readings, and cached the immutable checkpoint basis for captured
  coordinates. Live optics remain uncached so they continue to observe current
  history.
- Reused repository-scoped Git object sessions across immutable history and
  CAS operations, then closed history, materialization, and CAS owners at
  application, CLI, migration, and test boundaries. This removes repeated
  `cat-file` and `mktree` process startup without leaking subprocesses.
- Replay-store failures now produce a stable `REPLAY_STORE_UNAVAILABLE` HTTP
  503 result without exposing adapter errors. Replay retention also sweeps
  opportunistically on authenticated traffic at a bounded ten-minute cadence.
- Live exact node-property reads now retain collision-safe property shards as
  an independently addressed materialization root. Each node uses its full
  BLAKE3 route key and a deterministic schema-v2 entry-bag envelope; writes and
  reads enforce a 16 MiB shard ceiling, while reads also bound CBOR structure
  before decoding. Git-backed runtimes resolve one shard through exact `git-cas`
  bundle lookup and release the acquisition without replaying patches, hydrating
  `WarpState`, or populating a WARP-owned property cache. Newly built property
  roots, once assembled, remain pinned by the operation workspace until final
  promotion.
  The flat property-root profile also rejects more than 100,000 shards before
  asset staging. Complete materializations record the property root as retained
  or explicitly empty in descriptor schema v5; partial cold-liveness handles
  may mark it unavailable until a property root is built.
- Exact state-cache hits now retain and reopen coordinate-keyed materialization
  descriptors through the `git-cas` cache API. Repeated materialization,
  including through a fresh runtime adapter, resumes the retained node/edge
  trie roots without replaying writer patches already covered by the snapshot.
- Failed state-session reductions release their git-cas-managed workspace;
  successful reductions retain the final materialization before releasing the
  workspace. No in-progress root is left as an abandoned WARP-owned cache.
- Intermediate state-session flushes require a pinned workspace witness before
  accepting and forgetting dirty pages. Terminal pages remain dirty until the
  final materialization returns an anchored retention witness, avoiding a
  redundant terminal workspace publication and cleanup mutation for ordinary
  reads. Workspace leases continue renewing during long projection and final
  retention. Live materialization resolves its coordinate independently of the
  legacy snapshot cache, so disabling that cache cannot bypass final root
  retention.
- Reopened trie inserts now propagate a changed descendant handle through
  every ancestor. Repeated bounded checkpoints no longer lose untouched
  sibling branches after a deep leaf update or split.
- Git-backed state-cache payload trees are now anchored through a graph-scoped
  `git-cas` RootSet before their index record is published, then reconciled
  after publication so live cache entries remain reachable across Git garbage
  collection without retaining evicted entries forever.
- Existing state-cache entries are adopted into the RootSet on ordinary reads,
  and `git warp doctor --repair-state-cache` can rebuild malformed or stale
  retention metadata while reporting payloads that are missing or have the
  wrong Git object type.

## [18.2.1] - 2026-06-30

### Release notes

`v18.2.1` corrects the state-cache materialization path introduced by
`v18.2.0`. Live materialization now uses WARP-owned frontier coordinates for
snapshot lookup and publication, while receipt-producing and diff-producing
reads stay replay-backed so callers receive complete provenance and diff data.

This release also documents the actual boundary: `git-cas` remains storage, and
`git-warp` owns materialization cache policy, replay coordinates, and snapshot
eligibility.

### Fixed

- Live materialization now derives the current writer frontier, checks
  `WarpStateCachePort` for exact and compatible predecessor snapshots before
  replay, and publishes live replay results with their real WARP coordinate.
- Exact state-cache hits now return cached materialization results without
  republishing the same full snapshot back into the cache.
- Live `wantDiff` materialization now bypasses state-cache hits so callers keep
  receiving diff data from replay-backed materialization paths.
- Receipt-producing materialization, including zero-patch empty results, now
  bypasses state-cache reads and writes so callers keep receiving
  replay-derived receipt arrays.
- Live checkpoint fallback replay is now constrained to the requested frontier
  coordinate before publishing a cache snapshot for that coordinate.
- Live checkpoint reuse now verifies the checkpoint frontier is a predecessor
  of the captured live coordinate before seeding state-cache publication.

### Changed

- Corrected CAS-first materialization documentation to describe the actual
  WARP-owned state-cache lifecycle and its full-materialization memory limits.

## [18.2.0] - 2026-06-28

### Release notes

`v18.2.0` introduces the first state-cache memoization components for graph
materialization. The release adds the initial cache port and `git-cas`-backed
adapter groundwork for avoiding redundant projection replay, while keeping WARP
frontier and snapshot semantics inside `git-warp`.

It also starts enforcing `@git-stunts/git-cas` boundary encapsulation across the
repository so WARP-owned state-cache payloads route through the storage library
instead of hand-rolled CAS plumbing.

### Added

- Added initial CAS-first memoization and WARP state-cache components for
  runtime integration work.
- Added `has()` check capability to `BlobStoragePort` and `CasBlobAdapter` to
  support zero-latency CAS interrogations before buffering events.
- Added `docs/topics/cas-first-memoized-materialization.md` to document the
  state-cache materialization lifecycle and its current memory boundaries.

## [18.1.2] - 2026-06-25

### Release notes

`v18.1.2` is a release-hygiene and public-reference patch for the v18.1 line.
It publishes the source-backed reference shelf so package entrypoints, root API
exports, CLI commands, structured CLI error output, and public error classes
are generated from source instead of hand-maintained Markdown.

It also carries the corrected release publication path: merged `release/*` PRs
autotag the exact `main` commit after final preflight, and a JSR scope-member
maintainer manually dispatches the registry publish workflow for that tag.
That keeps GitHub Release evidence, npm publication, and JSR OIDC identity
aligned without relying on bot-dispatched registry publishing.

### Added

- Added a generated source-backed reference topic for package entrypoints, root
  API exports, CLI commands, structured CLI error output, and public error
  classes, plus a docs-topology gate that fails when the reference drifts from
  source.

### Changed

- Updated release automation and maintainer documentation so release autotagging
  stops after creating the tag, while npm and JSR publication run from an
  explicit maintainer-dispatched workflow.
- Added the source-backed reference topic to release guard and documentation
  topology checks so release prep fails if the generated reference is missing.

## [18.1.1] - 2026-06-25

### Release notes

`v18.1.1` is a release-provenance patch for the v18.1 line. It publishes from
the current `main` release state so the public tag includes the documentation
consolidation, current signposts, the upstream `@git-stunts/alfred` timeout
release, and the removal of the old local alfred patch.

The release process now matches that desired outcome: release prep happens on a
`release/*` PR, final preflight runs after that PR lands on `main`, CI creates
the release tag at the merge commit, and the tag dispatches the publish
workflow. Contributor release procedure lives in `.github/RELEASE.md`; the
learning shelf remains `docs/topics/`, while operator workflows live in
`docs/operations/`.

### Changed

- Updated release metadata to `18.1.1` across npm, JSR, the lockfile, and
  private workspace package manifests.
- Updated README, architecture, topic index, contributor docs, and agent
  guidance so the current release and documentation topology point at the
  current shipped truth.
- Moved operator workflows out of `docs/topics/` and into
  `docs/operations/README.md`, keeping the topic shelf focused on learning the
  product model.
- Added `.github/RELEASE.md` as the maintainer runbook for release prep,
  signpost review, automated tagging, publish workflow behavior, and manual
  fallback.
- Added a `Release Autotag` workflow that detects merged `release/*` PRs on
  `main`, runs final release preflight, creates the release tag, and dispatches
  the existing release workflow.
- Updated PR release preflight comments and release-preflight output to describe
  the automated tag-and-dispatch path instead of assuming a local manual tag is
  the happy path.

## [18.1.0] - 2026-06-24

### Release notes

`v18.1.0` is the read-model closeout for the v18 line. `v18.0.0` gave users the
Worldline-first public surface; `v18.1.0` makes the read side structurally
honest by reifying `Optic`, validating coherent coordinate-backed optic reads,
giving observers explicit reading envelopes, and naming the bounded support
contracts that keep reads from falling back to whole-graph materialization.

The release also sharpens the runtime and operator surface around that model:
`GraphDiff`, streaming traversal, stream-first materialization, sync pagination,
signed sync-auth scheme declaration, read-only MCP tools, CAS content encryption
policy, and merge-conflict classification all move previously fuzzy boundaries
into runtime-backed artifacts.

Documentation and release evidence now follow the same rule. The live public
corpus is the root `README.md`, root `ARCHITECTURE.md`, `CHANGELOG.md`, and
`docs/topics/`; release evidence lives in the changelog and executable gates
rather than one-off release packets or retired planning documents.

### Added

- Docs now have a doctrine/runtime alignment ratchet that defines status labels,
  runtime evidence, and release rules for public claims that run ahead of the
  implementation.
- README, Guide, and Advanced Guide now point readers at a teaching-alignment
  audit before treating target WARP doctrine as shipped runtime behavior.
- `GitWarpReceiptEnvelopeBoundary` now freezes the minimal receipt/provenance
  anchor external envelope consumers may depend on without exposing raw debug
  receipt details as protocol truth.
- `BoundedSupportRule` now gives query plans a runtime-backed support law so
  exact entity reads, neighborhood traversals, and wildcard discovery are
  distinguishable before execution.
- `CausalIndexPlan` now carries the query-provider index posture for bounded
  support rules, including the existing provenance entity-patch index family and
  explicit global-discovery fallback.
- `SupportFragmentPlan` now gives bounded query reads a support-scoped fragment
  materialization contract, including coordinate-scoped fragment keys and an
  explicit `global-fallback` posture for discovery queries.
- `GraphDiff` now exposes a first-class comparison diff result for live Lamport
  ranges through `comparison.diff({ from, to })`, without routing through
  wildcard query scans.
- `GitWarpWitnessedSuffixAdmissionShell` now gives suffix import/export an
  observer-readable shell with explicit admission outcomes and replay-bearing
  hologram material instead of a naked patch-list contract.
- A dated TSC Zero agent-merge audit now retires the historical #505/B171
  drift concern by reconstructing PR #73's conflict-resolution scope and
  mapping it to current TypeScript owner modules.
- The CLI now exposes honest `sync`, `serve`, `fork`, `checkpoint`, `gc`, and
  `watch` command families backed by current runtime capabilities, while docs
  keep `export` / `import` and `upgrade` / `migrate` omitted until those
  adapter boundaries exist.
- Conflict analysis pipeline stages now receive an explicit
  `ConflictPipelineContext` instead of the `ConflictAnalyzerService`
  orchestrator, keeping graph access and hashing dependencies narrow.
- Same-writer race coverage now includes isolated runtime handles so the
  accepted outcome is one visible winner plus one retryable writer-ref loss.
- `MergeClassifier` now emits explicit projection, semantic, or governance
  merge labels from runtime-backed merge evidence and is checked against the
  normalized merge conflict corpus.
- Lane, coordinate, and debugger capability authority now has a frozen
  substrate boundary naming `worldline`, `strand`, `braid`, and stable
  coordinate anchors for external protocol consumers.
- The Guide and Advanced Guide now make Observer-first reads the documented
  client posture while explicitly warning that aperture redaction is not
  encryption.
- TTD merge inspection now has a public read-only object-merge protocol with
  precursor, branch footprint, candidate join, obstruction, lowering, policy,
  and classifier evidence.
- Graph traversal now exposes `bfsStream()` and `dfsStream()` async generator
  APIs, with collected `bfs()` and `dfs()` results layered over the same
  traversal path.
- Patch collection for materialization now has stream-first frontier,
  checkpoint, and writer patch APIs, with legacy array collectors reduced to
  stream collection wrappers.
- Materialization now reduces default-runtime patch streams directly and carries
  a deterministic witness that fails if live materialization buffers patch
  entries before reducing them.
- `WarpKernelPort` now names the cohesive WARP kernel persistence contract
  (`CommitPort` + `BlobPort` + `TreePort` + `RefPort`) so domain services no
  longer need anonymous four-port intersections for core graph persistence.
- Sync responses now support an explicit `{ maxPatches, cursor }` page contract
  and return first-class response-shaping metrics for patch count, skipped
  writers, estimated payload bytes, and injected latency observations.
- `WarpOpenOptions` now provides a frozen, runtime-backed open-options boundary
  for runtime graph openers while raw option objects remain accepted at the
  composition boundary.
- Coordinate-backed Optics now expose the public v18 success path:
  `prepareOpticBasis()`, `coordinate()`, and `coordinate.optic()` let
  Worldline-first callers run coherent node and property optic reads from a
  stable coordinate while keeping `openWarpGraph()` and materialize-first APIs
  out of first-use application code.
- `Optic` is now an exported, runtime-backed read-intent noun carrying target,
  coordinate, basis, support, aperture, and translated Continuum evidence
  posture for node, node-property, neighborhood, and traversal reads.
- Observers now carry an optional structural basis and expose deterministic
  accumulation/emission objects (`ObserverBasis`, `ObserverAccumulation`, and
  `ObserverEmission`) alongside the existing projection/query surface.
- Observers now expose `plan()` and `readingEnvelope()` so reusable observers
  and one-shot reads share a source/config plan and emitted reading envelope
  family with witness, shell, budget, plurality, and residual metadata.
- Observer reading envelopes now validate and carry receipt boundary anchors, so
  read surfaces can expose substrate receipt truth without depending on raw
  materialization receipt internals.
- Strand materialization now resolves parent-basis patches from the live
  frontier when the runtime provides `getFrontier()`, so untouched strand
  regions follow parent truth while overlay divergence remains strand-owned.
- `git warp mcp` now starts a local stdio MCP server with a read-only tool
  catalog for graph info, node ids, node properties, edges, and existence
  checks; write-capable tools remain absent until writer/trust policy is
  explicit at the MCP boundary.
- `CasContentEncryptionPolicy` now gives `GitGraphAdapter` an operator-facing
  vault-resolved git-cas encryption boundary for CAS content, including
  current scheme selection, vault verification diagnostics, and legacy scheme
  migration errors.
- The `@git-stunts/trailer-codec` dependency now carries a local
  `patch-package` declaration patch, allowing git-warp to remove the ambient
  trailer-codec shim and casted codec singleton construction.
- A normalized merge-conflict corpus and `benchmark:merge-conflicts` harness now
  classify projection, semantic, and governance conflict cases for future merge
  lifting work.
- `npm run lint` now includes a source-size ratchet that enforces the 500 LOC
  source, 800 LOC test, and 300 LOC tooling caps for new files while keeping
  current over-budget files in an explicit relaxation list.

### Changed

- The old exported `Worldline` read-handle class is now `ProjectionHandle`,
  matching its actual role as a pinned projection/read handle instead of a
  causal-history object.
- Removed the stale `tar` override after current dependent ranges resolve to
  patched `tar@7.5.16`, relaxed the direct `zod` dependency to the current v3
  range, and documented every active `patch-package` patch.
- Updated development dependency locks for the current `npm audit` findings:
  Vite resolves to the patched 8.0.16 line, `tmp` resolves to 0.2.7,
  `brace-expansion` resolves to 5.0.6 where used by markdown tooling, the
  markdownlint CLI resolves to 0.49.x, and the explicit `tar` override now
  points at the patched 7.5.16 release.
- Retired the legacy root `index.d.ts` monolith posture: npm consumers now
  receive generated `dist/index.d.ts` declarations from the TypeScript source
  barrel, while JSR continues to publish `index.ts` directly.
- Patch write docs now state the public visibility contract: `commit()`,
  `writer.commitPatch(...)`, and `graph.patches.patch(...)` only resolve after
  the canonical writer ref advances and reads back at the returned patch SHA.
- HTTP sync auth now declares the signed scheme with
  `x-warp-auth-scheme: shared-secret-hmac-sha256`; peers continue to accept
  legacy HMAC requests without the header during migration, but unsupported
  declared schemes are rejected before HMAC verification.
- The content attachment spec now presents `ContentAttachmentRecord`,
  `ContentAttachmentPayload`, and `GraphContentAttachmentSetOp` as the primary
  storage-plane model while documenting `_content*` keys only as legacy
  compatibility input.
- CRDT tests and diagnostics now use the `VersionVector` and `ORSet` class API
  names directly, with a regression guard preventing legacy helper shim exports
  from returning to the domain modules.
- `EffectSinkPort.deliver()` now returns `DeliveryObservation[]`
  consistently. Custom sinks must wrap single observations in an array; the
  built-in no-op, console, chunk, multiplex, and effect-pipeline surfaces all
  use the array contract so fan-out and single-sink delivery share one return
  shape.
- Removed release-versioned runtime names from `src`: current reducer, state
  projection, patch-op, comparison, transfer, trust, and memory capability
  symbols now use unversioned names, while the v17 golden fixture and generated
  conformance artifacts live under `scripts/v18.0.0/migrations/graph-model/`.
- Reified Optic target validation now treats blank node ids and property keys
  as `E_OPTIC_FAILURE_SCHEMA` schema errors, while missing non-empty node and
  property targets remain ordinary absence results.
- Removed the brittle doctrine/runtime teaching-alignment static text test so
  release CI does not fail on README phrasing instead of runtime behavior.

### Deprecated

- The root package still exports `createV18BoundedMemoryCapabilityReport` as a
  deprecated compatibility alias for `createBoundedMemoryCapabilityReport`;
  versioned compatibility aliases must stay at the package boundary, not inside
  `src`.

## [18.0.0] — 2026-05-25

### Added

- V18 public API now includes `openWarpWorldline()`, a frozen `WarpWorldline`
  handle, `WarpWorldlineOpenOptions`, and `WarpWorldlinePatchBuild` so
  application callers can commit patches and read live, historical, observer,
  and optic views without reaching for graph/materialize-first surfaces.
- V18 public docs now lead with the Worldline-first application path across the
  README, Getting Started, Guide, Readings & Optics, API Reference, CLI Guide,
  Architecture, Advanced Guide, Conceptual Overview, and the new v18 migration
  guide.
- V18 package-surface guards now verify that npm, JSR, the root barrel,
  consumer typecheck, registry metadata, and docs all expose the
  Worldline-first API while keeping graph/materialize surfaces classified as
  compatibility, diagnostic, migration, or substrate tooling.
- V18 release-candidate evidence now records guarded CLI finalization,
  zero-mismatch wet-run proof, runtime-boundary Continuum contract conformance,
  `warp-ttd` generated-family smoke evidence, the retired raw-boundary
  ratchet, remaining public-tag gates, and residual risks.
- V18 migration evidence now includes a deterministic v17 golden graph-history
  fixture bundle, runtime-backed fixture manifest nouns, a manifest JSON
  adapter, and a restore validator that checks real `refs/warp/*` writer heads
  and patch counts in an isolated repository.
- V18 graph-model migration now includes a read-only source inventory
  collector that discovers restored `refs/warp/<graph>/writers/*` refs,
  decodes patch commit trailers, records writer chains and patch descriptors,
  and fails closed with structured inventory notices.
- V18 graph-model migration now includes pure operation lowering from
  successful dry-run plans to runtime-backed, write-ready migration operation
  facts for later scratch writers.
- V18 graph-model migration now includes an explicit scratch writer that
  rejects live graph refs, writes lowered operation commits only under
  `refs/warp-migration-scratch/*`, and advances scratch refs with
  expected-head `git update-ref` calls.
- V18 genesis replay equivalence now includes a scratch promotion gate that
  runs proof comparison, reports first divergence, blocks failed proofs, and
  rejects otherwise-equivalent readings when patch-boundary evidence is
  missing.
- V18 graph-model migration finalization now has a pure safety protocol that
  requires explicit confirmation, passed scratch equivalence, archive ref
  selection, scratch output evidence, and matching live-ref expected head
  evidence before any live ref update can be attempted.
- V18 graph-model migration finalization now includes an archive-preserving
  Git updater that blocks failed safety results, rejects live-ref drift,
  refuses existing archive refs, archives old lineage, and advances live refs
  through expected-head `git update-ref` calls.
- V18 graph-model migration now includes a command-level runner that wires
  dry-run planning, operation lowering, scratch writing, equivalence gating,
  and optional finalization while keeping finalization absent by default.
- V18 graph-model migration finalization now requires runtime conformance
  evidence matching the scratch ref and scratch head, so supplied equivalence
  readings alone cannot promote scratch output to live graph refs.
- V18 graph-model migration closeout now records the remaining raw
  content/property compatibility files and adds an executable audit shape test
  so new raw compatibility boundaries require deliberate review.
- V18 genesis replay migration now includes a pure builder that projects the
  v17 golden fixture manifest into `GenesisEquivalenceReading` facts with
  deterministic boundary evidence.
- V18 graph-model migration now includes a scratch reading builder that reads
  scratch operation commits and projects them into genesis-equivalence facts
  with scratch commit boundary evidence.
- V18 graph-model migration command wiring now accepts reading providers so
  legacy and scratch equivalence readings can be constructed after scratch
  history has been written.
- V18 graph-model migration now includes an adapter-level scratch runtime
  conformance provider that verifies scratch refs still point at their
  expected heads and can be read back into genesis evidence.
- V18 graph-model migration command finalization is now covered with
  command-owned reading providers and scratch runtime conformance instead of
  test-supplied finalization proof.
- V18 graph-model migration command coverage now proves provider-built scratch
  readings still block finalization when legacy and migrated facts diverge.
- V18 graph-model migration command output now includes a deterministic report
  formatter for planning, scratch, equivalence, and finalization evidence.
- V18 graph-model migration now includes a non-finalizing command CLI wrapper
  that writes scratch history, builds command-owned readings, emits the command
  report, and refuses live-ref finalization flags.
- V18 release planning now records explicit public-release blockers for
  production-runtime replay, live finalization CLI design, wet-run fixture
  harnessing, Continuum contract tie-back, and operator release notes.
- V18 planning now records the evidence-backed post-command-CLI replan toward
  production-runtime scratch replay, wet-run fixture harnessing, live
  finalization CLI design, and generated Continuum contract tie-back.
- V18 graph-model migration dry-run work now includes a non-destructive CLI
  runner and request JSON adapter that validate source facts, invoke the pure
  planner, emit deterministic manifest output, and refuse write/apply modes.
- V18 genesis replay equivalence now exposes runtime-backed proof nouns for
  comparison basis, observer-visible reading facts, patch boundary evidence,
  structured mismatches, proof summaries, and success/failure result values.
- V18 genesis replay equivalence now includes compact deterministic fixture
  histories for node lifecycle, edge lifecycle, content metadata, removal
  visibility, multi-writer ordering, and intentional divergence coverage.
- V18 genesis replay equivalence now reports the first deterministic
  divergence as a structured value with mismatch kind, fact identity, field
  path, optional patch boundary evidence, and bounded value summaries.
- V18 migration planning now records the evidence-backed post-PR-D runway for
  real source inventory collection, operation lowering, scratch migration
  writing, scratch equivalence gating, and finalization safety.
- V18 migration planning now inserts a v17 golden graph-history fixture corpus
  before real source inventory collection, so wet-run migration work can prove
  against restored Git objects and refs instead of compact proof fixtures
  alone.
- V18 graph-model migration dry-run work now exposes runtime-backed migration
  manifest nouns for source and target basis, node, edge, property, and
  content mappings, warnings, and fatal planning failures without adding any
  graph-history write path.
- V18 graph-model migration dry-run work now exposes a runtime-backed source
  inventory for adapter-collected graph identity, source basis, writer chains,
  patch descriptors, state snapshot references, content/blob sources,
  warnings, and fatal collection errors.
- V18 graph-model migration dry-run work now includes a pure planner that
  consumes source inventory, produces manifest and planned graph-operation
  facts for complete input, and returns fatal result values for incomplete
  source facts without writing graph history.
- V18 graph-model migration dry-run work now exposes ordered history input
  nouns for writer segments, patch identity, per-writer patch sequence,
  per-patch operation indexes, and frontier evidence needed by later replay
  equivalence checks.
- V18 graph-model migration dry-run work now includes an infrastructure
  manifest JSON adapter with deterministic output, field-specific parse
  failures, round-trip coverage, and no domain-level JSON parsing.
- V18 property projection closeout now records the remaining raw
  legacy-property boundaries as compatibility, serialization, replay,
  reducer, index, or migration-source boundaries before graph-model migration
  work begins.
- V18 graph-op algebra projection now emits typed content, node-property, and
  edge-property operation nouns instead of exposing legacy property-map entries
  as graph substrate operations.
- V18 generic property writes now construct runtime-backed node and edge
  property write intent nouns before lowering to the existing legacy
  compatibility operation shape.
- V18 state-reader property and content views now route through typed
  projection records instead of decoding raw legacy property keys directly.
- V18 query reads now route linear node property reads, edge property reads,
  and edge-list property payloads through projection-backed compatibility
  records instead of decoding raw property keys in the query controller.
- V18 legacy property projection now exposes `EdgePropertyProjection`, a
  deterministic read projection from visible `WarpState` edge properties to
  runtime-backed compatibility records with edge-birth filtering.
- V18 legacy property projection now exposes `NodePropertyProjection`, a
  deterministic read projection from visible `WarpState` node properties to
  runtime-backed compatibility records.
- V18 legacy property projection now exposes runtime-backed node property key,
  edge property key, property value, visible node property record, visible
  edge property record, and projection collection nouns.
- V18 planning now records detailed design documents for slices 26 through 45,
  covering legacy property projection, property write intents, graph-model
  migration dry-run tooling, genesis replay equivalence, and the next
  evidence-backed replan.
- V18 planning now records the post-PR-96 content-cutover runway, clarifying
  that generic attachments already exist and that the next batch cuts typed
  content payload semantics over that attachment plane.
- V18 content cutover now exposes runtime-backed `ContentAttachmentOid`,
  `ContentAttachmentMime`, `ContentAttachmentSize`, and
  `ContentAttachmentPayload` nouns over the existing generic attachment plane.
- V18 content cutover now projects legacy `_content*` state entries into typed
  `ContentAttachmentRecord` values while preserving content metadata lineage.
- V18 content reads now route public node and edge content OID, metadata, byte,
  and stream lookups through the typed content attachment projection.
- V18 content writes now construct typed `ContentAttachmentWriteIntent` values
  before lowering to legacy `_content*` compatibility properties.
- V18 planning now records the post-slice-15 runway into graph-model substrate
  convergence, naming runtime-backed node records, stable edge records,
  attachment-plane substrate, and graph-op algebra as slices 17 through 20.
- V18 graph-model convergence now exposes runtime-backed `NodeId`,
  `NodeTypeId`, and `NodeRecord` nouns plus deterministic `WarpState`
  node-record reads over legacy OR-Set liveness.
- V18 graph-model convergence now exposes runtime-backed `EdgeId`,
  `EdgeTypeId`, and `EdgeRecord` nouns plus deterministic visible
  `WarpState` edge-record reads over legacy edge OR-Set liveness.
- V18 graph-model convergence now exposes runtime-backed `AttachmentKey`,
  `AttachmentSchemaVersion`, and `AttachmentRecord` nouns plus deterministic
  `WarpState` attachment-record reads over visible legacy node and edge
  properties.
- V18 graph-model convergence now exposes runtime-backed
  `GraphNodeRecordSetOp`, `GraphEdgeRecordSetOp`, `GraphAttachmentSetOp`, and
  `GraphOpAlgebra` nouns plus deterministic `GraphOpAlgebraProjection`
  reads over current `WarpState` node, edge, and attachment records.
- V18 Continuum compatibility now exposes a runtime-backed generated-family
  readiness inventory for receipt, settlement, neighborhood-core, and
  runtime-boundary families, separating projection-ready families from
  authored-only families before later source-fact projections.
- V18 Continuum compatibility now exposes a runtime-backed tick witness ladder
  that separates patch replay core, receipt witness core, and receipt shell
  explanation while rejecting mismatched patch/receipt facts.
- V18 Continuum compatibility now exposes runtime-boundary reading-envelope
  source facts for translated git-warp read results while preserving the
  authored-only readiness status until Wesley profiles and fixtures exist.
- V18 Continuum compatibility now exposes runtime-boundary witnessed-suffix
  source facts for translated git-warp sync/export suffixes while keeping the
  existing sync protocol intact.

### Fixed

- V18 query matching now routes exact-id and trailing-prefix node patterns
  through a query-owned node-pattern index instead of draining every live node
  id through the state-backed read model.
- V18 Deno runtime smoke tests now run with Deno's default op and resource
  sanitizers instead of using the git-backed runtime sanitizer bypass.
- V18 Deno runtime smoke tests now patch Alfred timeout cleanup so fast
  operations clear their pending real-clock timeout handles instead of leaking
  timers under Deno's resource sanitizer.
- V18 CAS seek-cache indexes now normalize persisted cache-key maps into
  null-prototype entries and use own-property checks so prototype-like keys
  remain data, not object prototype behavior.
- V18 release-candidate review follow-up now rejects empty production-runtime
  replay repository paths, rejects empty scratch replay target fields with
  structured invalid-target evidence, and reports confirmation JSON parse
  failures with confirmation-specific context.
- V18 release-candidate review follow-up now preserves structured
  invalid-target replay evidence for malformed edge-property scratch owners,
  classifies v17 fixture property owners from declared edge facts, and splits
  migration script collaborators under the repository file-size cap.
- V18 release-candidate review follow-up now binds reviewed finalization JSON
  to runtime witness evidence, normalizes semantic finalization request
  validation as adapter errors, adds edge-property coverage to the canonical
  wet-run proof, and narrows production-runtime replay wording to the proven
  scratch-operation replay path.
- V18 graph-model migration review follow-up now preserves parent Git command
  environment variables under deterministic identities, validates scratch and
  finalization boundaries before Git work, rejects malformed scratch payload
  hex bytes, restores runtime-backed fixture fact dispatch, and raises adapter
  guard coverage for the CI ratchet.
- V18 graph-model migration dry-run review follow-up now removes boolean-trap
  notice validation helpers, encodes planned target property keys with a named
  length-prefixed format, and raises focused constructor-guard coverage for the
  migration domain.
- V18 snapshot-backed state-reader hydration now rejects cyclic property
  values, prototype-polluting object keys, custom-prototype property bags, and
  accessor-backed property objects at the snapshot boundary before converting
  immutable property values back into projection-local registers.
- V18 property projection review follow-up now removes newly introduced
  helper-level `unknown` suppressions from `PatchBuilder` property-value
  validation and refreshes graph-op projection docs and public substrate export
  ordering.
- V18 PR feedback follow-up now hardens CI checkout permissions and credential
  handling, rejects cyclic and prototype-polluting property values before write
  intent lowering, covers snapshot-backed state-reader parity, and avoids a
  duplicate node-property projection pass during reader context construction.
- CI now runs the heavy `type-firewall` static gates as parallel child jobs
  behind a small required aggregate status, so TypeScript, ESLint, Semgrep,
  quarantine, declaration-surface, and Markdown checks no longer serialize
  behind one long-running job.
- V18 property projection closeout now routes `StateQueryReadModel.nodeProps`,
  translation-cost property-key accounting, and public property counts through
  property projection records so malformed compatibility keys cannot leak into
  live read-model property bags.
- V18 property projection closeout now preserves state-reader support for
  immutable `SnapshotWarpState` sources and preserves PatchBuilder
  reserved-byte validation errors before property write intent construction.
- V18 property projection review follow-up now preserves tolerant public
  property-query misses, scopes targeted projection materialization to requested
  owners, skips malformed edge-property projection entries, shares legacy
  content key constants, and rejects class-instance property carriers.
- V18 content attachment projection now preserves existing same-patch metadata
  lineage semantics when `_content`, `_content.mime`, and `_content.size` are
  separate operations in one patch.
- V18 graph-substrate review follow-up now keeps the public entry point under
  the source-size policy, makes node-id equality total for invalid runtime
  inputs, avoids repeated full edge projection during attachment materializing,
  and covers graph-record constructor guard paths.
- V18 Continuum review follow-up now validates constructor envelopes before
  dereferencing fields, rejects null receipt delivery-observation carriers,
  documents the new source declarations, and keeps split PatchBuilder/Writer
  test files under the line-count policy while preserving CAS fixture coverage.

## [17.0.1] — 2026-05-22

### Fixed

- Recursive Git tree OID reads now use one `git ls-tree -rz` call instead
  of recursing through one-level tree iteration, restoring checkpoint-open
  latency for Think-scale tree indexes while preserving git-warp's recursive
  path-to-OID map contract, including prototype-like Git path names.
- Continuum artifact ingestion now enforces artifact-kind/authority pairing at
  the domain policy layer, keeps review fixtures repo-neutral, and splits the
  JSON adapter into focused parser, validation, fixture, and Wesley inventory
  modules so the adapter entry point stays below the source-size policy cap.
- Continuum adapter review follow-up now keeps adapter-local JSON type carriers
  in one file per exported type and names the policy-test authority fixtures so
  review fixes preserve the source-structure and magic-string rules.

## [17.0.0] — 2026-05-05

### Changed

- Upgraded the Git Stunts substrate packages to current registry releases:
  `@git-stunts/git-cas` `^6.0.0`, `@git-stunts/plumbing` `^3.0.3`, and
  `@git-stunts/alfred` `^0.10.3`. The Deno runtime test import map now tracks
  plumbing v3, and integration helpers await plumbing's async default factory.
- `npm run upgrade` now runs a top-level `scripts/upgrade-v16-to-v17.ts`
  operator utility. It upgrades v16 checkpoint schemas for all discovered
  graphs by default and clears rebuildable legacy cache refs that must be
  rewritten through the current git-cas substrate.
- `GitGraphAdapter` now reads graph blobs through git-cas v6
  `readBlobStream()` with an explicit adapter-boundary collector, and
  recursive tree OID scans use git-cas `iterateTree()` while preserving
  git-warp's path-preserving recursive map contract.
- **v17.0.0 release cut** — Package and JSR versions agree at `17.0.0`, the
  release chronology is dated to the May 5 release cut, and the v17 release
  notes now preserve the honest bounded-query scope from the 0123 release
  decision.
- **v17 release scope narrowed honestly** — v17 claims TypeScript migration, public API honesty, materialization-frontdoor deletion, optics/readings direction, and query read-model groundwork. It does **not** claim live large-graph bounded `graph.query()` residency over stale checkpoint plus live tail; that remains blocked on a post-v17 live-tail bounded query/checksum substrate. The graph-level exact-id bounded-query witness is preserved under `test/conformance/post-v17/graphQueryBoundedProvider.blocked.test.ts`.
- **100% TypeScript** — All 100 remaining `.js` files converted to `.ts`. JSR ships TypeScript source directly; npm ships compiled JavaScript and generated declarations from `dist/`. The root config pair now lives at `eslint.config.ts` and `vitest.config.ts`.

### Fixed

- Release PR Node 22 CI now runs the built CLI and passes the full Node 22
  lane. The CLI smoke surface restores `query`, `path`, and `history`,
  BATS helper fixtures run through TypeScript-aware seed helpers, trust CLI
  evaluation reads the real git-backed trust chain, hook installation locates
  the package root from both source and `dist/`, and stale default-output BATS
  assertions now validate the JSON contract.
- Release preflight now clears its coverage and JSR dry-run gates: the coverage
  ratchet excludes ambient declaration files and records the current full-suite
  v17 line baseline, while JSR-facing public APIs now carry explicit return
  types instead of slow inferred public types.
- Anti-sludge file-level quarantines have been graduated for the v17
  release branch. `npm run lint:quarantine-graduate` now passes with
  empty `0025A`/`0025B`/`0025C`/`0025D` manifest file lists, while
  remaining legacy hits are narrowed to owning-cycle inline suppressions.
- The built-in HTTP sync server now sanitizes unexpected `500` response
  bodies. Clients receive `{ code: "E_SYNC_INTERNAL", error: "Sync failed" }`,
  while the original thrown error is logged through `LoggerPort`.
- The built-in HTTP sync server now supports per-key token-bucket rate
  limiting. Non-local bind hosts with enforced sync auth must configure
  `auth.rateLimit`, exhausted keys receive `429 RATE_LIMITED`, and bad
  signatures do not consume a valid key's request budget.
- The built-in HTTP sync server now fails closed by default: non-local
  bind hosts require enforced `SyncSecret` auth, and unauthenticated
  localhost serving requires `unsafeAllowUnauthenticatedLocalhost: true`.
- Sync HMAC credentials now use an opaque `SyncSecret` value across the
  public sync auth API, domain auth service, and HTTP sync transport;
  accidental string, JSON, and inspect output redacts the secret while
  preserving HMAC verification behavior.
- Checkpoint/materialize test drift is aligned with the v17 checkpoint
  contract: current-schema fixtures use schema `5`, retired checkpoint
  fixtures assert `E_CHECKPOINT_UNSUPPORTED_SCHEMA`, and full
  `npm run test:local` is green again.
- Default `graph.observer()` now snapshots the caller's current fresh
  reading basis, so observer handles expose a string `stateHash` and keep
  reading their pinned coordinate after live truth advances; `seek()`
  still returns a new observer without mutating the original or caller
  graph basis.
- Stale materialize-spy and auto-materialize unit tests now assert the
  v17 reading-basis contract instead of hidden materialization: direct
  cached-state reads fail without a fresh basis, explicit internal
  materialization creates one for substrate tests, and `patchMany()` no
  longer implies a read basis inside callbacks.
- Subscription/watch polling no longer hides a full graph replay behind
  `_materializeGraph()`: poll-detected external frontier changes now
  report stale reading-basis guidance, while local patch commits over a
  clean cached reading basis publish subscriber diffs without an extra
  materialize call.
- Default `syncWith()` no longer materializes a missing cached state:
  no-cache sync accepts response metadata without publishing a `state`
  field, while `syncWith(..., { materialize: true })` explicitly creates
  a reading basis before applying and returning state.
- Patch creation no longer triggers hidden graph materialization: `PatchController` now leaves additive patch creation independent of a cached state, requires a clean reading basis for freshness checks, and no longer depends on `_materializeGraph()`.
- `npm run upgrade -- --graph <name>` now provides the checkpoint upgrade path for retired checkpoint envelopes: dry-run validates without moving refs, successful upgrades write and verify the current checkpoint envelope before updating the checkpoint ref, and conversion readers live under `scripts/migrations/v17.0.0/` instead of shipped runtime source.
- Checkpoint content anchors now use CAS tree entries, so checkpoints can anchor current content storage during upgrade and regular checkpoint creation instead of failing Git tree creation by labeling content trees as blobs.
- Checkpoint creation now requires an explicit checkpoint reading basis: it uses an exact state-cache snapshot or clean cached state, fails closed with v17 readings guidance when no basis exists, and no longer depends on `_materializeGraph()`.
- Checkpoint schema support now has one v17 runtime contract: schema `5` creates and loads the envelope-tree checkpoint shape, retired schemas reject with upgrade guidance, and checkpoint-tail/index witnesses no longer rely on a fake schema split.
- Runtime read/provenance diagnostics now point users at readings, worldlines, checkpoint-backed readings, and `docs/READINGS_AND_OPTICS.md` instead of telling v17 app developers to call materialize.
- Public first-use docs now teach the v17 readings/worldline/observer read path, link the new `docs/READINGS_AND_OPTICS.md` guide, and no longer present `graph.materialize` as an application read frontdoor.
- The consumer typecheck gate now proves the v17 `openWarpGraph()` surface has no public materialize capability bag and positively covers the blessed `graph.query` read path through state snapshots, query builders, worldlines, observers, and node props.
- Release hygiene gates now track the generated npm package surface, smoke the packed npm tarball before release tagging, remove stale `./visualization` and `./node` subpath exports, point CI at `bin/warp-graph.ts`, share v17 migration traversal, use custom script errors, and keep Markdown/code-sample/whitespace lint clean.

### Breaking

- **`index.d.ts` deleted** — The 4,199-line hand-maintained type declaration file is gone. `index.ts` remains the source of truth; npm consumers receive generated `dist/index.d.ts`.
- **`browser.d.ts` deleted** — Same: `browser.ts` is the source of truth and npm consumers receive generated `dist/browser.d.ts`.
- **`contracts/type-surface.m8.json` deleted** — The Ironclad manifest is redundant when the barrel IS the contract.
- **Entry points renamed** — Source entry points moved from `index.js` → `index.ts`, `browser.js` → `browser.ts`, and `bin/warp-graph.js` → `bin/warp-graph.ts`. npm exports point at generated `dist/*.js`; JSR exports point at TypeScript source.
- **`@git-stunts/plumbing` class rename** — The substrate package now exposes
  the Git plumbing runtime as the default `GitPlumbing` class. Consumers that
  imported a named `Plumbing` symbol must switch to a default import and choose
  the local name explicitly: `import GitPlumbing from '@git-stunts/plumbing';`.

### Changed

- **WarpRuntime.js → TypeScript** — The LAST `.js` file in `src/domain/` is dead. 1234 LOC monolith split into `runtimeHelpers.ts` (150 LOC, factory helpers + trust config), `WarpRuntime.ts` (771 LOC, class + constructor + open), and `runtimeWiring.ts` (262 LOC, delegation wiring). Zero `.js` files remain in the domain. 100% TypeScript.
- **IncrementalIndexUpdater split** — 955 LOC god slain. Split into `IndexNodeUpdater.ts` (198 LOC, node add/remove/purge), `IndexEdgeUpdater.ts` (168 LOC, edge bitmap ops), and slim `IncrementalIndexUpdater.ts` orchestrator (495 LOC). Shared working types in `types.ts`. All converted to TypeScript with option objects replacing boolean-trap parameter lists.
- **StrandDescriptorStore split** — 643 LOC god slain. Split into `descriptorNormalization.ts` (294 LOC) and `StrandDescriptorStore.ts` (330 LOC). All converted to TypeScript.
- **LogicalTraversal split** — 643 LOC god slain. Split into `traversalHelpers.ts` (142 LOC) and `LogicalTraversal.ts` (581 LOC). All converted to TypeScript.
- **LogicalIndexReader split** — 603 LOC god slain. Split into `logicalIndexHelpers.ts` (253 LOC) and `LogicalIndexReader.ts` (307 LOC). All converted to TypeScript.
- **ConflictCandidateCollector split** — 649 LOC god slain. Split into `conflictTargetIdentity.ts` (295 LOC), `conflictCandidateAnalysis.ts` (493 LOC), and slim `ConflictCandidateCollector.ts` (64 LOC). All converted to TypeScript.
- **SyncController split** — 684 LOC god slain. Split into `syncHelpers.ts` (150 LOC), `SyncServerLauncher.ts` (92 LOC), and `SyncController.ts` (601 LOC). Converted to TypeScript.
- **SyncProtocol split** — 683 LOC god slain. Split into `syncPatchLoader.ts` (178 LOC), `syncDelta.ts` (168 LOC), `syncRequestResponse.ts` (379 LOC), and barrel re-export. All converted to TypeScript.
- **CheckpointService split** — 651 LOC god slain. Split into `checkpointHelpers.ts` (182 LOC), `checkpointCreate.ts` (220 LOC), and `checkpointLoad.ts` (312 LOC). All converted to TypeScript with proper type annotations.
- **VisibleStateTransferPlanner split** — 692 LOC god slain. Split into `transfer/transferKeys.ts` (76 LOC), `transfer/transferOps.ts` (404 LOC), `transfer/transferShape.ts` (215 LOC), and `transfer/VisibleStateTransferPlanner.ts` orchestrator (111 LOC). All converted to TypeScript.
- **StrandService dissolved** — 992 LOC god dissolved. Consumers rewired to StrandCoordinator (already existed at 169 LOC) via new `createStrandCoordinator.ts` factory (105 LOC). StrandService.js deleted.
- **VisibleStateComparison split** — 808 LOC god slain. Split into `comparison/diffKeys.ts` (185 LOC), `comparison/diffProperties.ts` (226 LOC), `comparison/diffStructure.ts` (303 LOC), and `comparison/VisibleStateComparison.ts` orchestrator (172 LOC). All converted to TypeScript with proper type annotations.
- **V5/V1 suffix purge** — Dropped vestigial version suffixes from 6 files and ~20 symbols: `StateReaderV5` → `StateReader`, `StateSerializerV5` → `StateSerializer`, `CheckpointSerializerV5` → `CheckpointSerializer`, `VisibleStateComparisonV5` → `VisibleStateComparison`, `VisibleStateTransferPlannerV5` → `VisibleStateTransferPlanner`, `VisibleStateScopeV1` → `VisibleStateScope`, plus all associated function and type names. No logic changes.
- **AuditVerifierService split** — 825 LOC god slain. Split into `AuditChainVerifier.ts` (500 LOC, chain walking + validation), `TrustEvaluationService.ts` (230 LOC, signed evidence evaluation), and slim `AuditVerifierService.ts` facade (127 LOC). All converted to TypeScript.
- **StreamingBitmapIndexBuilder rewrite** — 835 LOC god slain. Split into `BitmapAccumulator.ts` (154 LOC, pure domain) + slim `StreamingBitmapIndexBuilder.ts` (290 LOC) orchestrator. Dropped ~200 LOC hand-rolled JSON envelope/checksum layer — git-cas handles integrity at the storage layer. Shard format changed from JSON envelopes to plain CBOR (`.cbor` extension). `BitmapIndexBuilder` and `BitmapIndexReader` updated to match.

### Breaking

- **Index shard format** — Bitmap index shards now use CBOR encoding (`.cbor`) instead of JSON envelopes with checksums (`.json`). Existing cached indexes are invalidated on upgrade and will be rebuilt automatically. No data loss — indexes are cache-only artifacts.
- **V2 naming purge** — `PatchV2` renamed to `Patch`, `PatchBuilderV2` renamed to `PatchBuilder`. Old names preserved as deprecated type aliases in `index.d.ts` for backward compatibility. No wire format changes.
- **WarpTypes.ts deleted** — v1 factory functions (`createNodeAdd`, `createInlineValue`, etc.) inlined into `index.js` and test helpers. Zero source consumers remain.
- **WarpTypesV2.ts deleted** — factory functions replaced with direct class constructors throughout. Union types (`OpV2`, `RawOpV2`, `CanonicalOpV2`) moved to `src/domain/types/ops/unions.ts`.
- **Artifact file splits** — `CheckpointArtifact.js` subclasses (`StateArtifact`, `FrontierArtifact`, `AppliedVVArtifact`) and `IndexShard.js` subclasses (`MetaShard`, `EdgeShard`, `LabelShard`, `PropertyShard`, `ReceiptShard`) now have individual files for one-class-per-file discoverability. Barrel re-exports preserved for backward compatibility.

### Added

- **Op type class hierarchy** — 8 operation types (`NodeAdd`, `NodeRemove`, `EdgeAdd`, `EdgeRemove`, `NodePropSet`, `EdgePropSet`, `PropSet`, `BlobValue`) promoted from `@typedef` plain objects to frozen classes with constructor validation and `instanceof` dispatch. Base `Op` class provides shared runtime identity. 97 new tests across 4 test files.
- **Auto-materialize on remove** — `createPatch()` now auto-materializes when `autoMaterialize` is true, `_cachedState` is null, and existing patches exist. Users no longer need to call `materialize()` explicitly before patches that include `removeNode`/`removeEdge`.

### Fixed

- **removeNode/removeEdge silent no-op** — now throws `PatchError` with code `E_PATCH_NO_STATE` when the graph hasn't been materialized and `autoMaterialize` is false. Previously silently produced empty `observedDots`, causing removes to have no effect.

### Previously added

- **Project invariants** — 15 formal invariants derived from AION Papers I-IV, OG-1, and OG-4, each grounded in specific theorems and mapped to codebase enforcement. Lives in `docs/invariants/`. BEARING.md updated to reference the full set with paper citations.
- **WarpStream** — composable async stream primitive built on `AsyncIterable<T>`. Domain concept for "data flow over time." Supports `pipe`, `tee`, `mux`, `demux`, `drain`, `reduce`, `forEach`, `collect`. Natural backpressure via `for await`, error propagation via async iterator protocol, cooperative cancellation via `AbortSignal`.
- **Stream transforms** — `CborEncodeTransform`, `CborDecodeTransform`, `GitBlobWriteTransform`, `TreeAssemblerSink`, `IndexShardEncodeTransform` — composable infrastructure pipeline stages for encode → blobWrite → treeAssemble.
- **Artifact record classes** — `CheckpointArtifact` family (`StateArtifact`, `FrontierArtifact`, `AppliedVVArtifact`), `IndexShard` family (`MetaShard`, `EdgeShard`, `LabelShard`, `PropertyShard`, `ReceiptShard`), `PatchEntry`, `ProvenanceEntry`. Runtime-backed domain nouns with constructor validation and `instanceof` dispatch.
- **`PatchJournalPort.scanPatchRange()`** — streaming alternative to `loadPatchRange()`. Returns `WarpStream<PatchEntry>` for incremental patch consumption. Commit walking moved from SyncProtocol into the adapter.
- **`StateHashService`** — standalone canonical state hash computation. Separately callable by checkpoint creation, comparison, materialization, and verification.
- **Index builder `yieldShards()`** — `LogicalBitmapIndexBuilder` and `PropertyIndexBuilder` yield `IndexShard` record instances via generators. Proven byte-identical to legacy `serialize()` path.
- **`LogicalIndexBuildService.buildStream()`** — returns `WarpStream<IndexShard>` merging both builders via `mux()`.
- **Hex tripwire test** — 36 automated checks scanning domain files for forbidden codec imports/usage. Fails loud if domain touches `defaultCodec`, `cbor-x`, or `codec.encode()`/`codec.decode()`.
- **Golden fixtures** — known CBOR bytes for patches, checkpoints, VV, frontier, index shards. Wire format stability proven across refactor.
- **`IndexStorePort`** — abstract port for reading/writing serialized index shards, decoupling index persistence from any specific codec. `CborIndexStoreAdapter` provides the CBOR-backed implementation.
- **`LogicalIndexReader.loadFromStore()`** — hydrates bitmap indexes through `IndexStorePort`, removing direct codec dependency from the reader.
- **`LogicalIndexReader.loadFromShards()`** — codec-free index hydration from pre-decoded `IndexShard` instances.
- **`requireCapabilities()` module** — runtime capability assertion for adapter port surfaces, replacing cast-to-shut-up patterns in boot paths.
- **P5 tripwire expanded** — hex tripwire test now covers index builder files (Slice 3), ensuring domain index code never imports codecs directly.

### Fixed

- **CborPatchJournalAdapter.readPatch()** — now throws `EncryptionError` when `encrypted=true` but no `patchBlobStorage` is configured. Previously fell through to the unencrypted `blobPort.readBlob()` path, returning wrong data.
- **Writer constructor** — `patchJournal` is now a required parameter. Previously optional, which let `beginPatch()` succeed but `commit()` hard-fail with a confusing `PersistenceError` from `PatchBuilderV2`.

### Changed

- **CheckpointStorePort collapsed** — 7 micro-methods (`writeState`, `readState`, etc.) replaced with 2 semantic operations: `writeCheckpoint(record)` and `readCheckpoint(treeOids)`. A checkpoint is one domain event, not a bag of individual blob writes.
- **SyncProtocol uses stream scan** — `processSyncRequest()` prefers `patchJournal.scanPatchRange()` (streaming) over `loadPatchRange()` (array). Falls back to legacy path when unavailable.
- **PatchBuilderV2, SyncProtocol, Writer** — codec-free. Patch persistence goes through `PatchJournalPort`; domain never imports `defaultCodec` or calls `codec.encode()`/`codec.decode()`.
- **CheckpointService** — routes through `CheckpointStorePort` when available. Legacy codec-based paths remain as fallback.
- **The Method** — introduced `METHOD.md` as the development process framework. Filesystem-native backlog (`docs/method/backlog/`) with lane directories (`inbox/`, `asap/`, `up-next/`, `cool-ideas/`, `bad-code/`). Legend-prefixed filenames (`PROTO_`, `TRUST_`, `VIZ_`, `TUI_`, `DX_`, `PERF_`). Sequential cycle numbering (`docs/design/<NNNN-slug>/`). Dual-audience design docs (sponsor human + sponsor agent). Replaced B-number system entirely.
- **Backlog migration** — all 49 B-number and OG items migrated from `BACKLOG/` to `docs/method/backlog/` lanes. Tech debt journal (`.claude/bad_code.md`) split into 10 individual files in `bad-code/`. Cool ideas journal split into 13 individual files in `cool-ideas/`. `docs/release.md` moved to `docs/method/release.md`. `BACKLOG/` directory removed.

- **Zero-error TypeScript campaign complete** — eliminated all 1,707 `tsc --noEmit` errors across 271 files. Mechanical TS4111 bracket-access sweep (614), null guards for `noUncheckedIndexedAccess`, conditional spreads for `exactOptionalPropertyTypes`, unused variable removal. All 8 pre-push IRONCLAD gates now pass.
- **JoinReducer OpStrategy registry** — replaced five triplicated switch statements over 8 canonical op types with a frozen `Map<string, OpStrategy>` registry. Each strategy defines `mutate`, `outcome`, `snapshot`, `accumulate`, `validate`. Adding a new op type without all five methods is a hard error at module load time. Cross-path equivalence tests verify `applyFast`, `applyWithReceipt`, and `applyWithDiff` produce identical CRDT state.
- **ESLint `dot-notation` restored** — re-enabled via `@typescript-eslint/dot-notation` which respects `noPropertyAccessFromIndexSignature`. The type-aware variant correctly allows bracket access on index-signature types while enforcing dot notation elsewhere.
- `EffectSinkPort.deliver()` return type widened to `DeliveryObservation | DeliveryObservation[]` to match `MultiplexSink` behavior.
- **Zero-error lint campaign complete** — eliminated all 1,876 ESLint errors across ~180 source files. Every raw `Error` replaced with domain error classes. Every port stub uses `WarpError` with `E_NOT_IMPLEMENTED`. `MessageCodecInternal` type-poisoning from `@git-stunts/trailer-codec` fixed at root via `unknown` intermediary casts. Errors barrel (`src/domain/errors/index.js`) now exports all 27 error classes.
- **Lint ratchet enforcement** — `npm run lint:ratchet` asserts zero ESLint errors codebase-wide. Added as CI Gate 4b. Pre-push hook (Gate 4) already blocked non-zero exits; ratchet makes the invariant explicit and auditable.
- **Git hooks wired** — `core.hooksPath` set to `scripts/hooks/` on `npm install`. Pre-commit lints staged JS files. Pre-push runs full 8-gate IRONCLAD firewall.
- **OpStrategy.receiptName** — each OpStrategy entry now carries its own TickReceipt-compatible operation name, eliminating the redundant `RECEIPT_OP_TYPE` lookup tables in JoinReducer and ConflictAnalyzerService.
- **SyncProtocol uses SyncError** — `E_SYNC_DIVERGENCE` now throws `SyncError` instead of a raw `Error` with manually attached code property.
- **AuditReceiptService uses AuditError** — all 16 raw `Error` throws replaced with typed `AuditError` carrying serializable context and machine-readable error codes (`E_AUDIT_INVALID`, `E_AUDIT_CAS_FAILED`, `E_AUDIT_DEGRADED`).
- **CLI import.meta.url resolution** — replaced `__dirname` polyfill pattern in CLI with idiomatic `fileURLToPath(new URL('../..', import.meta.url))` for resilient package root resolution.

- **WarpRuntime god class decomposition (NO_DOGS_NO_MASTERS)** — extracted all 11 mixin method groups into independent service controllers, following the SyncController precedent. Each controller receives the runtime host via constructor injection and delegates through `defineProperty` loops on the prototype. Public API surface unchanged — all 100+ methods remain on `WarpRuntime.prototype`. `wireWarpMethods` is no longer called from `WarpRuntime.js`.
  - **`StrandController`** (182 LOC) — strand lifecycle + conflict analysis, cached StrandService instance
  - **`ComparisonController`** (1,155 LOC) — coordinate/strand comparison, transfer planning
  - **`SubscriptionController`** (244 LOC) — subscribe, watch, notification dispatch
  - **`ProvenanceController`** (242 LOC) — patch lookups, backward causal cone, slice materialization
  - **`ForkController`** (274 LOC) — fork creation, wormhole compression, backfill rejection
  - **`QueryController`** (964 LOC) — all read queries, observer/worldline factories, content access
  - **`PatchController`** (500 LOC) — state mutation, writer lifecycle, discovery, CRDT join
  - **`CheckpointController`** — snapshot lifecycle, GC, coverage anchoring
  - **`MaterializeController`** — merged `materialize.methods.js` + `materializeAdvanced.methods.js` into a single controller covering full and ceiling-aware materialization, adjacency building, bitmap index management, coordinate materialization, and seek cache
- **`AuditReceipt` promoted to class** — replaced `@typedef {Object}` with a real JavaScript class. Constructor validates and freezes.
- **WarpApp/WarpCore content methods** — replaced direct function imports from `query.methods.js` with `callInternalRuntimeMethod()` delegation, which correctly resolves dynamically wired prototype methods.
- **11 typedef-to-class promotions (NO_DOGS_NO_MASTERS)** — replaced phantom `@typedef {Object}` shapes with real JavaScript classes: `WarpStateV5`, `Dot`, `EventId`, `EffectEmission`, `EffectCoordinate`, `DeliveryObservation`, `TickReceipt`, `PatchDiff`, `LWWRegister`, `BTR`, `TrustState`. Each class has a constructor, validates inputs where applicable, and supports `instanceof`. Factory functions retained for backward compatibility.
- **CBOR codec canonical key sorting for class instances** — both `CborCodec` and `defaultCodec` now sort keys for all object types (not just plain objects), using `instanceof` checks to skip built-in CBOR-native types (Uint8Array, Date, Set, Map, RegExp). This decouples class field declaration order from wire format, matching Echo's Rust canonical encoder behavior.
- **Comparison pipeline class hierarchy** — `NormalizedSelector` is now a base class with 4 subclasses (`LiveSelector`, `CoordinateSelector`, `StrandSelector`, `StrandBaseSelector`), each implementing `resolve()` directly. Eliminates kind-switch dispatch. `ResolvedComparisonSide` promoted to class. Live frontier captured once for consistency across both sides.
- **OpOutcome subclass hierarchy** — `OpOutcomeResult` base class with `OpApplied`, `OpSuperseded`, `OpRedundant` subclasses. `OpSuperseded` carries the winning `EventId` as a structured field instead of a formatted string. `VerificationResult` promoted to class.
- **ForkController hardening** — fork ref creation rolls back on `WarpRuntime.open` failure; `_isAncestor` uses visited-Set cycle detection instead of false-positive MAX_WALK counter; backfill rejection throws typed `ForkError` with `E_FORK_BACKFILL_REJECTED` and `E_FORK_WRITER_DIVERGED` codes.
- **`WarpRuntime.open()` boot order refactored** — all port adapters are now constructed before the runtime object, replacing ad-hoc lazy wiring. Adapter constructors narrowed to declare only the methods they actually use.
- **`IndexStorePort` injection in read-side services** — `PropertyIndexReader` and `IndexStalenessChecker` accept `IndexStorePort` for codec-free index access, removing their direct dependency on CBOR infrastructure.
- **Cast-to-shut-up patterns eliminated in `WarpRuntime.open()`** — replaced with `requireCapabilities()` runtime assertions that verify adapter surfaces before use.

### Removed

- **`serialize()` from `LogicalBitmapIndexBuilder` and `PropertyIndexBuilder`** — replaced by `yieldShards()` generators that produce `IndexShard` record instances.
- **`build()` from `LogicalIndexBuildService`** — replaced by `buildShards()` (sync generator) and `buildStream()` (async `WarpStream<IndexShard>`).

### Added

- **`AuditError`** — domain error class for audit receipt validation and persistence failures. Exported from package root with four static error codes.
- **`WarpStateV5` class** — core CRDT materialized state promoted from typedef to its own module (`src/domain/services/WarpStateV5.js`). Provides `static empty()` factory and `clone()` method. Re-exported from `JoinReducer.js` for backward compatibility.
- **`NO_DOGS_NO_MASTERS` legend** — backlog legend for god object decomposition and typedef-to-class liberation. Code: `NDNM_`.

- **Effect emission & delivery observation substrate slice** — new receipt families for outbound effects and their delivery lifecycle. `EffectEmission` records that the system produced an outbound effect candidate at a causal coordinate. `DeliveryObservation` records how a sink handled that emission (delivered, suppressed, failed, skipped). `ExternalizationPolicy` provides execution context (live/replay/inspect) that shapes delivery behavior. Preset lenses `LIVE_LENS`, `REPLAY_LENS`, and `INSPECT_LENS` cover common modes.
- **`EffectSinkPort`** — abstract port for effect delivery sinks, following the hexagonal architecture pattern.
- **`MultiplexSink`** — domain service that fans out one emission to multiple child sinks (composite pattern over `EffectSinkPort`).
- **`EffectPipeline`** — domain service that orchestrates emit → deliver → collect, maintaining inspectable emission and observation logs.
- **`NoOpEffectSink`** — null/test sink adapter (infrastructure).
- **`ConsoleEffectSink`** — console logging sink adapter that suppresses output during replay/inspect (infrastructure).
- **`ChunkEffectSink`** — rotating append-only NDJSON file sink for local forensic streams, replay-safe (infrastructure).
- **Design doc:** `docs/design/effect-emission-v1.md` — full model description, replay rules, and integration guidance.
- **`WarpCore.emit(kind, payload, options?)`** — convenience method for emitting effects through the configured pipeline. No-op (returns null) when no pipeline is configured.
- **`WarpCore.effectPipeline` get/set** — attach or access the effect pipeline.
- **`WarpCore.effectEmissions` / `WarpCore.deliveryObservations`** — read-only getters for the pipeline's accumulated logs.
- **`WarpCore.externalizationPolicy` get/set** — read or switch the active externalization policy (e.g., switch to `REPLAY_LENS` when entering replay mode).
- **`WarpCore.open()` accepts `effectPipeline`, `effectSinks`, and `externalizationPolicy`** — opt-in effect pipeline configuration. `effectSinks` + `externalizationPolicy` auto-constructs a `MultiplexSink`-backed pipeline.

### Fixed

- Broken markdown links in archived retrospective files and `docs/README.md` — design docs that were intentionally deleted now appear as plain text references, and the retrospectives path in the documentation index points to the correct `archive/retrospectives/` location.

## [16.0.0] — 2026-03-29

### Added

- **Streaming content attachment I/O (OG-014)** — `getContentStream()` and `getEdgeContentStream()` return `AsyncIterable<Uint8Array>` for incremental consumption of large content blobs. `attachContent()` and `attachEdgeContent()` now accept `AsyncIterable<Uint8Array>`, `ReadableStream<Uint8Array>`, `Uint8Array`, or `string` — streaming inputs are piped directly to blob storage without intermediate buffering.
- **`InMemoryBlobStorageAdapter`** — new domain-local adapter implementing `BlobStoragePort` with content-addressed `Map`-based storage for browser and test paths. Exported from the package surface.
- **`BlobStoragePort.storeStream()` / `retrieveStream()`** — streaming variants of the blob storage port contract. `storeStream()` accepts `AsyncIterable<Uint8Array>`, `retrieveStream()` returns `AsyncIterable<Uint8Array>`.
- **Content methods on `WarpApp` and `WarpCore`** — `getContent()`, `getContentStream()`, `getContentOid()`, `getContentMeta()` and their edge equivalents are now exposed on both public API surfaces (previously only on `WarpRuntime`).

### Changed

- **CAS blob storage is now mandatory for content attachments** — `attachContent()` and `attachEdgeContent()` always route through `BlobStoragePort`. The raw `persistence.writeBlob()` fallback has been removed. `WarpRuntime.open()` auto-constructs `CasBlobAdapter` for Git-backed persistence (when `plumbing` is available) or `InMemoryBlobStorageAdapter` otherwise.
- **Content blob tree entries use tree mode** — patch commit trees and checkpoint trees now reference content blobs as `040000 tree` entries (matching CAS tree OIDs) instead of `100644 blob` entries.

### Removed

- **`TraversalService`** — deprecated alias removed. Use `CommitDagTraversalService` directly.
- **`createWriter()`** — deprecated method removed from `WarpApp` and `WarpCore`. Use `writer()` or `writer(id)` instead.

## [15.0.0] — 2026-03-28

## [15.0.1] — 2026-03-28

### Changed

- **Published artifacts are now slim and release-relevant** — npm and JSR now ship the runtime surface, `README.md`, `CHANGELOG.md`, and release/legal files without bundling the full docs corpus, maintainer governance docs, ADR history, or other internal repository context.
- **Packaged README links now resolve outside the repo checkout** — front-door documentation links and the logo now point at GitHub-hosted paths so installed package consumers are not handed broken relative links to files that are intentionally not shipped in the tarball.
- **Repository topology is cleaner and more intentional** — moved `ARCHITECTURE.md` and `ROADMAP.md` under `docs/`, moved the stray Folds ADR into the main `adr/` registry, and removed the stale `examples/` tree and `GRAVEYARD.md` from the repo root.

## [15.0.0] — 2026-03-28

### Changed

- **Public API now splits into `WarpApp` and `WarpCore`** — the package default export is now `WarpApp`, the curated product-facing surface for app builders and agentic consumers. `WarpCore` is now the explicit plumbing/tooling surface for replay, materialization, provenance, and whole-state inspection. `WarpRuntime` is no longer part of the public API.
- **Docs now state the intended observer/strand boundary explicitly** — Added a design note and updated the README, Guide, Strands doc, and CONTRIBUTING so git-warp now says plainly that `WarpCore` is substrate plumbing, observers are the preferred read-side abstraction, and strands are the preferred speculative write abstraction while governance and policy stay above the substrate.
- **README front matter now pays off faster for first-time builders** — the front door now leads with a plain-language `TL;DR for humans`, moves install and the runnable quick start above the deeper WARP explanation, and adds a conceptual glossary that bridges API nouns like `Worldline`, `Observer`, and `Strand` with paper-facing terms like `tick`, `frontier`, and `braid`.
- **Observers now pin their read source instead of live-following one mutable graph handle** — `graph.observer(...)` now captures the current materialized coordinate at creation time and can also bind directly to an explicit coordinate or a pinned strand, giving higher layers a real read-handle abstraction for historical or speculative inspection.
- **Strands now carry the speculative-lane public API** — `createStrand()`, `getStrand()`, `listStrands()`, `braidStrand()`, `materializeStrand()`, `queueStrandIntent()`, `listStrandIntents()`, `tickStrand()`, `compareStrand()`, and `planStrandTransfer()` now replace the old `Strand*` public nouns across the package, CLI, and front-door docs.
- **Release policy now matches the post-IBM docs model** — `jsr.json` now matches the intended `15.0.0` release line, the release runbook and workflow no longer require a README `What's New` section that the README intentionally does not have, and the release steps now explicitly include the normal branch -> PR -> merge -> tag loop.

## [14.16.2] — 2026-03-19

### Changed

- **Raised the `git-cas` substrate floor to `^5.3.2`** — refreshed the published `@git-stunts/git-cas` dependency and normalized the lockfile so `git-warp` no longer carries a stale local `5.3.0` install against a newer declared range.

## [14.16.0] — 2026-03-18

### Added

- **First-class committed content-clear patch APIs** — Added synchronous `clearContent()` / `clearEdgeContent()` methods on `PatchBuilderV2` and `PatchSession` so higher layers can remove attached node or edge content through the published mutation surface instead of writing reserved `_content*` keys manually.

### Changed

- **Transfer planning and content-clearing examples now lower through a public primitive** — the strand tests and docs now show content-clear transfer ops lowering through the new patch helpers rather than through reserved-key knowledge in higher layers.

## [14.15.0] — 2026-03-18

### Added

- **Scoped visible-state substrate facts** — Added optional `scope` support to `WarpGraph.compareStrand()`, `compareCoordinates()`, `planStrandTransfer()`, and `planCoordinateTransfer()`, plus reusable `normalizeVisibleStateScopeV1()` and `scopeMaterializedStateV5()` helpers. Current v1 scope supports include/exclude node-id prefixes while keeping git-warp free of application nouns.

### Changed

- **Scoped comparison and transfer digests now ignore excluded visible-state families** — when a scope is provided, coordinate comparison and transfer planning now filter both the materialized visible state and the contributing patch set before computing side digests, patch-universe divergence, exported facts, and transfer ops. Governance-only node families can now be excluded without perturbing scoped substrate truth.
- **Scoped fact exports stay canonical and explicit** — `exportCoordinateComparisonFact()` and `exportCoordinateTransferPlanFact()` now carry the normalized scope when present, so higher layers can record both raw whole-state facts and scoped substrate facts without inventing their own serialization boundary.
- **Strand docs now explain scoped substrate truth explicitly** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so higher layers can exclude out-of-scope node families through published substrate scope rather than local adapters.

## [14.14.0] — 2026-03-18

### Added

- **Canonical coordinate fact exports** — Added `exportCoordinateComparisonFact()` and `exportCoordinateTransferPlanFact()` as public substrate helpers for exporting comparison and transfer-plan facts in a deterministic JSON-safe envelope, including canonical JSON and the already-computed substrate fact digest.

### Changed

- **Comparison and transfer-plan docs now describe portable substrate facts explicitly** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so higher layers can record or attest exported substrate truth without reverse-engineering strand comparison payloads or stripping raw attachment bytes themselves.

## [14.13.0] — 2026-03-18

### Added

- **Strand and coordinate transfer-plan API** — Added `WarpGraph.planStrandTransfer()` and `WarpGraph.planCoordinateTransfer()` as deterministic substrate helpers for extracting candidate transfer plans between strands, base observations, live frontiers, and explicit coordinates without mutating either side.
- **Thin `strand transfer-plan` CLI surface** — Added `git warp strand transfer-plan` so operators and higher layers can inspect a substrate-factual settlement runway without turning `debug` into a mutation shell.

### Changed

- **Transfer plans now include attachment deltas explicitly** — candidate plans can carry node/edge content attach and clear operations alongside topology and property updates, so higher layers do not need to reverse-engineer `_content*` substrate keys from materialized state.
- **Strand docs now describe settlement runway as a substrate concern** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so transfer planning is documented as read-only substrate preparation for higher-layer collapse rather than as debugger behavior or application workflow.

## [14.12.0] — 2026-03-18

### Added

- **Braid-aware debug payload context** — `git warp debug timeline`, `debug provenance`, and `debug receipts` now report resolved strand backing facts when `--strand <id>` is selected, including the base Lamport ceiling, target overlay head/count/writability, and pinned braid support IDs.

### Changed

- **Debugger truth is now explicit across braid-backed reads** — `debug conflicts` text rendering now shows the same strand overlay/braid context as the other strand-aware debugger topics, and the debugger/strand docs now explain that receipts, provenance, and timeline inspection operate over the braid-visible patch universe rather than leaving that backing context implicit.

## [14.11.0] — 2026-03-17

### Added

- **Braided strand foundation** — Added `WarpGraph.braidStrand()` plus durable braid descriptor metadata so one strand can pin zero or more read-only support overlays on top of the same base observation without teaching the reducer about application semantics.
- **Thin `strand braid` CLI surface** — Added `git warp strand braid` so operators and higher layers can pin braided read-only overlays and optionally disable writes to the target overlay through the main CLI without turning `debug` into a mutation shell.

### Changed

- **Strand visibility now composes base, braided overlays, and the active overlay** — `materializeStrand()`, `getStrandPatches()`, `patchesForStrand()`, comparison helpers, and strand-aware conflict analysis metadata now resolve against the full visible patch universe selected by the descriptor, while `reduceV5` remains deterministic and worldline-blind.
- **Braid refs are now target-owned and durable** — target strands now keep pinned support-overlay heads reachable through dedicated braid refs, and dropping a target strand cleans those braid refs up with the descriptor.
- **Strand docs now describe braid as an active substrate capability** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so the braid descriptor model, CLI boundary, and visible patch-universe rules are documented together.

## [14.10.0] — 2026-03-17

### Added

- **Strand and coordinate comparison API** — Added `WarpGraph.compareStrand()` and `WarpGraph.compareCoordinates()` as deterministic substrate helpers for comparing visible patch universes, visible node/edge/property deltas, and optional target-local node views across strands, base observations, live frontier, and explicit coordinates.
- **Materialized visible-state comparison helper** — Added `compareVisibleStateV5()` as a public library-first helper for comparing two materialized `WarpStateV5` snapshots directly without exposing OR-Set internals.
- **Thin `strand compare` CLI surface** — Added `git warp strand compare` so operators and higher layers can inspect strand-vs-base, strand-vs-live, and strand-vs-strand divergence through the main CLI without turning `debug` into an application comparison shell.

### Changed

- **Strand docs now cover substrate comparison explicitly** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so the library-first comparison helpers, their substrate-only fact model, and the `strand compare` CLI boundary are documented together.

## [14.9.0] — 2026-03-17

### Added

- **Visible-state reader helper** — Added `createStateReaderV5()` as a public substrate helper that builds stable node, edge, property, neighbor, content-metadata, and node-local inspection reads over any materialized `WarpStateV5` without exposing OR-Set internals.

### Changed

- **Future strand composition terminology frozen to `braid`** — the active architecture and strand docs now use **braid** as the canonical term for co-present overlay/strand composition, explicitly distinguishing it from merge or rebase semantics.
- **Strand documentation now distinguishes aggregate projection from richer visible-state reads** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, and `docs/TTD.md` so higher layers can choose `projectStateV5()` for compact summaries or `createStateReaderV5()` for honest entity-local inspection over the same visible patch universe.

## [14.8.0] — 2026-03-16

### Added

- **Visible state projection helper** — Added `projectStateV5()` as a public substrate helper that turns any materialized `WarpStateV5` into a stable `{ nodes, edges, props }` projection without exposing OR-Set internals directly.

### Changed

- **Strand documentation now covers higher-layer inspection cleanly** — Updated `README.md`, `ARCHITECTURE.md`, and `docs/STRANDS.md` so higher layers can use `materializeStrand()` plus `projectStateV5()` instead of reinventing strand query semantics above the substrate.

## [14.7.0] — 2026-03-16

### Added

- **Strand-aware debugger reads** — `git warp debug timeline`, `debug conflicts`, `debug provenance`, and `debug receipts` now accept `--strand <id>` so operators and LLM agents can inspect a pinned speculative lane without leaving the main git-warp CLI.
- **Strand provenance query API** — Added `WarpGraph.patchesForStrand()` as a read-side helper for entity-local provenance over the visible `base + overlay` patch universe, alongside the earlier `getStrandPatches()` and `materializeStrand()` surfaces.

### Changed

- **Conflict analysis can now target strands explicitly** — `WarpGraph.analyzeConflicts()` now accepts `strandId`, returns a richer resolved coordinate that distinguishes `frontier` from `strand`, and computes traces against the selected visible patch universe without changing reducer rules.
- **Strand read helpers now support deeper debugger slicing** — `materializeStrand()` accepts an optional runtime ceiling, `getStrandPatches()` feeds read-side debugger topics directly, and the docs now explain that worldline awareness changes patch visibility rather than CRDT resolution.
- **TTD documentation now covers the debugger/strand join** — Updated `README.md`, `ARCHITECTURE.md`, `docs/TTD.md`, `docs/STRANDS.md`, `docs/GUIDE.md`, and `docs/CLI_GUIDE.md` so the boundary between read-only debugger topics and durable strand management stays explicit while still documenting the new `--strand` inspection flow.

## [14.6.0] — 2026-03-16

### Added

- **Strand overlay write API** — Added `WarpGraph.createStrandPatch()` and `WarpGraph.patchStrand()` so a pinned strand can diverge through its own overlay patch-log while reusing the standard patch builder and mutation kernel.

### Changed

- **Strand materialization now replays base plus overlay** — `materializeStrand()` now reduces the pinned base observation together with the current overlay patch-log, and `getStrand()` / `listStrands()` reconcile overlay metadata from the overlay ref so callers see the current head and patch count.
- **Strand documentation now reflects real overlay behavior** — Updated `README.md`, `ARCHITECTURE.md`, `docs/STRANDS.md`, `docs/GUIDE.md`, `docs/TTD.md`, and `docs/CLI_GUIDE.md` so the docs describe overlay patch logs, the library-first write API, and the CLI boundary accurately instead of talking about permanently empty overlays.

### Fixed

- **Dropping a strand now removes its overlay ref too** — `dropStrand()` now cleans up both the descriptor ref and the overlay patch-log ref, preventing orphaned overlay heads from remaining reachable after a strand is deleted.

## [14.5.0] — 2026-03-16

### Added

- **Strand foundation in the substrate** — Added explicit coordinate replay through `WarpGraph.materializeCoordinate()` plus durable strand descriptors through `createStrand()`, `getStrand()`, `listStrands()`, `dropStrand()`, and `materializeStrand()`. The v1 descriptor pins the current frontier plus an optional Lamport ceiling, carries optional owner/scope/lease metadata, records empty overlay identity for future evolution, and keeps materialized state explicitly non-authoritative.
- **Top-level `git warp strand` CLI family** — Added `strand create`, `list`, `show`, `materialize`, and `drop` to the main CLI so operators and LLM agents can manage pinned coordinates directly without a second package or debugger-specific mutation path.
- **Dedicated strand architecture note** — Added `docs/STRANDS.md` as the canonical substrate note for pinned coordinates, the truth/cache boundary, and the v1 non-goals around overlays, worktrees, and higher-level worldline meaning.

### Changed

- **Architecture docs now separate read-only TTD from durable strand management** — Updated `README.md`, `ARCHITECTURE.md`, `docs/TTD.md`, `docs/GUIDE.md`, and `docs/CLI_GUIDE.md` so the main docs consistently describe `debug` as the read-only time-travel debugger family and `strand` as a separate durable substrate family.
- **Public API surface locks updated for strand methods** — Snapshot and prototype-completeness tests now explicitly lock the new `materializeCoordinate()` and strand methods into the public surface, making the new substrate boundary intentional instead of accidental.

## [14.4.0] — 2026-03-15

### Added

- **Expanded `git warp debug` into a fuller TTD command family** — Added `debug coordinate` to inspect the resolved observation position, visible frontier, and tick-local receipt summary, and `debug timeline` to inspect a cross-writer causal patch timeline with entity/writer/Lamport-window filters. Together with `debug conflicts`, `debug provenance`, and `debug receipts`, the CLI now exposes a coherent five-topic time-travel debugger surface for operators and LLM agents.
- **Shared time-travel CLI helpers across `seek` and `debug`** — Extracted common frontier/tick helper logic so `seek` and the new debugger topics reuse the same coordinate and receipt computations instead of carrying duplicate substrate math in separate command adapters.

### Changed

- **TTD documentation now covers the full v1 debugger family** — Updated `README.md`, `ARCHITECTURE.md`, `docs/TTD.md`, `docs/GUIDE.md`, and `docs/CLI_GUIDE.md` so the debugger boundary, command map, and full flag surface are documented from one consistent time-travel-debugger story instead of lagging behind the CLI implementation.

## [14.3.0] — 2026-03-15

### Added

- **Expanded `git warp debug` command family** — Added `debug provenance` for causal patch provenance by entity ID and `debug receipts` for reducer/tick-receipt inspection, while keeping `debug conflicts` as the conflict-analysis entrypoint. The debug family now presents a coherent CLI-first time-travel debugger surface for operators and LLM agents.
- **Dedicated Time Travel Debugger documentation** — Added `docs/TTD.md` and updated `ARCHITECTURE.md`, `README.md`, `docs/GUIDE.md`, and `docs/CLI_GUIDE.md` so the debugger boundary, command map, and layering are documented in one canonical path rather than scattered across feature notes.

### Changed

- **Retired built-in browser/TUI viewer surfaces from the supported CLI story** — Removed the legacy `git warp view` command, removed the browser-viewer `git warp serve` command and its WebSocket/static-serving runtime stack, and trimmed the package surface so git-warp remains substrate plus thin debug CLI rather than a human-facing application shell.
- **Refactored debug CLI adapters into topic modules** — The `debug` command is now split into thin topic-specific adapters (`conflicts`, `provenance`, `receipts`) with shared cursor/materialization helpers and shared text/JSON rendering contracts, keeping the CLI aligned with hexagonal boundaries instead of accumulating one-off logic in a monolithic command file.

## [14.2.0] — 2026-03-15

### Added

- **Read-only conflict analyzer API** — Added `WarpGraph.analyzeConflicts()` as a deterministic substrate analyzer over patch history, reducer receipts, and resolved state. The new public surface returns explicit analysis coordinates, canonical target identities, deterministic `conflictId` / `analysisSnapshotHash` values, per-loser conflict participants, structured diagnostics, and zero durable writes during analysis.
- **Conflict analyzer type surface and regression fixtures** — Exported the new conflict-analysis types (`ConflictAnalysis`, `ConflictTrace`, `ConflictParticipant`, `ConflictTarget`, and related helpers) in the public declaration surface, added consumer/surface contract coverage, and introduced focused unit fixtures that lock down supersession, redundancy, eventual override, deterministic filtering, and truncation behavior.

### Changed

- **`@git-stunts/git-cas` floor raised to `^5.3.1`** — The declared minimum dependency now requires the `5.3.1` bugfix release, and the checked-in lockfile has been refreshed so local and release builds actually exercise the fixed CAS behavior instead of the prior `5.3.0` resolution.
- **Conflict analyzer v1 plan frozen in docs** — The active counterfactual/conflict-provenance direction now lives under `docs/archive/plans/conflict-analyzer-v1.md`, with earlier draft specs archived so contributor guidance points at one canonical implementation target.
- **GitHub Actions runtime refresh** — Workflow actions now use Node-24-capable majors (`actions/checkout@v6`, `actions/setup-node@v6`, `actions/github-script@v8`), while the repo jobs themselves continue to run on Node 22. The release workflow now treats GitHub Releases and registry versions as immutable: if a tagged version already exists, it emits a warning and skips the repeated publish/update instead of mutating the existing release or retrying a republish.

### Fixed

- **Release preflight pack gate under `pipefail`** — `scripts/release-preflight.sh` now captures `npm pack --dry-run` output before checking for the tarball summary. Previously the `grep -q` pipeline could report a false failure because `set -o pipefail` treated the successful early-exit grep as a broken `npm pack` pipe.

## [14.1.0] — 2026-03-14

### Added

- **Content attachment metadata API** — `attachContent()` and `attachEdgeContent()` now accept optional `{ mime, size }` metadata hints, persist logical content byte size alongside the `_content` OID, and expose `getContentMeta()` / `getEdgeContentMeta()` for structured `{ oid, mime, size }` reads without manual `_content.*` property handling. Metadata reads stay aligned with the current `_content` attachment instead of inheriting stale sibling props from later manual rewrites.
- **Streaming transitive closure traversal** — Added `transitiveClosureStream()` to the traversal stack so callers can consume reachability edges lazily as an `AsyncGenerator<{ from, to }>` without materializing the full closure array. The existing `transitiveClosure()` API remains and now collects from the stream for backward compatibility.
- **First-class sync trust configuration** — `WarpGraph.open({ trust })` and `graph.syncWith(..., { trust })` now expose an explicit public trust-config surface for sync evaluation instead of relying on hidden controller wiring alone.
- **Fluent `WarpStateV5` test builder** — Added `createStateBuilder()` in `test/helpers/stateBuilder.js` so state-heavy tests can seed nodes, edges, removals, properties, frontier state, and graph materialization through one fluent helper instead of ad hoc OR-Set/LWW mutation.
- **Seeded tree-construction determinism fuzzer** — Added property-based coverage for patch and checkpoint tree construction, proving stable tree OIDs across internal content-anchor permutations in `PatchBuilderV2` and shuffled content-property insertion order in `CheckpointService.createV5()`.
- **Focused markdownlint gate** — Added `npm run lint:md` backed by `markdownlint-cli` and a repo config that enforces fenced code-block languages (`MD040`) across Markdown files.
- **Markdown JS/TS code-sample linter** — Added `npm run lint:md:code`, which scans fenced JavaScript and TypeScript blocks in Markdown and syntax-checks them with the TypeScript parser for file/line-accurate diagnostics.
- **Pre-push hook regression harness** — Added a focused Vitest behavioral harness for `scripts/hooks/pre-push` that exercises the real shell hook with stubbed commands, proves quick mode skips Gate 8, and verifies Gate 1–8 failure labels at runtime.

### Changed

- **Release audit override for transitive `tar`** — Added an npm `overrides` pin for `tar@7.5.11` so the published/runtime dependency tree can resolve past the `tar@<=7.5.10` high-severity advisory blocking the `v14.1.0` release audit.
- **Content metadata review follow-ups** — `ContentMeta` and `ContentAttachmentOptions` are now exported as public type-only symbols, the consumer smoke test imports them directly, and the git-cas adapter docs now explicitly note that MIME/size hints are accepted for CRDT metadata but are not embedded in CAS manifests.
- **Content metadata surface manifest follow-up** — the declaration contract manifest now matches the shipped API: `attachContent()` / `attachEdgeContent()` include the optional metadata parameter for both patch builders and patch sessions, and `WarpGraph` exports `getContentMeta()` / `getEdgeContentMeta()` in the tracked public surface.
- **Backlog expanded for roaring runtime evaluation** — `ROADMAP.md` now tracks `B170`, a dedicated benchmark slice for native `roaring` versus `roaring-wasm` across the bitmap-heavy hot paths used by the index builders and readers.
- **Roadmap reconciled after PR #69 merge** — `ROADMAP.md` now reflects the merged issue-45 content metadata work on `main`, records that the GitHub issue queue is empty, and keeps `B88` as the next tracked backlog slice.
- **Roadmap reconciled after PR #67 / #68 merges** — `ROADMAP.md` and `docs/ROADMAP/COMPLETED.md` now reflect the merged pre-push gate regression work (`B168`) and the current `main` baseline before the issue-45 slice branches off.
- **Large-graph traversal memory profile** — `topologicalSort()` now has a lightweight mode that avoids retaining discovery adjacency when callers do not need it. `levels()` and `transitiveReduction()` were refactored to re-fetch neighbors on demand instead of pinning full topo adjacency in memory, reducing steady-state large-graph strands.
- **Roadmap reconciled after B87 merge** — `ROADMAP.md` now treats the Markdown code-sample linter as merged work on `main`, advances the CI/tooling wave to start at `B88`, and records the follow-up backlog items for pre-push gate-message regression coverage (`B168`) and archived-doc status guardrails (`B169`).
- **Surface validation accounting** — The declaration surface checker now distinguishes runtime-backed exports from type-only manifest entries and understands namespace declarations, which makes the type-surface contract tighter without forcing runtime exports for pure types.
- **Local push firewall now matches CI surface and docs checks** — `scripts/hooks/pre-push` now runs `npm run typecheck:surface`, `npm run lint:md`, and `npm run lint:md:code` alongside lint, strict typecheck, policy, and consumer surface checks before unit tests, so declaration-surface drift and Markdown sample regressions are blocked locally instead of waiting for CI.
- **Trust test infrastructure deduplicated** — The TrustRecordService suites now share a single in-memory ref/blob/tree/commit fixture and JSON codec via `test/helpers/trustTestUtils.js`, eliminating the four forked mock implementations that had started to drift.
- **Explicit type-only export manifest section** — `type-surface.m8.json` now separates runtime `exports` from declaration-only `typeExports`, and the surface checker now fails on misplaced or duplicate entries across those sections.
- **Constructor option-bag defaults made explicit** — Added an ESLint rule banning `constructor({ ... } = {})` in source files and rewrote the remaining constructors to destructure an explicit `options` bag inside the constructor body. This avoids accidentally marking required constructor params optional in JSDoc and strict type checking.
- **Checkpoint content-anchor batching** — `CheckpointService.createV5()` now folds content blob OIDs into sorted anchor entries in batches instead of building one monolithic `Set` before tree serialization. Added direct checkpoint coverage for anchor dedupe, deterministic ordering, and load-path indifference to `_content_*` anchor entries.
- **CI gate dedupe** — Folded the duplicate `lint` workflow job into `type-firewall` and carried forward the advisory runtime `npm audit` step there, leaving one authoritative lint/type gate in the main CI workflow.
- **Markdown fence labeling sweep** — Unlabeled Markdown code fences now declare a language such as `text`, letting the new markdown gate verify docs/examples without broad style-rule churn.
- **Docs static firewall extended** — The CI fast gate now runs both markdown fence-language checks and JavaScript/TypeScript code-sample syntax validation before the runtime matrix jobs.

### Fixed

- **Missing content blob OIDs now throw instead of reading as empty bytes** — `GitGraphAdapter.readBlob()` now disambiguates real zero-byte blobs from swallowed missing-object reads by checking object existence when a blob stream collects to zero bytes. Corrupted `_content` / edge-content references now surface `PersistenceError(E_MISSING_OBJECT)` through `getContent()` / `getEdgeContent()` instead of returning a truthy empty buffer.
- **Deno CI resolver drift** — The Deno test image now imports a Node 22 npm toolchain from `node:22-slim`, installs dependencies with `npm ci`, and runs tests with `--node-modules-dir=manual`, avoiding runtime npm re-resolution of `cbor-extract` optional platform packages while keeping the container on the repo’s supported Node engine line.
- **Markdown code-sample linter edge cases** — The Markdown JS/TS sample linter now recognizes fenced code blocks indented by up to three spaces, rejects malformed mixed-marker fences, fails on unterminated JS/TS fences, and parses snippets with the repository’s configured TypeScript target from `tsconfig.base.json`.
- **B87 review follow-ups** — Clarified the ADR folds snippet as a wholly proposed `graph.view()` sketch, corrected the pre-push quick-mode gate label to Gate 8, aligned the local hook’s gate numbers with CI for faster failure triage, and removed the self-expiring `pending merge` wording from the completed-roadmap archive entry.
- **Signed trust verification now performs real crypto checks** — Trust evaluation now verifies Ed25519 signatures and key fingerprints during evidence processing instead of stopping at envelope/shape validation.
- **Browser/WebSocket serve payload parity for edge properties** — `WarpServeService` state payloads now include edge properties, so served graph views no longer drop part of the graph model.
- **`attachContent()` / `attachEdgeContent()` orphan blob writes** — Content attachment now validates the target node/edge before writing blob content, preventing orphaned blob storage on invalid mutations.
- **`NodeWsAdapter` cleanup contracts** — Failed startup paths now clean up partial internal state, and shutdown is idempotent instead of leaving stale listener/server state behind.
- **Public export surface drift** — `WarpServeService` and `WebSocketServerPort` are exported from `index.js`, bringing runtime exports back into alignment with the declared public surface.
- **Type-policy false positives from declaration comments** — `ts-policy-check` now ignores inline declaration comments instead of flagging `any` mentions that exist only inside explanatory comments.
- **Trust/canonical property coverage** — Added property-based determinism coverage for `canonicalStringify()` and trust-schema canonical parse behavior, and tightened the trust property generators to avoid invalid whitespace-only `writerId` counterexamples.

## [14.0.0] — 2026-03-08

### Fixed

- **`_readPatchBlob` null-guard** — `readBlob()` returning null (corrupt/missing blob) now throws `PersistenceError` with `E_MISSING_OBJECT` instead of passing null to the CBOR decoder.
- **`browser.d.ts` missing exports** — Added `WarpError`, `createVersionVector`, and `generateWriterId` type declarations to match `browser.js` runtime exports. Fixed `WarpGraph` re-export from default to named.
- **`package.json` files array missing type declarations** — Added `browser.d.ts` and `sha1sync.d.ts` to the `files` array so npm consumers receive browser/sha1sync type definitions.
- **`isLoopback()` wildcard address documentation** — Added JSDoc and test coverage to explicitly document that wildcard bind addresses (`0.0.0.0`, `::`, `0:0:0:0:0:0:0:0`) are not treated as loopback and require `--expose`.
- **Browser and sha1sync subpath exports missing `types` field** — `package.json` `"./browser"` and `"./sha1sync"` exports now include `"types"` entries pointing to `browser.d.ts` and `sha1sync.d.ts`, enabling TypeScript resolution for subpath consumers.
- **`jsr.json` missing `browser.js` in publish.include** — JSR consumers importing `@git-stunts/git-warp/browser` now receive the file.
- **`git warp serve` help text missing `--port`, `--host`, `--expose` flags** — All serve-specific options now appear in `--help` output.
- **`WarpServeService` non-integer seek ceiling** — Fractional ceilings (e.g. `3.5`) are now rejected with `E_INVALID_PAYLOAD`. `Infinity` is intentionally accepted (treated as head).
- **`WarpServeService` oversized message guard** — Messages exceeding 1 MiB are rejected with `E_MESSAGE_TOO_LARGE` before `JSON.parse`, preventing OOM on malicious payloads.
- **`WarpServeService` oversized property value guard** — Wildcard-typed mutation args exceeding 64 KiB are rejected with `E_INVALID_ARGS`.
- **`SyncProtocol` / `WormholeService` null blob guard** — `readBlob()` / `retrieve()` results are now null-checked, throwing `PersistenceError(E_MISSING_OBJECT)` instead of passing `null` to the codec.
- **`hexDecode` regex replaced with charCode loop** — Direct character code validation avoids regex backtracking on large inputs.
- **WS adapter pre-handler message buffering** — Messages arriving before `onMessage(handler)` is called are now buffered and flushed when the handler is set. Prevents message loss in all WS adapters (Node, Bun, Deno) when connection setup is asynchronous.
- **NodeWsAdapter `onError` callback** — Constructor now accepts an optional `onError` callback that surfaces runtime server errors instead of silently swallowing them.
- **`wsAdapterUtils.messageToString()` TextDecoder reuse** — Hoisted `TextDecoder` to module level, avoiding per-call allocation.
- **Static file handler response objects frozen** — `FORBIDDEN` and `NOT_FOUND` response constants are now `Object.freeze()`d to prevent accidental mutation.
- **`sha1sync` comment clarification** — Updated misleading comment about the `>= 0x20000000` guard to explain it ensures `msg.length * 8` fits in uint32.
- **`_broadcastDiff` Set mutation during iteration** — Deleting dead clients from `this._clients` mid-`for...of` could skip the next entry. Dead connections are now collected and evicted after the loop completes.
- **Double-SIGINT re-entrancy in `serve` shutdown** — Rapid Ctrl+C fired `shutdown()` concurrently twice, racing `close()` and `process.exit()`. Added a `closing` guard.
- **Catch-all error envelope double-parsing** — The last-resort `.catch()` on `_onMessage` re-parsed the raw JSON to extract the correlation `id`. The ID is now extracted before the async call, avoiding double-parse and ensuring availability even if the raw message was consumed.
- **`WarpServeService` bare `Function` types** — Replaced loose `Function` JSDoc types in `resolveGraph`, constructor, and `_applyMutateOps` with a typed `GraphHandle` typedef carrying specific method signatures.
- **`jsr.json` missing `./browser` and `./sha1sync` exports** — Subpath exports added to `package.json` were not mirrored in `jsr.json`. JSR consumers can now import both.
- **`CasBlobAdapter` JSDoc `Buffer|Uint8Array`** — Narrowed `encryptionKey` type to `Uint8Array` per project convention.
- **`WarpServeService.listen()` double-call guard** — Calling `listen()` twice no longer silently creates duplicate subscriptions. Second call throws `"Server is already listening"`.
- **`WarpServeService.close()` dangling sockets** — Active WebSocket connections are now closed during shutdown instead of being silently abandoned.
- **`WarpServeService._handleOpen()` premature openGraphs add** — Graph is now marked as open only after materialization succeeds, preventing stale entries on failure.
- **`WarpServeService._applyMutateOps()` interleaved validation** — All ops in a batch are validated before `createPatch()` is called, avoiding wasted patch allocations on invalid input.
- **`base64Decode` silent garbage acceptance** — Malformed base64 input now throws `RangeError` instead of silently decoding to wrong output.
- **`NodeWsAdapter` state leak on failed start** — `listen()` failures now reset internal state (`_wss`, `_httpServer`), unblocking subsequent retry attempts.
- **`isLoopback()` incomplete range** — Now recognizes the full `127.0.0.0/8` range, not just `127.0.0.1`.
- **`buildSeekCacheKey` outside try/catch** — Cache key generation failure (e.g., crypto unavailable) is now caught and treated as a cache miss instead of breaking materialization.
- **`BunWsAdapter` test `globalThis.Bun` leak** — Tests now save and restore the original `globalThis.Bun` instead of deleting it unconditionally.
- **`vi.waitFor()` boolean callbacks in serve tests** — Replaced 22 boolean-returning callbacks with assertion-based ones to prevent premature resolution.
- **`WarpServeService.listen()` leaked subscriptions on bind failure** — If `server.listen()` rejected (e.g., EADDRINUSE), graph subscriptions were already registered and never cleaned up, causing ghost broadcast handlers. `listen()` now defers `_server` assignment and subscription registration until bind succeeds, and cleans up on failure.
- **`_onConnection` catch leaked internal error details** — The last-resort catch handler sent raw `err.message` (which could contain file paths, stack traces, etc.) to untrusted WebSocket clients. Now sends a generic `"Internal error"` message.
- **`git warp serve` silent blob data loss** — Mutation ops like `attachContent` and `attachEdgeContent` are async (they write blobs), but `_applyMutateOps` was not awaiting them. `patch.commit()` could fire before the blob write completed. Now all ops are awaited.
- **DenoWsAdapter port-0 resolution** — When binding to port 0 (OS-assigned), `onListen` resolved with the requested port (0) instead of the actual assigned port. Now reads `server.addr.port`, matching Node and Bun adapter behavior.
- **Static file handler symlink traversal** — A symlink inside `staticDir` pointing outside the root could bypass `safePath()` and serve arbitrary files. `tryReadFile` now resolves symlinks with `realpath()` and re-checks the prefix before reading.
- **`base64Encode` / `base64Decode` memory overhead** — Replaced intermediate binary string approach (`String.fromCharCode` / `charCodeAt` via `btoa`/`atob`) with direct table-based base64 encoding/decoding, eliminating memory spikes on large buffers (e.g., StreamingBitmapIndexBuilder shards).
- **Static file handler null-byte bypass** — `safePath()` now re-checks for `\0` after `decodeURIComponent()` (prevents `%00` bypass) and catches malformed percent-encoding (e.g., `%ZZ`) instead of throwing.
- **`git warp serve` writerId validation** — The auto-generated writerId (`serve:host:port`) contained colons, which are not allowed by `validateWriterId`. Now sanitizes to `serve-host-port` by replacing invalid characters with dashes.
- **`git warp serve` port-0 writerId collision** — When binding to port 0 (OS-assigned ephemeral port), every invocation produced the same writerId `serve-127.0.0.1-0`. Now includes a timestamp and PID component (`ephemeral-<base36>-<pid>`) to prevent collisions even across concurrent invocations in the same millisecond.
- **`git warp serve` IPv6 URL bracketing** — IPv6 addresses like `::1` are now bracketed in WebSocket and HTTP URLs (`ws://[::1]:3000`) per RFC 3986.
- **Inspector WebSocket default URL** — Hardcoded `ws://localhost:3000` replaced with `window.location`-derived URL, so `--static` serving on any port connects correctly without needing `?server=` param.
- **JSDoc type annotations** — Resolved 39 pre-existing `tsc --noEmit` strict-mode errors across 17 source files. Added missing `encrypted`, `blobStorage`, and `patchBlobStorage` fields to JSDoc `@param`/`@typedef` types; created `WarpGraphWithMixins` typedef for mixin methods calling `_readPatchBlob`; installed `@types/ws` for Node WebSocket adapter; fixed `Uint8Array<ArrayBufferLike>` assignability issues; narrowed `chunking.strategy` literal types for CAS adapters; added type annotations to callback parameters in WS adapters.
- **Inspector: "Go live" after time-travel** — `setCeiling(Infinity)` now calls `socket.open()` to re-materialize at head instead of sending `seek` with no ceiling. The server also now accepts `Infinity` as a ceiling value (treating it as "materialize at head") for robustness.
- **Inspector: localStorage persistence timing** — Server URL is now persisted to `localStorage` only after a successful connection, preventing a bad URL from locking users into a reconnect loop on reload.
- **CasBlobAdapter error propagation** — `retrieve()` now uses `CasError.code` (`MANIFEST_NOT_FOUND`, `GIT_ERROR`) from `@git-stunts/git-cas` to identify legacy blob fallback cases, with message-based matching as a fallback for non-CasError exceptions. Previously used brittle string matching on all error messages.
- **Dead `writerIds` code removed** — `WarpServeService` no longer stores per-session `writerIds` from `open` messages. The field was populated but never consumed — all mutations use the server's writer identity.
- **`_broadcastDiff` dead-client resilience** — A single dead WebSocket connection in `_broadcastDiff` could abort the loop, preventing remaining subscribed clients from receiving the diff. Each `send()` is now wrapped in try/catch; dead connections are evicted.
- **`attachContent`/`attachEdgeContent` wire validation** — Mutation arg validation now requires string content for `attachContent` and `attachEdgeContent` over WebSocket JSON. Previously accepted any type via wildcard (`*`), but `Uint8Array` cannot survive JSON serialization.
- **BunWsAdapter `close()` fire-and-forget** — `BunWsAdapter.close()` used `void server.stop()` and returned immediately. Now awaits the `stop()` promise, ensuring graceful shutdown.
- **EncryptionError unused `code` option** — Removed `code` from the constructor options typedef. The error code is always `E_ENCRYPTED_PATCH`; the option was dead.
- **CasBlobAdapter `Buffer.from` → `TextEncoder`** — Replaced `Buffer.from(content, 'utf8')` with `new TextEncoder().encode(content)` for consistency with the Uint8Array domain boundary.
- **Crypto adapter hmac wrapping** — Replaced `new Uint8Array(result.buffer, result.byteOffset, result.byteLength)` with `new Uint8Array(result)` in both `defaultCrypto` and `NodeCryptoAdapter.hmac()`, preventing shared ArrayBuffer pool aliasing.
- **Test `Buffer` usage cleanup** — Replaced `Buffer.from()` in type-check consumer test and `Buffer.from(result.buffer)` in CasSeekCacheAdapter test with `TextEncoder`/`TextDecoder`.
- **Duplicate `open()` in encryption test** — Consolidated redundant second `WarpGraph.open()` call in `WarpGraph.encryption.test.js` into a second assertion on the same promise.

### Changed

- **BREAKING: Uint8Array migration** — All domain-layer and port contract types narrowed from `Buffer|Uint8Array` to `Uint8Array`. Return types of `readBlob()`, `hmac()`, `serialize()`, `getContent()`, `getEdgeContent()`, and all bitmap index methods now return `Uint8Array` instead of `Buffer`. Downstream TypeScript consumers using Buffer-specific APIs (`.toString('hex')`, `.equals()`) on return values must migrate to `hexEncode()`/`textDecode()` from `domain/utils/bytes.js` and standard comparison operators. Buffer is now confined to infrastructure adapters only.
- **`TrustCrypto` re-export shim deleted** — `src/domain/trust/TrustCrypto.js` (which re-exported from infrastructure) has been removed. Import directly from `src/infrastructure/adapters/TrustCryptoAdapter.js`. The domain layer no longer contains any infrastructure imports.
- **`buildSeekCacheKey` is now async** — Replaced direct `node:crypto` import with domain-local `defaultCrypto.hash()`, eliminating a hexagonal boundary violation. Both call sites were already async.
- **`process.stdout.columns` removed from visualization layer** — Terminal width is now injected from the CLI presenter (composition root). The visualization layer no longer references Node-only globals.
- **HTTP adapter DRY cleanup** — Shared `toPortRequest()`, error body constants, and pre-encoded byte arrays extracted into `httpAdapterUtils.js`. BunHttpAdapter and DenoHttpAdapter now import from the shared module.
- **Lazy CAS init extracted** — The duplicated lazy-promise-with-error-reset pattern in `CasBlobAdapter._getCas()` and `CasSeekCacheAdapter._getCas()` replaced with shared `createLazyCas()` factory in `lazyCasInit.js`.
- **`computeRecordId()` and `verifyRecordId()` are now async** — These functions in `TrustCanonical.js` now use the injected `CryptoPort` instead of importing `node:crypto` directly. Callers must `await` the result.
- **`hmac()` returns `Uint8Array`** — `NodeCryptoAdapter.hmac()`, `WebCryptoAdapter.hmac()`, and `defaultCrypto.hmac()` now return `Uint8Array` instead of `Buffer`. The raw HMAC digest bytes are identical; only the wrapper type changed.
- **`@git-stunts/git-cas` v3.0.0 → v5.3.0** — Two major version jump. New capabilities now available: `ObservabilityPort` (replaces EventEmitter), streaming restore, CDC chunking (98.4% chunk reuse), envelope encryption (DEK/KEK), key rotation, memory restore guards, encrypt-then-chunk dedup warnings, orphaned blob tracking, and constructor validation. No breaking changes for git-warp's usage — `CasSeekCacheAdapter` and `CasBlobAdapter` continue to work as-is.
- **CDC chunking for seek cache** — `CasSeekCacheAdapter` now uses content-defined chunking (`CdcChunker`) instead of fixed-size chunking. Consecutive seek snapshots share most content; CDC's rolling-hash boundaries yield ~98.4% chunk reuse on incremental edits, significantly reducing Git object storage for the seek cache.
- **Encrypted seek cache** — `CasSeekCacheAdapter` accepts an optional `encryptionKey` constructor param. When set, cached state snapshots are encrypted at rest using AES-256-GCM via git-cas.
- **CAS observability bridge** — New `LoggerObservabilityBridge` adapter translates git-cas `ObservabilityPort` calls (metric, log, span) into git-warp `LoggerPort` calls. `CasSeekCacheAdapter` accepts an optional `logger` param to surface CAS operations through git-warp's structured logging.
- **Blob attachments via CAS (B160)** — New `BlobStoragePort` and `CasBlobAdapter` provide a hexagonal abstraction for content blob storage. When `blobStorage` is injected, `attachContent()`/`attachEdgeContent()` store blobs via git-cas (CDC-chunked, optionally encrypted) instead of raw Git blobs. `getContent()`/`getEdgeContent()` retrieve via CAS with automatic fallback to raw Git blobs for backward compatibility with pre-CAS content.
- **Streaming seek cache restore (B163)** — `CasSeekCacheAdapter.get()` now prefers `cas.restoreStream()` (git-cas v4+) for I/O pipelining — chunk reads overlap with buffer accumulation. Falls back to `cas.restore()` for older git-cas versions.
- **Graph encryption at rest (B164)** — New `patchBlobStorage` option on `WarpGraph.open()`. When a `BlobStoragePort` (e.g. `CasBlobAdapter` with encryption key) is injected, patch CBOR is encrypted before writing to Git and decrypted on read. An `eg-encrypted: true` commit trailer marks encrypted patches. All 6 patch read sites and the write path are threaded. `EncryptionError` is thrown when attempting to read encrypted patches without a key. Mixed encrypted and unencrypted patches are fully supported — plain patches read via `persistence.readBlob()`, encrypted via `patchBlobStorage.retrieve()`.

### Added

- **`--writer-id` flag for `git warp serve`** — Allows setting an explicit, stable writer identity instead of the auto-derived `serve-<host>-<port>` value. Useful for reproducible testing and multi-instance orchestration where deterministic writer identities are needed.
- **`src/domain/utils/bytes.js`** — Portable byte-manipulation utilities replacing Node.js Buffer methods: `hexEncode`, `hexDecode`, `base64Encode`, `base64Decode`, `concatBytes`, `textEncode`, `textDecode`. Works identically on Node, Bun, Deno, and browsers.
- **ESLint `no-restricted-globals` for Buffer** — `Buffer` is now banned in `src/domain/**/*.js` via ESLint. Future regressions are caught at lint time.
- **`git warp serve --expose` flag** — Binding to a non-loopback address now requires `--expose` to prevent accidental network exposure. Without the flag, the command exits with a usage error.
- **`wsAdapterUtils.js`** — Shared utilities for WebSocket adapters (`normalizeHost`, `assertNotListening`, `messageToString`), following the `httpAdapterUtils.js` pattern. All three WS adapters (Bun, Deno, Node) now use these instead of duplicating host normalization, listen guards, and message decoding.
- **Inspector: architecture pivot to WebSocket** — Rewired the Vue app from in-memory `WarpGraph` instances to a live WebSocket connection via `WarpSocket`. The browser now connects to `git warp serve` and views/edits a real Git-backed graph. Replaced the 4-viewport multi-writer demo with a single-viewport, single-connection model. All mutations go through `socket.mutate()` and state updates arrive via server-pushed diffs.
- **Bun + Deno WebSocket adapters** — `git warp serve` now auto-detects the runtime and uses native WebSocket APIs on all three platforms. `BunWsAdapter` uses `Bun.serve()` with the `websocket` handler option; `DenoWsAdapter` uses `Deno.serve()` + `Deno.upgradeWebSocket()`. The `serve` CLI command dynamically imports only the relevant adapter via `createWsAdapter()`, so the `ws` npm package is never loaded on Bun/Deno.
- **Static file serving** — `git warp serve --static <dir>` serves a built SPA (or any static directory) over HTTP on the same port as the WebSocket server. Supports SPA client-side routing fallback, correct MIME types for common web assets, and path traversal protection.
- **Browser-compatible `InMemoryGraphAdapter`** — Replaced hard `node:crypto` and `node:stream` imports with lazy-loaded fallbacks. A new `hash` constructor option lets callers inject a synchronous SHA-1 function for environments where `node:crypto` is unavailable (e.g. browsers). `node:stream` is now dynamically imported only in `logNodesStream()`.
- **Browser-safe `defaultCrypto`** — The domain-level crypto default now lazy-loads `node:crypto` via top-level `await import()` with a try/catch, so importing `WarpGraph` in a browser no longer crashes at module evaluation time. Callers must inject a CryptoPort explicitly when `node:crypto` is unavailable.
- **`sha1sync` utility** (`@git-stunts/git-warp/sha1sync`) — Minimal synchronous SHA-1 implementation (~110 LOC) for browser content addressing with `InMemoryGraphAdapter`. Not for security — only for Git object ID computation.
- **`browser.js` entry point** (`@git-stunts/git-warp/browser`) — Curated re-export of browser-safe code: `WarpGraph`, `InMemoryGraphAdapter`, `WebCryptoAdapter`, CRDT primitives, errors, and `generateWriterId`. No `node:` imports in the critical path.
- **Documentation enhancements in README.md** — Added a high-level Documentation Map, a detailed Graph Traversal Directory, an expanded Time-Travel (Seek) guide, and updated Runtime Compatibility information (Node.js, Bun, Deno).
- **Local-First Applications use-case** — Added git-warp as a backend for LoFi software.

### Removed

- **Inspector extracted to standalone repo** — The Git WARP Inspector (formerly `demo/browsa/`) has been extracted to [git-stunts/git-warp-web-inspector](https://github.com/git-stunts/git-warp-web-inspector). The `demo/` directory, `test/unit/browsa/`, and `TASKS.md` have been removed from this repository.
- **Inspector: scenario runner** — Removed `ScenarioPanel.vue` and all scenario infrastructure. Multi-writer scenarios don't apply to the single-connection WebSocket model.
- **Inspector: in-memory sync** — Removed `InProcessSyncBus.js` and `InsecureCryptoAdapter.js`. No in-memory sync or browser-side crypto needed with the server-backed architecture.
- **Inspector: multi-viewport grid** — Removed 4-viewport layout, sync buttons, and online/offline toggles. Multiple browser windows serve the multi-writer use case instead.
- **Inspector: Vite stubs** — Removed `src/stubs/` directory (empty.js, node-crypto.js, node-stream.js, node-module.js), `trailerCodecBufferShim()` plugin, and all resolve aliases. The browser no longer imports git-warp — it communicates via WebSocket only.

### Security

- **WebSocket mutation op allowlist** — `WarpServeService._handleMutate` now validates mutation ops against `ALLOWED_MUTATE_OPS` (`addNode`, `removeNode`, `addEdge`, `removeEdge`, `setProperty`, `setEdgeProperty`, `attachContent`, `attachEdgeContent`). Previously, any method on the `PatchBuilderV2` prototype could be invoked by a WebSocket client, including internal methods.
- **WebSocket mutation arg validation** — `WarpServeService._applyMutateOps` now validates argument count and types per-op before calling `patch[op](...args)`. Untrusted JSON args with wrong types or counts are rejected with `E_INVALID_ARGS`.
- **Protocol payload validation** — All `WarpServeService` message handlers (`open`, `mutate`, `inspect`, `seek`) now validate incoming payloads for required fields and correct types before processing. Invalid payloads receive `E_INVALID_PAYLOAD` error envelopes.
- **`hexDecode` input validation** — `hexDecode()` now throws `RangeError` on odd-length or non-hex input instead of silently coercing invalid characters to `0x00`.
- **WarpSocket request timeout** — `WarpSocket._request()` now enforces a configurable timeout (default 30s). Pending requests that receive no server response reject with a timeout error instead of leaking forever.
- **Vite `allowedHosts` scoped** — Inspector dev server no longer sets `allowedHosts: true`. Restricted to `localhost` and `127.0.0.1` to prevent DNS rebinding.

### Documentation

- **README `git warp serve` flags** — Added `--expose` and `--writer-id` to the CLI usage example.

## [13.1.0] - 2026-03-04

### Added

- **5 new graph algorithms in `GraphTraversal`** — `levels()` (longest-path level assignment for DAGs), `transitiveReduction()` (minimal edge set preserving reachability), `transitiveClosure()` (all implied reachability edges with `maxEdges` safety), `rootAncestors()` (find all in-degree-0 ancestors via backward BFS). All methods respect `NeighborProviderPort` abstraction, support `AbortSignal` cancellation, and produce deterministic output. Corresponding `LogicalTraversal` facade methods added. New error code: `E_MAX_EDGES_EXCEEDED`.
- **4 new test fixtures** — `F15_WIDE_DAG_FOR_LEVELS`, `F16_TRANSITIVE_REDUCTION`, `F17_MULTI_ROOT_DAG`, `F18_TRANSITIVE_CLOSURE_CHAIN` in the canonical fixture DSL.
- **BFS reverse reachability verification tests** — confirms `bfs(node, { direction: 'in' })` correctly discovers all backward-reachable ancestors.
- **`roaring-wasm` WASM fallback for Bun/Deno bitmap indexes** — `initRoaring()` now has a three-tier fallback chain: (1) ESM `import('roaring')`, (2) CJS `createRequire('roaring')`, (3) `import('roaring-wasm')` with WASM initialization. The WASM tier activates automatically when native V8 bindings are unavailable (Bun's JSC, Deno). Bitmap index tests (`materializedView`, `materialize.checkpointIndex.notStale`) are no longer excluded from the Bun test suite. Serialization formats are wire-compatible — portable bitmaps produced by native and WASM are byte-identical.

### Fixed

- **Roaring native module loading under Bun** — `initRoaring()` now catches dynamic `import('roaring')` failures and falls back to `createRequire()` for direct `.node` binary loading.
- **Stale `nativeAvailability` cache on `initRoaring()` reinit** — `getNativeRoaringAvailable()` now returns the correct value after swapping roaring implementations via `initRoaring(mod)`. Previously, the cached availability from the old module was returned.
- **Lost root causes on roaring load failure** — when all three tiers (native ESM, CJS require, WASM) fail, `initRoaring()` now throws `AggregateError` with per-tier errors instead of a plain `Error`, preserving diagnostic detail.

### Changed

- **ROADMAP priority triage** — 45 standalone items sorted into 6 priority tiers (P0–P6) with wave-based execution order and dependency chain mapping. Replaced flat Near-Term table with priority-grouped sub-tables. All milestones (M10–M14) marked complete. Inventory corrected to 133 total tracked items.
- **Vitest 2.1.9 → 4.0.18** — major test framework upgrade. Migrated deprecated `test(name, fn, { timeout })` signatures to `test(name, { timeout }, fn)` across 7 test files (40 call sites). Fixed `vi.fn().mockImplementation()` constructor mocks to use `function` expressions per Vitest 4 requirements. Resolves 5 remaining moderate-severity npm audit advisories (`esbuild` [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99), `vite`, `@vitest/mocker`, `vite-node`, `vitest`). **`npm audit` now reports 0 vulnerabilities.**

## [13.0.1] — 2026-03-03

### Fixed

- **Dev dependency security updates** — resolved 4 high-severity advisories in transitive dev dependencies: `tar` 7.5.2 → 7.5.9 ([GHSA-r6q2-hw4h-h46w](https://github.com/advisories/GHSA-r6q2-hw4h-h46w), [GHSA-34x7-hfp2-rc4v](https://github.com/advisories/GHSA-34x7-hfp2-rc4v), [GHSA-8qq5-rm4j-mr97](https://github.com/advisories/GHSA-8qq5-rm4j-mr97), [GHSA-83g3-92jg-28cx](https://github.com/advisories/GHSA-83g3-92jg-28cx)), `rollup` 4.55.1 → 4.59.0 ([GHSA-mw96-cpmx-2vgc](https://github.com/advisories/GHSA-mw96-cpmx-2vgc)), `minimatch` 3.1.2/9.0.5/10.1.1 → 3.1.5/9.0.9/10.2.4 ([GHSA-3ppc-4f35-3m26](https://github.com/advisories/GHSA-3ppc-4f35-3m26), [GHSA-7r86-cg39-jmmj](https://github.com/advisories/GHSA-7r86-cg39-jmmj), [GHSA-23c5-xmqv-rm74](https://github.com/advisories/GHSA-23c5-xmqv-rm74)), `@isaacs/brace-expansion` 5.0.0 replaced by `brace-expansion` 5.0.4 ([GHSA-7h2j-956f-4vf2](https://github.com/advisories/GHSA-7h2j-956f-4vf2)). No runtime dependencies affected.

## [13.0.0] — 2026-03-03

### Added

- **Observer API stabilized (B3)** — `subscribe()` and `watch()` promoted to `@stability stable` with `@since 13.0.0` annotations. Fixed `onError` callback type from `(error: Error)` to `(error: unknown)` to match runtime catch semantics. `watch()` pattern param now correctly typed as `string | string[]` in `_wiredMethods.d.ts`.
- **`graph.patchMany()` batch patch API (B11)** — applies multiple patch callbacks sequentially. Each callback sees state from prior commits. Returns array of commit SHAs. Inherits reentrancy guard from `graph.patch()`.
- **Causality bisect (B2)** — `BisectService` performs binary search over a writer's patch chain to find the first bad patch. CLI: `git warp bisect --good <sha> --bad <sha> --test <cmd> --writer <id>`. O(log N) materializations. Exit codes: 0=found, 1=usage, 2=range error, 3=internal.

### Changed

- **BREAKING: `getNodeProps()` returns `Record<string, unknown>` instead of `Map<string, unknown>` (B100)** — aligns with `getEdgeProps()` which already returns a plain object. Callers must replace `.get('key')` with `.key` or `['key']`, `.has('key')` with `'key' in props`, and `.size` with `Object.keys(props).length`. `ObserverView.getNodeProps()` follows the same change.
- **GraphPersistencePort narrowing (B145)** — domain services now declare focused port intersections (`CommitPort & BlobPort`, etc.) in JSDoc instead of the 23-method composite `GraphPersistencePort`. Removed `ConfigPort` from the composite (23 → 21 methods); adapters still implement `configGet`/`configSet` on their prototypes. Zero behavioral change.
- **Codec trailer validation extraction (B134, B138)** — created `TrailerValidation.js` with `requireTrailer()`, `parsePositiveIntTrailer()`, `validateKindDiscriminator()`. All 4 message codec decoders now use shared helpers exclusively. Patch and Checkpoint decoders now also perform semantic field validation (graph name, writer ID, OID, SHA-256) matching the Audit decoder pattern. Internal refactor for valid inputs, with stricter rejection of malformed messages.
- **HTTP adapter shared utilities (B135)** — created `httpAdapterUtils.js` with `MAX_BODY_BYTES`, `readStreamBody()`, `noopLogger`. Eliminates duplication across Node/Bun/Deno HTTP adapters. Internal refactor, no behavioral change.
- **Bitmap checksum extraction (B136)** — moved duplicated `computeChecksum()` from both bitmap builders to `checksumUtils.js`. Internal refactor, no behavioral change.
- **BitmapNeighborProvider lazy validation (B141)** — constructor no longer throws when neither `indexReader` nor `logicalIndex` is provided. Validation moved to `getNeighbors()`/`hasNode()` method entry.

### Removed

- **BREAKING: `PerformanceClockAdapter` and `GlobalClockAdapter` exports (B140)** — both were deprecated re-exports of `ClockAdapter`. Deleted shim files, removed from `index.js`, `index.d.ts`, and `type-surface.m8.json`. Use `ClockAdapter` directly.

### Fixed

- **Test hardening (B130)** — replaced private field access (`_idToShaCache`, `_snapshotState`, `_cachedState`) with behavioral assertions in `BitmapIndexReader.test.js`, `PatchBuilderV2.snapshot.test.js`, and `WarpGraph.timing.test.js`.
- **Fake timer lifecycle (B131)** — moved `vi.useFakeTimers()` from `beforeAll` to `beforeEach` and `vi.useRealTimers()` into `afterEach` in `WarpGraph.watch.test.js`.
- **Test determinism (B132)** — seeded `Math.random()` in benchmarks with Mulberry32 RNG (`0xDEADBEEF`), added `seed: 42` to all fast-check property tests, replaced random delays in stress test with deterministic values.
- **Global mutation documentation (B133)** — documented intentional `globalThis.Buffer` mutation in `noBufferGlobal.test.js` and `crypto.randomUUID()` usage in `SyncAuthService.test.js`.
- **Code review fixes (B148):**
  - **CLI hardening** — added `--writer` validation to bisect, SHA format regex on `--good`/`--bad`, rethrow ENOENT/EACCES from test command runner instead of swallowing.
  - **BisectService cleanup** — removed dead code, added invariant comment, replaced `BisectResult` interface with discriminated union type, fixed exit code constant.
  - **Prototype-pollution hardening** — `Object.create(null)` for property bags in `getNodeProps`, `getEdgeProps`, `getEdges`, `buildPropsSnapshot`; fixed indexed-path null masking in `getNodeProps`.
  - **Docs housekeeping** — reconciled ROADMAP inventory counts (24→29 done), fixed M11 sequencing, removed done items from priority tiers, fixed stale test vector counts (6→9), corrected Deno test name, moved B100 to `### Changed`.

## [12.4.1] — 2026-02-28

### Fixed

- **tsconfig.src.json / tsconfig.test.json missing d.ts includes** — added `globals.d.ts` and `_wiredMethods.d.ts` to both split configs; eliminated 113 + 634 false TS2339 errors for WarpGraph wired methods.
- **TestPatch typedef divergence** — `TemporalQuery.checkpoint.test.js` used hand-rolled `TestPatch` that drifted from `PatchV2` (`schema: number` vs `2|3`, `context: Map` vs plain object); replaced with `PatchV2` import.
- **JSR dry-run deno_ast panic** — deduplicated `@git-stunts/alfred` import specifiers in `GitGraphAdapter.js` to work around deno_ast 0.52.0 overlapping text-change bug.
- **`check-dts-surface.js` default-export regex** — `extractJsExports` and `extractDtsExports` captured `class`/`function` keywords instead of identifier names for `export default class Foo` / `export default function Foo` patterns.

### Changed

- **`@param {Object}` → inline typed shapes (190 sites, 72 files)** — every `@param {Object} foo` + `@param {type} foo.bar` sub-property group collapsed to `@param {{ bar: type }} foo`.
- **`@property {Object}` → typed shapes (6 sites)** — `StateDiffResult`, `HealthResult`, `TrustAssessment`, `PatchEntry`.
- **`{Function}` → typed signatures (4 sites)** — `NodeHttpAdapter`, `BunHttpAdapter`, `DenoHttpAdapter` handler/logger params.
- **`{Object}` → `Record<string, unknown>` (1 site)** — `defaultCodec.js` constructor guard cast.
- **`{Buffer}` → `{Uint8Array}` across ports/adapters** — multi-runtime alignment (Node/Bun/Deno).
- **`globals.d.ts` augmented** — added `declare var Bun` / `declare var Deno` for `globalThis.*` access.
- **`parseCommandArgs` generic return** — `@template T` + `ZodType<T>` so callers get schema-inferred types.
- **JoinReducer typed shapes** — added `OpLike`/`PatchLike` typedefs; replaced 10 `{Object}` params.
- **GitGraphAdapter typed shapes** — added `GitPlumbingLike`/`CollectableStream` typedefs; extracted `RetryOptions` typedef to deduplicate import specifiers.
- **`onError` callback type widened** — `subscribe.methods.js` `onError` param changed from `Error` to `unknown` to match runtime catch semantics.
- **`WriterId.resolveWriterId` param type** — `explicitWriterId` widened from `string|undefined` to `string|null|undefined` to match defensive null check.
- **`ConsoleLogger` level param type** — widened from `number` to `number|string` to match string-based `LEVEL_NAMES` lookup.
- **`StateSerializerV5` typedef extraction** — `StateHashOptions` typedef replaces duplicated inline type on `computeStateHashV5`.
- **`StreamingBitmapIndexBuilder.onFlush` type** — replaced `Function|undefined` with precise callback signature.
- **`HealthCheckService._computeHealth` return type** — narrowed `status: string` to `'healthy'|'degraded'|'unhealthy'`.
- **`DagTraversal`/`DagTopology` constructors** — removed redundant inline type casts (JSDoc `@param` suffices).
- **`parseCursorBlob` examples** — replaced `Buffer.from()` with `TextEncoder.encode()` to match `Uint8Array` param type.

## [12.4.0] — 2026-02-28

### Added

- **Reserved graph name validation (B78)** — `validateGraphName()` rejects ref-layout keywords (`writers`, `checkpoints`, `coverage`, etc.) as graph name segments.
- **`listRefs()` limit parameter (B77)** — optional `{ limit }` options bag; `GitGraphAdapter` passes `--count=N`, `InMemoryGraphAdapter` slices.
- **`WARP_QUICK_PUSH` env var (B82)** — pre-push hook skips unit tests when set to `1` or `true`.
- **`--quiet` flag for surface validator (B84)** — suppresses stdout; stderr (errors/warnings) always flows.
- **`PersistenceError` with typed error codes (B120)** — `E_MISSING_OBJECT`, `E_REF_NOT_FOUND`, `E_REF_IO` replace brittle `message.includes()` checks.
- **`createCircular(n)` / `createDiamond()` test topology helpers (B121)** — reusable graph fixtures for traversal tests.
- **Checkpoint validation edge-case tests (B122)** — 21 tests covering schema mismatch, empty state, missing frontier.
- **Surface validator unit tests (B92)** — 34 tests for `parseExportBlock`, `extractJsExports`, `extractDtsExports`.
- **Type surface manifest completeness** — 85 type/interface/class exports added; 0 errors, 0 warnings.

### Changed

- **STANK audit relocated** — moved `STANK.md` to `docs/audits/2026-02-complexity-audit.md` and reconciled all 46 items with v12.2.1 disposition statuses (45 fixed, 1 deferred to M13).
- **`MIGRATION_PROBLEM.md` relocated (N3)** — moved to `docs/design/MIGRATION_PROBLEM.md`.
- **ROADMAP format (N2)** — normalized B46/B47/B26/B71/B126 done markers to `~~**X**~~ — **DONE.**` style.
- **`no-empty` rule annotated (N1)** — added comment documenting B126 intent (rule already active via `eslint:recommended`).
- **ROADMAP inventory table (R2)** — moved B26/B46/B47/B71/B126 from Standalone to Standalone (done); counts reconciled.
- **MIGRATION_PROBLEM.md fenced code block** — added `text` language tag (MD040).

### Refactored

- **`parseExportBlock()` extracted as shared helper (B93)** — accepts block body; reused by JS and `.d.ts` extractors.
- **`GitAdapterError` → `PersistenceError` (B120)** — domain error class is now adapter-agnostic.

### Fixed

- **`listRefs` error wrapping (review)** — `GitGraphAdapter.listRefs()` now wraps Git errors via `wrapGitError`, consistent with all other adapter methods.
- **Error classifier exit-code guards (review)** — `isRefNotFoundError` and `isRefIoError` now gate on exit codes 128/1, preventing broad pattern matches from misclassifying non-ref errors.
- **`NodeHttpAdapter.dispatch` handler type (review)** — upgraded from bare `Function` to typed `HttpRequest → HttpResponse` signature.
- **`PersistenceError` constructor redundancy (review)** — removed duplicate `code` param from `super()` options.
- **JSDoc wildcards `{[x: string]: *}` → `unknown` in TickReceipt (B52)** — replaced non-standard JSDoc wildcard with `unknown`.
- **SyncAuthService `keys` param documented as required (B52)** — constructor JSDoc corrected.
- **Misleading `= {}` constructor defaults removed (B51)** — `DagTraversal`, `DagPathFinding`, `DagTopology`, `BitmapIndexReader` no longer suggest optional dependencies.
- **Surface validator regexes now match `export declare interface/type` (B91)** — `.d.ts` exports no longer missed.
- **`extractJsExports` now matches `export class` (B94)** — class exports included in surface extraction.
- **HttpServerPort request/response types upgraded (B55)** — `Object` → proper typedefs.
- **`skippedWriters` added to `syncWith` manifest return type (B50)** — type surface now reflects actual return shape.
- **`new Date()` and `Date()` banned in domain code (M2)** — added `NewExpression[callee.name='Date']` and `CallExpression[callee.name='Date']` ESLint selectors; three legitimate call sites annotated with `eslint-disable`.
- **Writer logger fallback (L1)** — `Writer._logger` defaults to `nullLogger` instead of `undefined`, preventing downstream NPE when no logger is injected.
- **PatchBuilderV2 logger type (L2)** — `@param`/`@type` narrowed from `{ warn: Function }` to `LoggerPort`.
- **Delete-guard test used `console.warn` spy (M1)** — replaced stale `console.warn` spy with injected mock logger; `child()` now returns self.
- **Fork name random suffix (L4)** — `.padEnd(8, '0')` guarantees 8-char suffix from `Math.random().toString(36)`.
- **ORSet error message em dash (L5)** — replaced `—` with `--` for ASCII-safe error messages.

## [12.3.0] — 2026-02-28

### Added

- **M13 internal canonicalization (ADR 1)** — edge property operations are now semantically honest internally. The reducer, receipts, provenance, and builder all operate on canonical `NodePropSet`/`EdgePropSet` ops. Legacy raw `PropSet` is normalized at reducer entry points and lowered back at write time.
- **OpNormalizer** — new `normalizeRawOp()` / `lowerCanonicalOp()` boundary conversion module (`src/domain/services/OpNormalizer.js`).
- **Raw/canonical op set split** — `RAW_KNOWN_OPS` (6 wire types), `CANONICAL_KNOWN_OPS` (8 types), `isKnownRawOp()`, `isKnownCanonicalOp()` exported from JoinReducer. `isKnownOp()` deprecated as alias for `isKnownRawOp()`.
- **Reserved-byte validation** — `PatchBuilderV2._assertNoReservedBytes()` rejects `\0` in identifiers and `\x01` prefix in node IDs on new writes.
- **Version namespace separation** — `PATCH_SCHEMA_V2`/`PATCH_SCHEMA_V3` constants in MessageSchemaDetector (re-exported from WarpMessageCodec). `CHECKPOINT_SCHEMA_STANDARD`/`CHECKPOINT_SCHEMA_INDEX_TREE` constants in CheckpointService.
- **TickReceipt canonical types** — `OP_TYPES` expanded with `NodePropSet` and `EdgePropSet`; receipts use canonical type names.
- **ADR governance** — ADR 1 (internal canonicalization), ADR 2 (wire-format deferral), ADR 3 (readiness gates for future cutover) in `adr/`.
- **ADR 2 tripwire tests** — `SyncProtocol.wireGate.test.js` (5 tests) and `JoinReducer.opSets.test.js` (17 tests) prove canonical ops are rejected on the wire.
- **GitHub issue template** — `adr-2-readiness-review.yml` for ADR 3 gate reviews.
- **Go/no-go checklist** — `docs/checklists/adr-2-go-no-go-checklist.md` for ADR 3 enforcement.
- **PR template** — `.github/pull_request_template.md` with ADR safety checks.

### Fixed

- **Sync wire gate accepted canonical-only ops** — `SyncProtocol.applySyncResponse()` now uses `isKnownRawOp()` instead of `isKnownOp()`, rejecting `NodePropSet`/`EdgePropSet` on the wire before ADR 2 capability cutover.

### Changed

- **ROADMAP updated** — M13 internal canonicalization marked DONE; wire-format half deferred by ADR 3. M11 COMPASS II marked NEXT (unblocked).

## [12.2.1] — 2026-02-28

### Fixed

- **`readRef` double I/O (J3)** — single `rev-parse --verify --quiet` replacing redundant `refExists` + `rev-parse` two-call pattern.
- **`readTree` sequential blob reads (J4)** — pooled concurrent reads with batch size 16 via `Promise.all`.
- **`findAttachedData` O(E+P) scan (J6)** — string prefix/infix checks instead of split+compare on every edge key.
- **Schema version recomputed per write (J7)** — `_hasEdgeProps` boolean cache set once in `setEdgeProperty()`.
- **Checkpoint load swallows corruption (J14)** — now catches only "not found" conditions; decode/corruption errors propagate.
- **Receipt-path removal O(N\*M) (B67/T1)** — `nodeRemoveOutcome`/`edgeRemoveOutcome` now use `buildDotToElement` reverse index.
- **`orsetClone` via empty join (B73/T2)** — dedicated `orsetClone()` function replacing `orsetJoin(x, empty)` pattern.
- **`orsetJoin` inconsistent cloning (T11)** — b-branch now clones dots via `new Set()` matching a-branch pattern.
- **`orsetSerialize` O(N log N) decodes (T37)** — pre-decodes all dots before sorting, reducing decode calls from O(N log N) to O(N).
- **`canonicalStringify` stack overflow on cycles (T18)** — added `WeakSet`-based cycle detection; throws `TypeError` on circular references. Stack-based tracking allows valid shared (non-circular) references.
- **`matchGlob` unbounded regex cache (T19)** — cache now clears when exceeding 1000 entries.
- **`commitNode`/`commitNodeWithTree` duplication (T6)** — extracted shared logic into `_createCommit` helper.
- **`PatchSession` generic Error on post-commit ops (T33)** — now throws `WriterError` with code `SESSION_COMMITTED`.
- **`schemas.js` Infinity/NaN validation (T28)** — added `Number.isFinite` refinement to all `z.coerce.number()` chains.
- **`SyncProtocol` scattered Map↔Object conversions (T23)** — extracted `frontierToObject`/`objectToFrontier` helpers.
- **`IncrementalIndexUpdater` O(L) max-ID loop (T35)** — cached `_nextLabelId` for O(1) per new label.

### Documentation

- **`_hasSchema1Patches` tip-only semantics (J16)** — JSDoc clarifying heuristic checks writer tips only, not full history.
- **`vvDeserialize` zero-counter elision (B75/T9)** — JSDoc + debug assertion in `vvSerialize`.
- **Writer `_commitInProgress` guard (B74/T32)** — JSDoc documenting reentrancy safety and finally-block reset.
- **TSK TSK documentation batch** — 20+ JSDoc/comment additions across CheckpointService (T4, T25, T26), GitGraphAdapter (T5, T7), CborCodec (T8), LWW (T10), EventId (T12), Dot (T22), VersionVector (T38), LRUCache (T20), RefLayout (T31), QueryBuilder (T13), MaterializedViewService (T14, T34), WriterError (T16), StorageError (T17, T29), SyncProtocol (T24), infrastructure (T27), JoinReducer (T3), IncrementalIndexUpdater (T36).

### Refactored

- **`MaterializedViewService` DRY (T15)** — extracted `PROPS_PREFIX` constant.
- **`IncrementalIndexUpdater` stale `_nextLabelId` (CR-1)** — reset cached label ID on each `computeDirtyShards` call so freshly-loaded labels don't collide with prior state.
- **`matchGlob` cache eviction boundary (CR-2)** — insert before evict + `>=` threshold so just-compiled regex survives the clear.
- **`MaterializedViewService` import ordering (CR-3)** — moved `PROPS_PREFIX` constant below all imports.
- **`canonicalStringify` shared-reference false positive (CR-R1)** — cycle detection now uses stack-based tracking (try/finally delete) instead of ever-growing seen set, so valid DAG structures with shared references are not rejected.
- **`nodeRemoveOutcome`/`edgeRemoveOutcome` iterate normalized Set (CR-R2)** — effectiveness loop now iterates `targetDots` (the normalized Set) instead of raw `op.observedDots` for consistency with the reverse-index lookup.

- **`join()` overwrites merged state (S1)** — `join()` now installs the merged state as canonical (`_stateDirty = false`) with synchronous adjacency build, instead of setting `_stateDirty = true` which caused `_ensureFreshState()` to throw `E_STALE_STATE` or trigger a full `materialize()` that discarded the merge result. Version vector is cloned from the merged frontier. (B108)
- **`_cachedViewHash` leak in dirty paths** — `_onPatchCommitted` fallback path and `_maybeRunGC` frontier-changed path now clear `_cachedViewHash` when setting `_stateDirty = true`, maintaining the coherence invariant. (B108)
- **Sync stale-read after apply (C1)** — `applySyncResponse` now routes through `_setMaterializedState()` instead of raw `_cachedState` assignment, rebuilding adjacency, indexes, and view. Previously queries after sync could return stale index/provider data. (B105)
- **Sync bookkeeping race on install failure** — `applySyncResponse` now defers `_lastFrontier`/`_patchesSinceGC` mutations until after `_setMaterializedState` succeeds, preventing inconsistent bookkeeping if state install throws. (CR-50)
- **Unknown sync ops silently dropped (C2)** — `applySyncResponse` in `SyncProtocol` now validates every op against `isKnownOp()` before `join()`. Unknown ops throw `SchemaUnsupportedError` (fail closed) instead of being silently ignored. (B106)
- **Sync divergence exception-as-control-flow (S3)** — `processSyncRequest` now performs an `isAncestor()` pre-check (when available on persistence) to detect diverged writers without the expensive chain walk. Falls back to `loadPatchRange` throw for adapters without `isAncestor`. (B107)
- **Diff-aware eager post-commit path (B114)** — `_onPatchCommitted` now uses `applyWithDiff()` on the non-audit eager path and passes the resulting patch diff through `_setMaterializedState(..., { diff })`, enabling incremental index updates instead of forcing full rebuild work on every clean-cache commit.
- **Checkpoint ancestry validation complexity (B115)** — `_loadPatchesSince()` now validates `_validatePatchAgainstCheckpoint()` once per writer tip (not once per patch), reducing repeated ancestry walks on long patch chains.
- **`_setMaterializedState` diff arg compatibility** — state install now accepts both legacy positional diff calls (`_setMaterializedState(state, diff)`) and the new options form (`_setMaterializedState(state, { diff })`) to prevent silent fallback to full index rebuilds at older call sites.
- **Incremental index re-add restore scan (S5)** — `IncrementalIndexUpdater` now separates genuinely-new nodes from re-added nodes and restores implicit edges via an endpoint adjacency cache keyed by `state.edgeAlive`, avoiding full alive-edge rescans on re-add paths. (B66)
- **`_purgeNodeEdges` bitmap churn (S6)** — dead-node row purge now deserializes once, mutates in place (`bitmap.clear()`), and serializes once for both forward and reverse owner-row loops. (B113)
- **Incremental adjacency cache coherency on reused updater instances** — once initialized, `IncrementalIndexUpdater` now reconciles `_edgeAdjacencyCache` on every diff (including non-readd diffs), preventing stale edge restoration candidates after edge membership changes. (PR-52 follow-up)

### Changed

- **`syncWith()` returns `skippedWriters`** — callers can now observe which writers were skipped during sync (e.g. due to divergence) via `result.skippedWriters`. (B105)
- **Removed `_invalidateDerivedCaches()`** — replaced by canonical `_setMaterializedState()` path; derived caches are now rebuilt rather than nulled. (B105)

### Types

- **`index.d.ts` — `skippedWriters` on sync types** — added `skippedWriters` to `SyncResponse`, `ApplySyncResult`, and `syncWith()` return type to match runtime behavior. (H1)
- **`SyncController.syncWith` JSDoc** — widened `@returns` to include full `skippedWriters` shape with `localSha`/`remoteSha`; made non-optional. (M2/M3)
- **Replaced bare `Function` type** — `SyncProtocol` `isAncestor` check now uses `(...args: unknown[]) => unknown` instead of `Function`. (L3)

### Tests

- **`_onPatchCommitted` dirty-path assertion** — coverage gap test now also asserts `_stateDirty === true`. (L1)
- **`_setMaterializedState` rejection-path test** — verifies `applySyncResponse` does not advance `_lastFrontier`/`_patchesSinceGC` when state install fails. (CR-50)
- **Eager diff passthrough regressions** — added unit coverage verifying `_onPatchCommitted` forwards a real diff in non-audit mode and `{ diff: null }` in audit mode.
- **State install diff-call compatibility regressions** — added tests proving `_setMaterializedState` preserves incremental behavior for both positional and object diff arguments.
- **Tip-only checkpoint validation regression** — added `_loadPatchesSince` test asserting one ancestry validation per non-empty writer chain using the writer tip SHA.
- **IncrementalIndexUpdater performance regressions** — added coverage for new-node add path (no re-add edge restoration side effects) and node-removal purge behavior across forward/reverse edge rows. (B66/B113)
- **IncrementalIndexUpdater cache-coherency regression** — added a reused-instance multi-diff sequence ensuring node re-add restoration reflects current `edgeAlive` membership after intermediate edge add/remove diffs. (PR-52 follow-up)

## [12.2.0] — 2026-02-27

### Changed

- **`topologicalSort` O(N log N) MinHeap** — replaced O(N²) sorted-array merge with MinHeap-backed ready queue in Kahn's algorithm. Removed dead `_insertSorted` method. (B68)
- **`QueryBuilder` bounded concurrency + props memo** — `run()` now batches `getNodeProps()` calls in chunks of 100 via `batchMap()` and caches results in a per-run `propsMemo` Map, eliminating redundant property fetches across where-clauses, result building, and aggregation. (B69)
- **Checkpoint `visible.cbor` removed** — checkpoints no longer write the redundant visible-projection blob. `loadCheckpoint()` never used it for resume (state.cbor is authoritative). Saves one blob write + serialize per checkpoint. (J5)

### Added

- **Fast-return materialization guard** — `_materializeGraph()` now returns cached result immediately when `!_stateDirty && _materializedGraph`, skipping a full `materialize()` round-trip for callers like QueryBuilder and LogicalTraversal. (S9)
- **`_indexDegraded` flag** — WarpGraph now tracks whether the bitmap index build failed. Set `true` on `_buildView()` catch, `false` on success. Purely additive — no behavioral change yet. (J11)
- **PatchBuilderV2 snapshot tests (C4)** — 4 tests verifying lazy snapshot capture, stability after mutation, null state handling, and no-capture for add operations.
- **JoinReducer validation tests (C2/C3)** — 7 tests documenting unknown-op-type silent ignore (forward-compat baseline), empty ops/patches safety, and malformed-op crash behavior on both fast and receipt paths.
- **BATS trust-sync tests** — `cli-trust-sync.bats` (4 tests) + `seed-trust-sync.js` helper exercising trust evaluation with multiple writers: enforce+untrusted exit 4, warn exit 0, JSON shape with evaluatedWriters/untrustedWriters, trusted-only pass.

### Fixed

- **Poll validation hardened** — `watch()` now rejects `NaN` and `Infinity` via `Number.isFinite()` and uses `poll !== undefined` instead of truthiness gating to prevent silent no-ops.
- **Empty array pattern rejection** — `observer()`, `watch()`, and `translationCost()` now reject empty arrays (`[]`) as match patterns instead of silently creating no-op watchers.
- **JSDoc type consistency** — `translationCost()` param types updated from `{string}` to `{string|string[]}` and `watch()` `@throws` updated to reflect array support.

## [12.1.0] — 2026-02-25

### Added

- **Multi-pattern glob support** — `graph.observer()`, `query().match()`, and `translationCost()` now accept an array of glob patterns (e.g. `['campaign:*', 'milestone:*']`). Nodes matching _any_ pattern in the array are included (OR semantics).
- **Centralized `matchGlob` utility** (`src/domain/utils/matchGlob.js`) — unified glob matching logic with regex caching and support for array-based multi-pattern matching.
- **Release preflight** — `npm run release:preflight` runs a 10-check local gate before tagging. CI (`release.yml`) now also enforces CHANGELOG and README checks on tag push.

### Fixed

- **Type declarations for multi-pattern glob** — `index.d.ts` `QueryBuilder.match()` and `ObserverConfig.match` now accept `string | string[]`, matching runtime behavior. JSDoc annotations updated in `ObserverView`, `QueryBuilder`, `TranslationCost`, and `query.methods`.

## [12.0.0] — 2026-02-25

### Changed

- **Documentation updated for v12.0.0** — CLAUDE.md, README.md, ARCHITECTURE.md, GUIDE.md, and CLI_GUIDE.md updated to reflect the MaterializedView architecture overhaul: GraphTraversal engine (11 algorithms, `nodeWeightFn`), `graph.traverse` facade, MaterializedViewService, LogicalIndexBuildService/Reader, IncrementalIndexUpdater, NeighborProviderPort abstraction, checkpoint schema 4, and new CLI commands (`verify-index`, `reindex`).
- **`LogicalIndexReader` per-owner edge lookup** — `resolveAllLabels()` previously scanned the entire edge store per node — O(total edges). Added `_edgeByOwnerFwd`/`_edgeByOwnerRev` secondary indexes built during shard decode, reducing unfiltered `getEdges()` to O(degree).
- **`LogicalBitmapIndexBuilder.serialize()` O(N×S) elimination** — meta shard serialization scanned the full `_nodeToGlobal` map for every shard. Added per-shard node list (`_shardNodes`) populated during `registerNode()`/`loadExistingMeta()`, reducing cost to O(N).
- **`ObserverView` batched provider calls** — `buildAdjacencyViaProvider()` now batches `getNeighbors()` calls in chunks of 64 via `Promise.all` instead of sequential awaits.
- **Seek cache buffer contract typing** — `SeekCachePort` and `index.d.ts` now type seek-cache payloads as `Buffer | Uint8Array`, matching runtime adapter behavior from `@git-stunts/git-cas`.
- **Docs/runtime consistency cleanup** — corrected `ARCHITECTURE.md` GraphTraversal method descriptions (BFS/DFS array-returning; BFS-based `shortestPath`) and removed branch-specific ROADMAP header metadata.
- **Backlog reconciliation** — absorbed all 39 BACKLOG.md items into ROADMAP.md with B-numbers B66–B104. Added Milestone 12 (SCALPEL) for algorithmic performance audit fixes. Expanded Standalone Lane from 20 to 52 items across 11 priority tiers. Added cross-reference table and inventory. BACKLOG.md cleared to skeleton.
- **Seek cache contract alignment** — synchronized `ARCHITECTURE.md` and `index.d.ts` `SeekCachePort` signatures with runtime behavior: key-based methods and optional `indexTreeOid` metadata on cache entries.
- **MaterializedView/docs runtime naming alignment** — updated architecture lifecycle docs to reference `build() -> persistIndexTree() -> loadFromOids()` plus incremental `applyDiff()` and `verifyIndex()`, and switched Deno compose `--allow-scripts` to package-name form (`npm:roaring,npm:cbor-extract`) with an explicit sync note to reduce version-drift failures.

### Fixed

- **Bare `Buffer` in MaterializedView domain files** — `LogicalBitmapIndexBuilder`, `LogicalIndexReader`, `PropertyIndexBuilder`, and `IncrementalIndexUpdater` used the Node.js `Buffer` global without importing it. Deno doesn't provide `Buffer` on `globalThis`, causing `_buildView()` to silently fall back to null indexes — the entire O(1) bitmap index subsystem was non-functional in Deno. Replaced all `Buffer.from()` calls with `Uint8Array`-safe `.slice()` and `Uint8Array.from()`. Updated JSDoc types from `Record<string, Buffer>` to `Record<string, Uint8Array>` across builders, readers, and downstream consumers (`MaterializedViewService`, `LogicalIndexBuildService`).
- **`hydrateCheckpointIndex` stale-overwrite bug** — `materialize()` called `hydrateCheckpointIndex()` after `_setMaterializedState()`, overwriting the freshly built bitmap index with the checkpoint's stale one. Removed the function entirely; `_buildView` already builds the correct index.
- **Deterministic node/label ID assignment** — OR-Set iteration order is non-deterministic, causing node globalIds and label IDs to vary across builds of the same state. `LogicalIndexBuildService.build()` now sorts alive nodes and unique edge labels before registration.
- **Deterministic property index output** — `PropertyIndexBuilder.serialize()` now sorts entries by nodeId before CBOR encoding, ensuring identical output regardless of patch arrival order.
- **No-`Buffer` runtime regression coverage** — added a regression test that sets `globalThis.Buffer = undefined` and verifies full index build, index read, and incremental shard updates still succeed.
- **Checkpoint index staleness regression coverage** — added an integration test that creates a schema:4 checkpoint, applies post-checkpoint patches, reopens the graph, and verifies `materialize()` neighbors/index reflect latest state (not stale checkpoint shards).
- **Decoded-byte boundary hardening** — `LogicalIndexReader` now normalizes decoded bitmap/meta byte payloads via `Uint8Array.from(...)` before Roaring deserialization, so Buffer/Uint8Array/number[] decode variants all work reliably.
- **Deno runtime native-addon bootstrap** — `docker/Dockerfile.deno` now bootstraps with a minimal Deno entrypoint that imports only `npm:roaring` and `npm:cbor-extract`, then runs `deno install --node-modules-dir=auto --allow-scripts=...` so lifecycle scripts execute without pulling unrelated npm dev dependencies (which previously caused CI 403 flake failures).
- **Deno native fallback compile reliability** — retained `node-gyp` in `docker/Dockerfile.deno` because Deno/npm lifecycle fallback builds for `roaring`/`cbor-extract` invoke `node-gyp` from `PATH` when prebuilt binaries are unavailable.
- **CLI verify-index error handling** — `verify-index` now safely stringifies non-`Error` throws from `materialize()` instead of assuming `err.message`.
- **Node test image install determinism** — switched `docker/Dockerfile.node20` and `docker/Dockerfile.node22` from `npm install` to `npm ci`, and pinned direct `zod` dependency to `3.24.1` to avoid transient/blocked registry resolution during Dockerized CI builds.
- **Checkpoint resilience when index build fails** — `createCheckpoint()` now logs a warning and still writes a valid checkpoint without embedded index shards if bitmap index construction fails (for example when Roaring native loading is unavailable), preserving correctness over acceleration.
- **Traversal and verification regressions** — fixed `topologicalSort()` false cycle detection when output is truncated by `maxNodes`; `commonAncestors()` now reports aggregate stats across all internal BFS runs instead of only the last run; `verifyIndex()` now flags alive-bit mismatches even for isolated nodes with empty edge signatures.
- **Fixture DSL Lamport fidelity** — `fixtureToState()` now honors explicit `props[].lamport` ticks, preventing fixture-order artifacts in property precedence tests.
- **Determinism/regression test hardening** — added tests ensuring `LogicalBitmapIndexBuilder` does not duplicate shard mappings when re-registering nodes after `loadExistingMeta`, `LogicalIndexReader` unfiltered edges equal filtered-label unions with deterministic `(neighborId, label)` ordering, and `PropertyIndexBuilder` serializes equivalent property sets identically across operation orders.
- **Temporal/query and fixture safety guards** — `TemporalQuery` now clones checkpoint state before replay (preventing cross-query mutation when providers reuse checkpoint objects), `PropertyIndexReader` now throws on malformed non-array shard payloads instead of silently returning empty data, and `makeFixture()` now validates `props` and tombstone references against declared nodes/edges.
- **`TemporalQuery` checkpoint boundary skipped when all patches covered** — `evaluateAlwaysCheckpointBoundary` and `evaluateEventuallyCheckpointBoundary` used `startIdx > 0` to detect checkpoint presence, which failed when the checkpoint covered all patches (`findIndex → -1`, `startIdx = 0`). Changed guard to `checkpointMaxLamport !== since`. Removed the now-unused `startIdx` parameter from both functions.
- **`GraphTraversal` shared mutable stats counters** — `_cacheHits`, `_cacheMisses`, and `_edgesTraversed` were instance fields reset per-run via `_resetStats()`, making concurrent traversals on the same instance share corrupted counters. Replaced with per-run `RunStats` objects threaded through `_getNeighbors()` and all 10 traversal entry points.
- **`computeShardKey` crash on null/undefined input** — `computeShardKey()` now returns `'00'` for null, undefined, or non-string inputs instead of throwing. FNV-1a hashing now operates on UTF-8 bytes (via `TextEncoder`) instead of UTF-16 code units for correct cross-runtime shard placement of non-ASCII node IDs.
- **`MinHeap` constructor crash on null** — `new MinHeap(null)` threw because destructuring defaults (`= {}`) only apply to `undefined`, not `null`. Constructor now uses explicit `options || {}` guard.
- **Cross-provider error comparison for non-Error throws** — `runCrossProvider()` in the fixture DSL now normalizes thrown values via `normalizeError()` before comparing `.name`/`.message`, so non-Error throws (strings, numbers) are correctly detected as mismatches instead of silently comparing `undefined === undefined`.
- **`commonAncestors` error message** — error message now reads `"Node not found: <id>"` (was `"Start node not found"`) with `{ node }` context, since `commonAncestors` accepts multiple nodes, not a single start.
- **`bidirectionalAStar` direction bypass** — no longer routes through `_prepare`/`assertDirection`, which silently accepted a meaningless `dir` parameter. Now validates `from` inline after `_prepareEngine`.
- **Traverse facade: phantom `maxDepth` JSDoc** — removed undocumented `maxDepth` param from `weightedShortestPath` and `aStarSearch` JSDoc and `index.d.ts` types (these methods don't support depth limiting).
- **Traverse facade: `signal` forwarding** — `isReachable`, `weightedShortestPath`, `aStarSearch`, and `bidirectionalAStar` now forward `options.signal` to the `GraphTraversal` engine.
- **`AdjacencyNeighborProvider`: isolated node visibility** — `LogicalTraversal` now passes `aliveNodes` from the materialized OR-Set when constructing the provider, so `hasNode()` correctly reports isolated nodes (no edges) as alive.
- **IncrementalIndexUpdater: overflow guard** — `_handleNodeAdd` now throws `ShardIdOverflowError` when a shard's `nextLocalId` reaches 2^24, matching the full-build path and preventing silent globalId collisions across shards.
- **IncrementalIndexUpdater: undefined label guard** — `_handleEdgeRemove` now returns early when the edge label is not in the label registry, preventing a `"undefined"` bucket from being targeted.
- **GraphTraversal: bidirectional A\* backward weight direction** — `_biAStarExpand` now passes `weightFn(neighborId, current, label)` when expanding backward, correctly reflecting edge direction for asymmetric weight functions.
- **JoinReducer: spurious diff entries for already-dead elements** — `snapshotBeforeOp` now captures alive-ness before `NodeRemove`/`EdgeRemove` ops, and `collectNodeRemovals`/`collectEdgeRemovals` only record transitions from alive → dead, eliminating spurious diff entries for redundant removes.
- **Schema 4 checkpoint support in materialize** — `materialize()` now recognizes schema:4 checkpoints (previously only schema:2/3). When a schema:4 checkpoint includes `indexShardOids`, the bitmap index is hydrated from stored OIDs, avoiding a full rebuild.
- **CLI verify-index/reindex: public API** — CLI commands now use public `verifyIndex()` and `invalidateIndex()` methods instead of accessing private underscore-prefixed properties. Both commands now include proper try/catch error handling.
- **`_buildView` index failure logging** — `_buildView` now logs a warning via `this._logger?.warn()` when the index build fails, instead of silently nulling all index state.
- **`createCheckpoint` index tree cache reuse** — `createCheckpoint()` now reuses `_cachedIndexTree` from a prior `materialize()` instead of unconditionally calling `_viewService.build()`, avoiding a redundant O(N) full rebuild.
- **CheckpointService: codepoint sort** — tree entry sorting now uses codepoint comparison instead of `localeCompare`, matching Git's byte-order requirement.
- **BitmapNeighborProvider: constructor guard** — throws when neither `indexReader` nor `logicalIndex` is provided, preventing silent empty-result misconfiguration.
- **fixtureDsl: complete op fields** — `NodeRemove` ops now include `node` field, `EdgeRemove` ops include `from`, `to`, `label` fields, matching the contract expected by `accumulateOpDiff`.

### Added (MaterializedView architecture & indexing)

- **`nodeWeightFn` option for node-weighted graph algorithms** — `weightedShortestPath`, `aStarSearch`, `bidirectionalAStar`, and `weightedLongestPath` now accept `nodeWeightFn(nodeId) => number` as an alternative to `weightFn`. Weight = cost to enter the destination node. Internally memoized (each node resolved at most once). Mutually exclusive with `weightFn` — providing both throws `E_WEIGHT_FN_CONFLICT`.
- **`graph.traverse` — 7 new facade methods** — `isReachable`, `weightedShortestPath`, `aStarSearch`, `bidirectionalAStar`, `topologicalSort`, `commonAncestors`, and `weightedLongestPath` are now accessible via the public `graph.traverse.*` API, matching the full `GraphTraversal` engine surface. Previously these required constructing `GraphTraversal` + `NeighborProvider` directly.

### Added

- **MaterializedView unification** — Phase 3: single service orchestrating build, persist, and load of the bitmap index + property reader as a coherent materialized view.
  - **`MaterializedViewService`** (`src/domain/services/MaterializedViewService.js`) — three entry points: `build(state)` from WarpStateV5, `persistIndexTree(tree, persistence)` to Git, `loadFromOids(shardOids, storage)` for lazy hydration. In-memory PropertyReader uses path-as-OID trick for zero-copy shard access during build.
  - **`LogicalIndexReader`** (`src/domain/services/LogicalIndexReader.js`) — extracted index hydration from test helpers into production code. Two load paths: `loadFromTree(tree)` (sync, in-memory) and `loadFromOids(shardOids, storage)` (async, lazy). Produces a `LogicalIndex` interface for `BitmapNeighborProvider`.
  - **CheckpointService schema 4** — checkpoints now embed the bitmap index as a Git subtree under `index/`. `createV5()` accepts optional `indexTree` param; `loadCheckpoint()` partitions `index/`-prefixed entries into `indexShardOids` for lazy hydration. Backward-compatible with schema 2/3.
  - **WarpGraph lifecycle wiring** — `_setMaterializedState` builds a `LogicalIndex` + `PropertyReader` and attaches a `BitmapNeighborProvider` to `_materializedGraph`. Index build cached by stateHash, wrapped in try-catch for resilience.
  - **Indexed query fast paths** — `getNodeProps()` and `neighbors()` check the LogicalIndex/PropertyReader/BitmapNeighborProvider for O(1) lookups before falling through to linear scan.
  - **Seek cache index persistence** — `CasSeekCacheAdapter` stores/returns optional `indexTreeOid` alongside the state buffer. `_materializeWithCeiling` persists the index tree to Git and records the OID in cache metadata; on cache hit, restores the index from the stored tree.
  - **ObserverView fast path** — reuses parent graph's `BitmapNeighborProvider` for O(1) adjacency lookups with post-filter glob matching on visible nodes.

- **Logical graph bitmap index** — Phase 2: CBOR-based bitmap index over the logical graph with labeled edges, stable numeric IDs, property indexes, and O(1) label-filtered neighbor lookups.
  - **`fnv1a`** (`src/domain/utils/fnv1a.js`) — FNV-1a 32-bit hash for shard key computation on non-SHA node IDs.
  - **`computeShardKey`** (`src/domain/utils/shardKey.js`) — 2-char hex shard key: SHA prefix for hex IDs, FNV-1a low byte for everything else.
  - **`encodeCanonicalCbor` / `decodeCanonicalCbor`** (`src/domain/utils/canonicalCbor.js`) — canonical CBOR encoding with deterministic key ordering via `defaultCodec`.
  - **`ShardIdOverflowError`** (`src/domain/errors/ShardIdOverflowError.js`) — thrown when a shard exceeds 2^24 local IDs. Code: `E_SHARD_ID_OVERFLOW`.
  - **`LogicalBitmapIndexBuilder`** (`src/domain/services/LogicalBitmapIndexBuilder.js`) — core builder producing CBOR shards: `meta_XX.cbor` (stable nodeId↔globalId, alive bitmap), `labels.cbor` (append-only label registry), `fwd_XX.cbor`/`rev_XX.cbor` (per-label + all Roaring bitmaps), `receipt.cbor`. Supports seeding from prior builds for ID stability across rebuilds.
  - **`PropertyIndexBuilder`** (`src/domain/services/PropertyIndexBuilder.js`) — builds `props_XX.cbor` shards from node properties. Proto-safe array-of-pairs serialization.
  - **`PropertyIndexReader`** (`src/domain/services/PropertyIndexReader.js`) — lazy property reader with LRU shard cache via `IndexStoragePort.readBlob`.
  - **`LogicalIndexBuildService`** (`src/domain/services/LogicalIndexBuildService.js`) — orchestrates full index build from `WarpStateV5`: extracts visible projection, delegates to builder + property builder, returns serialized tree + receipt.
- **Cross-provider equivalence tests** — 18 tests verifying BFS, DFS, shortestPath, Dijkstra, A\*, topologicalSort produce identical results across `AdjacencyNeighborProvider` and `BitmapNeighborProvider`.
  - **Benchmark** (`test/benchmark/logicalIndex.benchmark.js`) — index build time at 1K/10K/100K nodes, single-node `getNeighbors` latency, `getNodeProps` latency.

### Changed (Provider integration & fixtures)

- **`BitmapNeighborProvider`** — dual-mode: commit DAG (`indexReader` param, existing) + logical graph (`logicalIndex` param, new). Logical mode supports per-label bitmap filtering, alive bitmap checks, and `'both'` direction dedup.
- **Contract tests** — added `BitmapNeighborProvider` as third provider to both `contractSuite` (unlabeled) and `labelContractSuite` (labeled). All 44 contract assertions pass.
- **Fixture DSL** — added `makeLogicalBitmapProvider(fixture)`: builds `WarpStateV5` from fixture → `LogicalIndexBuildService` → in-memory `LogicalIndex` adapter → `BitmapNeighborProvider`.

- **`NeighborProviderPort`** (`src/ports/NeighborProviderPort.js`) — abstract interface for neighbor lookups on any graph. Methods: `getNeighbors(nodeId, direction, options)`, `hasNode(nodeId)`, `latencyClass` getter. Direction: `'out' | 'in' | 'both'`. Edges sorted by `(neighborId, label)` via strict codepoint comparison.
- **`AdjacencyNeighborProvider`** (`src/domain/services/AdjacencyNeighborProvider.js`) — in-memory provider wrapping `{ outgoing, incoming }` adjacency maps. Pre-sorts at construction. `latencyClass: 'sync'`. Deduplicates `'both'` direction by `(neighborId, label)`.
- **`GraphTraversal`** (`src/domain/services/GraphTraversal.js`) — unified traversal engine accepting any `NeighborProviderPort`. 11 algorithms: BFS, DFS, shortestPath, isReachable, weightedShortestPath (Dijkstra), aStarSearch, bidirectionalAStar, topologicalSort, connectedComponent, commonAncestors, weightedLongestPath. All methods accept `AbortSignal`, `maxNodes`, `maxDepth`, `hooks`, and return `stats`. Deterministic: BFS level-sorted lex, DFS reverse-push lex, PQ tie-break by lex nodeId, Kahn zero-indegree sorted lex. Equal-cost predecessor update rule enforced.
- **`BitmapNeighborProvider`** (`src/domain/services/BitmapNeighborProvider.js`) — commit DAG provider wrapping `BitmapIndexReader`. Commit DAG edges use `label = ''` (empty string sentinel). `latencyClass: 'async-local'`.
- **`MinHeap` tie-breaking** — optional `tieBreaker` comparator in constructor. Used by Dijkstra/A\* for deterministic lex nodeId ordering on equal priority. Backward compatible.

### Changed (Deprecations)

- **`LogicalTraversal`** — deprecated; now delegates to `GraphTraversal + AdjacencyNeighborProvider` internally. Public API unchanged. New code should use `GraphTraversal` directly.

## [11.5.3] — 2026-02-22 — Mermaid Diagram Migration

### Changed

- **Mermaid diagrams** — replaced 8 Graphviz SVG diagrams with inline Mermaid code blocks in README.md and GUIDE.md; deleted 3 unreferenced diagram pairs from `docs/images/`. Mermaid renders natively on GitHub with zero build step, eliminating transparency/font/scaling issues with the old SVGs. Deleted `docs/diagrams/` (8 `.dot` + 8 `.svg` + `style.dot`), `docs/images/{git-perspective,emptygraph-perspective,bitmap-index}.{dot,svg}`, and `scripts/build-diagrams.sh`.
- **Mermaid diagram detail** — restored information lost during migration: patch anatomy trailers (`eg-state-hash`, `eg-frontier-oid`) and operation parameter signatures, materialization O(P) complexity annotation, data-storage visibility annotations, and ref-layout elision nodes.

## [11.5.1] — 2026-02-22 — M9 PARTITION: Architectural Decomposition

Breaks apart structural DRY violations and extracts encapsulated services
from the WarpGraph god class, without changing any public API surface.

### Added

- **Publication-quality SVG diagrams** — 8 Graphviz diagrams in `docs/diagrams/` covering data storage, two-plane state model, ref layout, patch anatomy, multi-writer convergence, materialization pipeline, checkpoint tree, and hexagonal architecture. Grayscale, transparent-background, serif-font styling matching the AION paper aesthetic.
- **`scripts/build-diagrams.sh`** — compiles all `.dot` files to SVG with transparent-background post-processing.
- **`SyncController`** (`src/domain/services/SyncController.js`) — new class encapsulating all 9 sync methods (`getFrontier`, `hasFrontierChanged`, `status`, `createSyncRequest`, `processSyncRequest`, `applySyncResponse`, `syncNeeded`, `syncWith`, `serve`) and 2 private helpers. Independently unit-testable with a mock host object. 16 new tests.
- **`applyFast()` / `applyWithReceipt()`** — named exported functions in `JoinReducer.js` replacing the duplicated fast/receipt code paths. `join()` is now a 3-line dispatcher. `reduceV5()` calls named functions directly. 4 new tests.
- **`isValidShardOid()`** (`src/domain/utils/validateShardOid.js`) — domain-local hex OID validator (4–64 chars). `BitmapIndexReader.setup()` validates each shard OID: strict mode throws `ShardCorruptionError`, non-strict skips with warning. 13 new tests.
- **Frontier fix verification test** (`SyncController.test.js`) — confirms `applySyncResponse` passes `_lastFrontier` (SHA map), not `observedFrontier` (VersionVector), as 3rd arg.
- **Null-context guard tests** (`JoinReducer.test.js`) — 2 tests verifying `applyFast` handles `undefined` and `null` context gracefully via the `|| {}` fallback.
- **Auto-materialize path tests** (`SyncController.test.js`) — 2 tests for `syncWith`: calls `materialize()` when `_cachedState` is null; returns `state` when `materialize: true`.
- **HTTP sync path tests** (`SyncController.test.js`) — 9 tests covering success, 5xx/4xx status codes, invalid JSON, AbortError, TimeoutError, network error, `shouldRetry` predicate, and auth header forwarding.
- **`serve()` deeper tests** (`SyncController.test.js`) — 3 tests verifying `HttpSyncServer` constructor args, auth config enhancement (crypto + logger injection), and graph host passthrough.

### Changed

- **`sync.methods.js`** — deleted entirely; sync methods now wired via `defineProperty` delegation to `_syncController`.
- **`WarpGraph.js`** — added `_syncController` field instantiation in constructor (+4 LOC, now 422 LOC total — well under the 500 LOC M9 gate).
- **`JoinReducer.join()`** — refactored from inline dual-path to dispatcher over `applyFast` / `applyWithReceipt`. Shared frontier update logic extracted into `updateFrontierFromPatch()` helper.

### Fixed

- **`applySyncResponse` frontier source** — now uses `_lastFrontier` (SHA map) instead of `observedFrontier` (VersionVector) as the 3rd arg to `applySyncResponseImpl`, eliminating a double-cast bug (B56).
- **`syncWith` infinite delegation guard** — `syncWith` now calls `this.createSyncRequest()` / `this.applySyncResponse()` directly instead of `this._host.*`, preventing infinite delegation when the host delegates back to the controller.
- **`BitmapIndexReader` strict default** — changed from `false` to `true`; shard OID validation errors now throw `ShardCorruptionError` by default instead of silently skipping. All existing callers already pass `strict: true` explicitly.
- **`mockServerGraph` asymmetry** — `syncAuth` test helper now mocks on `_syncController.processSyncRequest` (matching `mockClientGraph` pattern) instead of shadowing the prototype with an own-property mock.
- **Stale comment** — `BitmapIndexReader.test.js` comment corrected from "default" to "explicit override" for `strict: false` reader.
- **OID length standardization** — all 25 short 8-char OIDs in `BitmapIndexReader.test.js` extended to 40-char zero-padded hex, matching real Git SHA-1 length and eliminating non-hex characters (`eeffgghh` → `eeff00dd…`).

## [11.5.0] — 2026-02-20 — Content Attachment (Paper I `Atom(p)`)

Implements content attachment — the ability to attach content-addressed blobs
to WARP graph nodes and edges as first-class payloads. A blob OID stored as
a `_content` string property gets CRDT merge (LWW), time-travel, and observer
scoping for free — zero changes to JoinReducer, serialization, or the CRDT layer.

### Added

- **`CONTENT_PROPERTY_KEY`** constant (`'_content'`) exported from `KeyCodec` and `index.js`.
- **`PatchBuilderV2.attachContent(nodeId, content)`** — writes blob to Git object store, sets `_content` property, tracks OID for GC anchoring.
- **`PatchBuilderV2.attachEdgeContent(from, to, label, content)`** — same for edges.
- **`PatchSession.attachContent()`** / **`attachEdgeContent()`** — async pass-through delegates.
- **`WarpGraph.getContent(nodeId)`** — returns `Buffer | null` from the content blob.
- **`WarpGraph.getContentOid(nodeId)`** — returns hex OID or null.
- **`WarpGraph.getEdgeContent(from, to, label)`** / **`getEdgeContentOid(from, to, label)`** — edge variants.
- **Blob anchoring** — content blob OIDs embedded in patch commit tree as `_content_<oid>` entries (self-documenting, unique by construction). Survives `git gc --prune=now`.
- **Type declarations** — all new methods in `index.d.ts`, `type-surface.m8.json`, `consumer.ts`.
- **Integration tests** — 11 tests covering single-writer, LWW, time-travel, deletion, Writer API, GC durability, binary round-trip.
- **Unit tests** — 23 tests for PatchBuilderV2 content ops and WarpGraph query methods.
- **ADR-001 Folds** — design document for future recursive attachments (structural zoom portals). Deferred; documents the path from `Atom(p)` to full `α(v) → WARP` recursion.

### Fixed

- **Checkpoint content anchoring** — `CheckpointService.createV5()` now scans `state.prop` for `_content` values and embeds the referenced blob OIDs in the checkpoint tree as `_content_<oid>` entries. This ensures content survives `git gc` even if patch commits are ever pruned.
- **`GitGraphAdapter.readBlob()`** — Now always returns a real Node `Buffer` (wraps `Uint8Array` from plumbing with `Buffer.from()`). Consumers can call `.toString('utf8')` directly.
- **`observedFrontier` staleness (#43)** — `JoinReducer.join()` now folds the patch's own dot (`{writer, lamport}`) into `observedFrontier`. Previously the frontier only reflected patch context VVs (pre-creation state), lagging by one tick per writer. The graph's `_versionVector` — cloned from `observedFrontier` after materialization — now reflects actual Lamport ticks.

## [11.4.0] — 2026-02-20 — M8 IRONCLAD Phase 3: Declaration Surface Automation

Completes M8 IRONCLAD with automated declaration surface validation and expanded
consumer type tests. All three M8 phases are now DONE.

### Added

- **Declaration surface validator** (`scripts/check-dts-surface.js`) — Cross-checks `contracts/type-surface.m8.json` manifest against `index.js` runtime exports and `index.d.ts` declarations. Catches drift when exports are added or removed without updating the other surfaces. Exits non-zero on any missing declaration.
- **CI Gate 5** — Declaration surface validator wired into the `type-firewall` job in `.github/workflows/ci.yml`. Runs after Gate 4 (ESLint).
- **`typecheck:surface` npm script** — Runs `node scripts/check-dts-surface.js`.

### Changed

- **Consumer type test expansion** (`test/type-check/consumer.ts`) — Coverage expanded from ~60% to full API surface per manifest. All WarpGraph instance methods, standalone functions, class constructors, getters/setters, and 6 negative `@ts-expect-error` cases now covered. See `contracts/type-surface.m8.json` for the complete surface.
- **Release workflow** (`release.yml`) — Trigger changed from `workflow_run` to direct tag push for simpler, more reliable releases.
- **ROADMAP.md** — M8 Phase 1, Phase 2, and Phase 3 statuses updated to `DONE`.

## [11.3.3] — 2026-02-20 — Fix: Lamport Clock Global Max

Fixes a Lamport clock monotonicity bug where `_maxObservedLamport` was not
updated from the frontier during materialization, only from individual patches.
Extracts scan helpers and satisfies TypeScript strict narrowing.

### Fixed

- **Lamport frontier scan** — `scanFrontierForMaxLamport` extracted as a module-private helper in `materialize.methods.js`. Previously the frontier's Lamport values were not scanned when computing the global max, which could cause clock drift in multi-writer scenarios.
- **Lamport patch scan** — `scanPatchesForMaxLamport` extracted alongside the frontier scan, replacing inline loops that pushed `materialize()` past lint complexity (38 vs max 35) and nesting depth (7 vs max 6).
- **TS narrowing for `patch.lamport`** — `patch.lamport` (`number | undefined`) is now extracted to a local `const tick = patch.lamport ?? 0` so TypeScript can narrow the type at the assignment site.
- **PatchBuilderV2 `commit()` non-patch ref crash** — `commit()` unconditionally called `decodePatchMessage()` on the current writer ref, which throws if the ref points to a non-patch commit (e.g. checkpoint). Now calls `detectMessageKind()` first and only decodes when the kind is `'patch'`, matching the existing guard in `_nextLamport()`.

### Changed

- **WarpGraph** — Added `_maxObservedLamport` private field (initialized to `0`); `_nextLamport()` now returns `Math.max(ownTick, _maxObservedLamport) + 1` for globally-monotonic ticks; `_onPatchCommitted()` updates `_maxObservedLamport` after each successful commit. Exposed `_maxObservedLamport` getter for test observability.
- **PatchBuilderV2** — `commit()` / `build()` now read `graph._maxObservedLamport` to seed the Lamport clock, ensuring monotonicity across materialize→write cycles.
- **No-coordination test suite** — Added Lamport monotonicity regression tests in `WarpGraph.noCoordination.test.js`.

### Removed

- **docs/RECONCILIATION.md** — Planning document removed from the repository.

## [11.3.2] — 2026-02-19 — M9 IRONCLAD: Zero Wildcards

Eliminates all 9 remaining wildcards (7 in bitmap index code, 2 in TrustRecordService)
and sets the fence to 0. Fixes two latent bugs in TrustRecordService that would have
failed at runtime against a real GitGraphAdapter.

### Fixed

- **TrustRecordService.writeTree** — Was passing an object `{ 'record.cbor': blobOid }` but TreePort expects mktree-format `string[]`. Fixed to `["100644 blob <oid>\trecord.cbor"]`.
- **TrustRecordService.createCommit** — Was calling non-existent `createCommit()` method. Fixed to `commitNodeWithTree({ treeOid, parents, message })` matching CommitPort.
- **Bitmap serialize portability** — `bitmap.serialize(true).toString('base64')` relied on Node Buffer return type. Wrapped in `Buffer.from()` for explicit Uint8Array→Buffer conversion.

### Changed

- **RoaringBitmapSubset typedef** — New structural typedef in `src/domain/utils/roaring.js` covering `size`, `add`, `has`, `orInPlace`, `serialize`, `toArray`. Replaces 7 `any`/`*` wildcards across `BitmapIndexBuilder`, `StreamingBitmapIndexBuilder`, and `BitmapIndexReader`.
- **BitmapIndexReader shard types** — Internal shard data typed as `Record<string, string | number>` with narrowing casts at call sites (meta shards → `Record<string, number>`, bitmap shards → `Record<string, string>`).
- **TrustRecordService constructor** — `{*}` params replaced with `CommitPort & BlobPort & TreePort & RefPort` and `CodecPort`.
- **any-fence.json** — Wildcard count ratcheted from 9 → 0.

### Review Fixes (post-review cleanup)

- **Stray transcript file** — Removed `2026-02-17-131249-…w.txt` accidentally committed with M9.
- **BitmapIndexReader return types** — `_handleShardError`, `_tryHandleShardError`, and `_getOrLoadShard` return types now include `RoaringBitmapSubset` for the bitmap-format branch.
- **`_tryHandleShardError` guard** — Added `instanceof Error` guard, removing bare `/** @type {Error} */` cast on `unknown` catch variable.
- **Test cast simplification** — Replaced `/** @type {*} */` with structural `{ has: (id: number) => boolean }` in `WarpStateIndexBuilder.test.js`.
- **pre-commit hook** — Added `|| true` to `grep -zE` so non-JS commits don't abort under `set -e`.
- **loadFence robustness** — `loadFence()` in `ts-policy-check.js` now distinguishes ENOENT (returns null) from JSON parse errors (throws). Prevents malformed fence from silently disabling the ratchet.
- **HttpSyncServer authSchema** — Added JSDoc type annotations to `z.custom()` for `crypto` and `logger` so `z.infer<>` preserves port types instead of inferring `unknown`.
- **TrustStateBuilder recordId** — Replaced `/** @type {string} */ (record.recordId) ?? '(unknown)'` with `typeof` guard so the nullish fallback is actually reachable.
- **SyncProtocol types** — `patch: Object` → `patch: DecodedPatch` in `SyncResponse` typedef and `loadPatchRange` return. Added missing `@param` for `{ codec }` on both `processSyncRequest` and `loadPatchRange`.
- **TrustRecordService.readRecords guard** — Added `blobOid` null check before calling `readBlob()`, mirroring the pattern in `_readTip`.
- **CommitDagTraversalService constructor** — Removed `= {}` default so TypeScript enforces the required `indexReader` at compile time.
- **PatchCommitEvent.sha** — Made `sha` property required (was optional but always provided at emission).
- **prepack gate** — Wired `typecheck:consumer` into `prepack` script.
- **JSR publish dry-run panic** — Added `imports` map for `roaring` in `jsr.json` so Deno's rewriter doesn't generate overlapping TextChange entries on duplicate `import('roaring')` references in JSDoc. Also synced `jsr.json` version to 11.3.2.
- **BATS query test flake** — Fixed order-sensitive assertion in test #93 "query returns nodes using builder" — sorted node IDs before comparison.

### Review Fixes (CodeRabbit round 3)

- **type-surface manifest** — Added missing `setSeekCache` method; `syncWith` return type now includes optional `state` property matching `index.d.ts`.
- **HttpSyncServer z.custom types** — Added `z.ZodType<>` annotations to `httpPort` and `graph` in `optionsSchema` so `z.infer` preserves port types. Improved error messages.
- **HttpSyncServer allowedWriters** — Empty array `[]` no longer triggers the "requires auth" validation error (truthy check → length check).
- **HttpSyncServer initAuth JSDoc** — Merged duplicate JSDoc blocks; removed stale `crypto?: *` and `logger?: *` wildcards.
- **WormholeService typeof guards** — Added `typeof` string guards for `fromSha`, `toSha`, `writerId` before JSDoc casts, matching the existing `patchCount` guard pattern.
- **TrustRecordService \_persistRecord** — `record.recordId` and `record.recordType` now use `typeof` guards instead of bare JSDoc casts, preventing `TypeError` on `undefined`.
- **StreamingBitmapIndexBuilder frontier type** — `finalize()` JSDoc changed from `Map<string, number>` to `Map<string, string>` (writerId → tip SHA), matching all callers. Removed double cast in `IndexRebuildService.rebuild()`.
- **BunHttpAdapter stop() typedef** — `BunServer.stop()` return type corrected from `void` to `Promise<void>` in both JSDoc typedef and `globals.d.ts`.
- **ROADMAP.md** — Added `text` language specifier to fenced code block (MD040). Fixed grep acceptance criterion (`-rE` flag + wildcard pattern).

## [11.3.1] — 2026-02-18 — M8 IRONCLAD: Embedded Wildcard Elimination

Completes M8 IRONCLAD by eliminating all remaining embedded wildcards, fixing
behavioral regressions from the initial sweep, and upgrading the policy checker
to prevent regressions.

### Fixed

- **vvSerialize restoration** — Restored `vvSerialize()` call in `PatchBuilderV2.commit()` / `build()` that was accidentally replaced with a type-only cast, preventing Map→Object serialization of version vectors in patch context fields.
- **Constructor JSDoc accuracy** — Reverted 6 constructors (`CommitDagTraversalService`, `DagPathFinding`, `DagTopology`, `DagTraversal`, `IndexRebuildService`, `SyncAuthService`) from falsely optional `[options]` back to required params with typed default casts.
- **serve() JSDoc** — `port` and `httpPort` parameters restored to required (matching runtime validation).

### Changed

- **M8 IRONCLAD Wave 3: cast elimination** — Removed ~107 wildcard casts (`@type {*}` / `@type {any}`) across ~40 files in `src/domain/warp/`, `src/domain/services/`, and `src/infrastructure/adapters/`. All casts replaced with role-specific persistence types, error narrowing helpers (`isError`, `hasErrorCode`, `hasMessage`), and properly typed aliases.
- **Embedded wildcard elimination** — Replaced 48 embedded `*` wildcards (`Array<*>`, `Map<string, *>`, `LWWRegister<*>`, `Promise<{payload: *}>`, etc.) with `unknown` or proper specific types across 31 files.
- **PersistenceReader/Writer/CheckpointPersistence → CorePersistence** — Collapsed three identical type aliases into one honest `CorePersistence` type with documentation noting read/write separation is aspirational.
- **Proper return types** — Added `AuditReceipt` typedef in `AuditVerifierService`, `CasStore` typedef in `CasSeekCacheAdapter`, `WarpGraphInstance` param type in `patch.js`, specific patch shape types.
- **HttpSyncServer** — Constructor now uses Zod schema validation; all four `z.any()` uses replaced with `z.custom()` validators.
- **HookInstaller** — Constructor deps parameter changed from optional to required.
- **SyncAuthService** — `_validateKeys` now typed as assertion function for proper post-validation narrowing.
- **WarpPersistence types** — Added `IndexStorage` typedef (`BlobPort & TreePort & RefPort`).
- **Policy checker upgrade** — `ts-policy-check.js` now enforces 4 rules: (1) ban `@ts-ignore`, (2) ban `@type {*}`/`@type {any}`, (3) ban embedded wildcards in JSDoc generics, (4) ban `z.any()`.

## [11.3.0] — 2026-02-17 — DX-HAMMER: Read-Path CLI Improvements

New CLI commands and improved output for graph inspection and debugging.

### Added

- **`git warp patch` command**: Decode and inspect raw patches.
  - `patch show <sha>` — display a single patch with decoded operations (`+`/`-`/`~` sigils).
  - `patch list` — list all patches sorted by Lamport clock, with `--writer` filter and `--limit`.
- **`git warp tree` command**: ASCII tree traversal with box-drawing characters.
  - Auto-detects root nodes, or accepts an explicit root positional arg.
  - `--edge <label>` — follow only edges with a given label.
  - `--prop <key>` — annotate nodes with property values (repeatable).
  - `--max-depth <n>` — limit traversal depth.
  - Cycle detection, orphan reporting.
- **Edges in query output**: `query` now fetches and displays outgoing/incoming edges per node in both text and JSON formats.

### Fixed

- **History error UX**: `history --writer <unknown>` now lists known writers in the error message.
- **Path exit code**: "no path found" returns exit code 1 (grep convention) instead of 2.

## [11.2.1] — 2026-02-17 — Decompose WarpGraph Monolith

Decomposes `WarpGraph.js` from 3260 lines to 416 lines (-87%) by extracting methods into 9 focused modules in `src/domain/warp/`, with no changes to the public API surface.

### Changed

- **`WarpGraph.js`**: Reduced to constructor, `static open()`, property getters, and `_logTiming()`. All other methods extracted into dedicated modules wired onto the prototype at import time via `wireWarpMethods()`.
- **Method modules** (`src/domain/warp/`): `query.methods.js`, `patch.methods.js`, `sync.methods.js`, `checkpoint.methods.js`, `fork.methods.js`, `materialize.methods.js`, `materializeAdvanced.methods.js`, `subscribe.methods.js`, `provenance.methods.js`.
- **`_wiredMethods.d.ts`**: TypeScript module augmentation so `tsc --noEmit` sees the wired methods.

### Fixed

- **Stack safety**: Replaced `allPatches.push(...patches)` with loop in `_loadPatchesSince` to prevent stack overflow on large histories.
- **GC guard**: `_maybeRunGC` no longer triggers spurious GC on first run when `_lastGCTime` is 0.
- **Sync state freshness**: `applySyncResponse` now clears `_stateDirty` so `status()` reports "fresh" after sync.
- **Test correctness**: `createHighTombstoneState()` test helper now uses proper Dot objects instead of raw strings, fixing silent `computeAppliedVV` failures.
- **Deno imports**: Replaced `https://deno.land` imports with `jsr:@std/assert` for Docker `--node-modules-dir` compatibility.

## [11.2.0] — 2026-02-16 — Trust V1 Phases 2–5: Record Store, Evaluation, CLI, Hardening

Implements Milestone 7 (Trust V1). Writer trust is now derived from signed Ed25519 records with monotonic key/binding revocation, evaluated deterministically, and surfaced through a new `git warp trust` CLI command. Release gates (RG-T1 through RG-T8) require verification before v2.0 tag.

### Added

- **`TrustStateBuilder`** (`src/domain/trust/TrustStateBuilder.js`): Pure function `buildState(records)` that walks an ordered trust record chain and accumulates active/revoked keys and writer bindings. Enforces monotonic revocation — revoked keys cannot be re-added.
- **`TrustEvaluator`** (`src/domain/trust/TrustEvaluator.js`): Pure function `evaluateWriters(writerIds, trustState, policy)` producing a frozen `TrustAssessment` with per-writer explanations, reason codes, and evidence summary. Deterministic: sorted writers, sorted explanations.
- **`TrustRecordService`** (`src/domain/trust/TrustRecordService.js`): Manages the append-only trust record chain under `refs/warp/<graph>/trust/records`. Methods: `appendRecord()` (schema + recordId + prev-link + signature-envelope validation), `readRecords()` (chain walk, oldest-first), `verifyChain()` (structural integrity). Note: `appendRecord` validates signature envelope structure (presence of `alg` + `sig` fields) but does not perform cryptographic Ed25519 verification — full crypto verification happens during `buildState()` evaluation.
- **`buildTrustRecordRef()`** in `RefLayout.js`: Returns `refs/warp/<graph>/trust/records`.
- **`AuditVerifierService.evaluateTrust()`**: Reads trust records, builds state, discovers writers, and returns a `TrustAssessment`. Integrates with existing audit verification.
- **`git warp trust`** CLI command: Evaluates writer trust from signed evidence. Options: `--mode <warn|enforce>`, `--trust-pin <sha>`. Pin resolution precedence: CLI flag > env (`WARP_TRUST_PIN`) > live ref.
- **`git warp verify-audit`** trust options: `--trust-mode <warn|enforce>`, `--trust-pin <sha>`. Trust assessment attached to verification output; enforce mode failures produce exit code 3.
- **Trust text presenter** (`renderTrust`): Color-coded verdict, per-writer trust status with icons, evidence summary.
- **Golden canonical fixtures** (`test/unit/domain/trust/fixtures/goldenRecords.js`): 5 frozen records (all 4 types) with real Ed25519 signatures and pinned SHA-256 digests.
- **143 new trust tests** across 14 test files:
  - Sign+verify round-trip (B23): 12 tests through canonical → sign → verify pipeline
  - Chain integration (B15): 5 tests for append → read-back → verify cycle
  - Adversarial suite: 8 tests covering tampered records, stale keys, revoked key bindings, out-of-order replay, forged issuerKeyId
  - Hash freeze: 8 pinned digest tests (schema lock for v2.0)
  - Cross-mode determinism: 5 tests confirming warn/enforce produce identical verdicts
  - TrustAssessment schema conformance: 9 snapshot tests
  - Domain purity: 37 grep-based checks (no `process.env` or infrastructure imports in trust domain)
  - CLI pin precedence + exit code matrix: 10 tests
- **Migration doc** (`docs/trust/TRUST_MIGRATION.md`): Migration path from env-var allowlist to signed evidence.
- **Operator runbook** (`docs/trust/TRUST_OPERATOR_RUNBOOK.md`): Bootstrap, verify, rotate, revoke, and incident response procedures.

### Changed

- **`AuditVerifierService`**: Imports `TrustRecordService`, `buildState`, `evaluateWriters` for the new `evaluateTrust()` method.
- **`verify-audit` CLI**: Updated schema and handler to accept `--trust-mode` and `--trust-pin`.
- **`ROADMAP.md`**: M7 Phases 0–5 all marked `DONE`.
- **`eslint.config.js`**: Trust domain files and `trust.js` CLI command added to relaxed complexity block.
- **`HELP_TEXT`** and **`KNOWN_COMMANDS`**: Updated with `trust` command and trust-related options.
- **`--show` flag removed from `trust` command**: The command always displays full trust state; `--show` was parsed but never acted on. If a quiet-check mode is needed, add `--quiet` in a future release.

## [11.1.0] — 2026-02-15 — Trust V1 Phase 1: Crypto Plumbing

Adds the cryptographic primitives for Trust V1 (Milestone 7): Ed25519 signature verification, key fingerprint computation, and deterministic record ID hashing.

### Added

- **`TrustCrypto`** (`src/domain/trust/TrustCrypto.js`): Ed25519 `verifySignature()`, `computeKeyFingerprint()`, and `SUPPORTED_ALGORITHMS` using `node:crypto` directly.
- **`TrustCanonical`** (`src/domain/trust/TrustCanonical.js`): SHA-256 hashing layer — `computeRecordId()`, `computeSignaturePayload()`, `verifyRecordId()` — built on the canonical serialization helpers from Phase 0.
- **`TrustError`** (`src/domain/errors/TrustError.js`): Domain error class with codes `E_TRUST_UNSUPPORTED_ALGORITHM` and `E_TRUST_INVALID_KEY`.
- **Tests**: 28 new tests across `TrustCrypto.test.js`, `TrustCanonical.test.js`, and `TrustError.test.js` covering signature verify, tamper detection, fingerprint integrity, unsupported algorithm rejection, and deterministic recordId computation.

### Changed

- **`AuditVerifierService`**: Extract `_listWriterIds()` private helper from `verifyAll()` for reuse; `verifyAll()` now only passes `{ since }` to `verifyChain()` (no options leak).
- **Domain purity**: Move `detectTrustWarning()` from `src/domain/` to CLI boundary (`bin/cli/commands/verify-audit.js`). `verifyAll()` receives `trustWarning` via options; both `--writer` and full paths now include the warning.
- **Tests**: Add domain purity boundary test (`process.env` grep guard) and trustWarning pass-through test.

## [11.0.0] — 2026-02-14 — Hardening Sprint

Completes M1.T2 (security hygiene), M2.T3 (signposts + defaults), and backlog items B1, B8–B10. Breaking change: `autoMaterialize` now defaults to `true`.

### Breaking

- **`autoMaterialize` defaults to `true`**: Query methods now transparently call `materialize()` when no cached state exists. To preserve old behavior, pass `autoMaterialize: false` explicitly. The historical migration guide was retired during the documentation cleanup and remains available in Git history.

### Added

- **Writer whitelist (B1)**: `HttpSyncServer` and `SyncAuthService` accept an `allowedWriters` array. Sync requests with unlisted writer IDs are rejected with HTTP 403 (`FORBIDDEN_WRITER`). Metrics tracked via `forbiddenWriterRejects`.
- **`Writer.commitPatch()` reentrancy guard (B10)**: Throws `COMMIT_IN_PROGRESS` on nested calls, matching `graph.patch()` semantics.
- **Dangling-ref resilience (B8)**: `refExists()` and `readRef()` in `GitGraphAdapter` now catch `git show-ref` exit 128 (dangling object) alongside exit 1 (missing ref), returning `null`/`false` instead of throwing.
- **`graph.patch()` CAS integration tests (B9)**: End-to-end tests with real Git persistence verifying reentrancy guard, ref advancement, and sequential patch behavior.
- **CI security audit**: `npm audit --omit=dev --audit-level=high` added to the lint job (non-blocking).
- **SECURITY.md**: Dependency risk assessment, accepted risks table, threat model boundaries, and writer authorization documentation.

### Changed

- **Error messages**: `E_NO_STATE` and `E_STALE_STATE` messages now include actionable recovery hints and a docs URL; extracted to shared constants to prevent drift.
- **`QueryError` docs**: Updated JSDoc table for `E_NO_STATE` / `E_STALE_STATE` codes.
- **Config validation**: `HttpSyncServer` now throws at construction time if `allowedWriters` is provided without `auth.keys`.
- **Forbidden-writer logging**: `SyncAuthService.verifyWriters()` logs rejected writer IDs at warn level.

## [10.14.0] — 2026-02-14 — Patch Wrapper

Adds `graph.patch(fn)` — a single-await convenience wrapper around `createPatch()` + `commit()`. No semantic or runtime behavior changes; purely ergonomic sugar.

### Added

- **`graph.patch(fn)`**: Creates a patch, runs the callback, and commits in one await. Callback may be sync or async. Errors propagate untouched — no wrapping or relabeling.
- **`PatchSession.setEdgeProperty()`**: Delegate for setting properties on edges via `PatchSession` (previously only available on `PatchBuilderV2`).
- **TypeScript**: `patch()` on `WarpGraph`, `setEdgeProperty()` on `PatchSession`, `createPatch()` return type narrowed from `Promise<unknown>` to `Promise<PatchSession>`.

### Fixed

- **`graph.patch()` reentrancy guard**: Nested `graph.patch()` calls inside a callback now throw a clear error instead of silently breaking CAS semantics. Use `createPatch()` directly for advanced multi-patch workflows.
- **`examples/setup.js`**: Added missing `await` on `getNodes()`, `getEdges()`, and `getNodeProps()` calls (pre-existing bug).

## [10.13.0] — 2026-02-13 — Doctor Command

Adds `git warp doctor`, a structural diagnostics command that probes for anomalies (broken refs, missing objects, clock drift, audit gaps) and prescribes fixes. Read-only, no materialization required.

### Added

- **`git warp doctor`**: 7 diagnostic checks — repo-accessible, refs-consistent, coverage-complete, checkpoint-fresh, audit-consistent, clock-skew, hooks-installed
- **`--strict` flag**: Treats warnings as failures (exit 4 instead of 3)
- **Budget enforcement**: Global 10s deadline; skipped checks appear as findings, not silent omissions
- **Error boundary**: Each check is wrapped in try/catch so a single failing check produces a `CHECK_INTERNAL_ERROR` finding instead of crashing the entire command
- **Machine-readable output**: `--json` emits versioned `DoctorPayload` (v1) with policy echo, sorted findings, and priority actions
- **Human-readable output**: Colored status icons, per-finding fix suggestions, priority action summary
- **Code registry**: `bin/cli/commands/doctor/codes.js` — single source of truth for all finding codes
- **Schema + unit tests**: `doctorSchema` tests in schemas.test.js, golden-JSON tests in doctor.test.js
- **BATS E2E tests**: 5 scenarios in cli-doctor.bats (healthy JSON, human output, broken ref, missing checkpoint, strict mode)

### Fixed

- **coverage-complete**: Writer heads with null SHA are now reported as missing (not silently skipped)
- **checkHooksInstalled**: Made `async` for consistency with other check functions; removed redundant `await Promise.resolve()` wrapping
- **sort-order test**: Hardened to exercise all three status tiers (fail/warn/ok) with targeted mocks and assert the full three-key sort invariant (status > impact > id)
- **refs-consistent**: OK message now counts only verified refs (excludes null-sha writer heads); null-sha heads reported as `REFS_DANGLING_OBJECT`
- **collectWriterHeads**: Gracefully handles `readRef` failures (e.g. `git show-ref` exit 128 for dangling refs) instead of crashing the entire doctor command
- **seed-doctor-graph.js**: Calls `createCheckpoint()` + `syncCoverage()` (materialize alone does not create these refs); removed stale "installs hooks" claim
- **`_run_json` BATS helper**: Fixed status capture bug (`|| true` made `$?` always 0)

## [10.12.0] — 2026-02-13 — Multi-Runtime CLI + parseArgs Migration

Makes the CLI (`bin/`) portable across Node 22+, Bun, and Deno by removing Node-only dependencies, and replaces hand-rolled arg parsing with `node:util.parseArgs` + Zod schemas.

### Fixed

- **verify-audit**: Reject empty-string `--since`/`--writer` values at schema level; use strict `!== undefined` check for `writerFilter`
- **install-hooks**: `readHookContent` now only swallows ENOENT; permission errors propagate
- **view**: Module-not-found catch narrowed to `git-warp-tui` specifier/package name only (ignores transitive dep failures)
- **schemas**: `--max-depth` rejects negative values; `--diff` alone (without --tick/--latest/--load) now rejected; `--save`/`--load`/`--drop` reject empty-string cursor names; `--diff-limit` validates positive integer with user-friendly message; `--diff-limit` without `--diff` now rejected
- **npm packaging**: Added `bin/cli` to the `files` array — the commands-split refactor broke the published package for CLI use.
- **BATS audit seed**: Added `materialize()` call before first patch so `_cachedState` is initialized and audit receipts are created (all 5 verify-audit BATS tests were failing in CI).

### Changed

- **COMMANDS registry**: Extracted `COMMANDS` Map from `warp-graph.js` into `bin/cli/commands/registry.js` (side-effect-free); `KNOWN_COMMANDS` exported from `infrastructure.js`. Sync test asserts they match via direct import.
- **Cross-runtime adapters**: `NodeCryptoAdapter` → `WebCryptoAdapter` (uses `globalThis.crypto.subtle`), `ClockAdapter.node()` → `ClockAdapter.global()` (uses `globalThis.performance`), removed `import crypto from 'node:crypto'` in seek.js (converted `computeFrontierHash` to async Web Crypto).
- **Base arg parser** (`bin/cli/infrastructure.js`): Replaced 170 LOC hand-rolled parser with `node:util.parseArgs`. Two-pass approach: `extractBaseArgs` splits base flags from command args, `preprocessView` handles `--view`'s optional-value semantics. Returns `{options, command, commandArgs}` instead of `{options, positionals}`.
- **Per-command parsers**: All 10 commands now use `parseCommandArgs()` (wraps `nodeParseArgs` + Zod `safeParse`) instead of hand-rolled loops. Query uses a hybrid approach: `extractTraversalSteps` for `--outgoing`/`--incoming` optional values, then standard parsing for the rest.
- **Removed** `readOptionValue` and helper functions from infrastructure.js (no longer needed).

### Added

- **`bin/cli/schemas.js`**: Zod schemas for all commands — type coercion, enum validation, mutual-exclusion checks (seek's 10-flag parser).
- **`parseCommandArgs()`** in infrastructure.js: Shared helper wrapping `nodeParseArgs` + Zod validation for command-level parsing.
- **67 new CLI tests**: `parseArgs.test.js` (25 tests for base parsing), `schemas.test.js` (32 tests for Zod schema validation).
- **Public export**: `InMemoryGraphAdapter` now exported from the package entry point (`index.js` + `index.d.ts`) so downstream modules can use it for tests without reaching into internal paths.

## [10.11.0] — 2026-02-12 — COMMANDS SPLIT: CLI Decomposition

Decomposes the 2491-line `bin/warp-graph.js` monolith into per-command modules (M5.T1). Pure refactor — no behavior changes.

### Changed

- **`bin/warp-graph.js`**: Reduced from 2491 LOC to 112 LOC. Now contains only imports, the COMMANDS map, VIEW_SUPPORTED_COMMANDS, `main()`, and the error handler.
- **`bin/cli/infrastructure.js`**: EXIT_CODES, HELP_TEXT, CliError, parseArgs, and arg-parsing helpers.
- **`bin/cli/shared.js`**: 12 helpers used by 2+ commands (createPersistence, openGraph, applyCursorCeiling, etc.).
- **`bin/cli/types.js`**: JSDoc typedefs (Persistence, WarpGraphInstance, CliOptions, etc.).
- **`bin/cli/commands/`**: 10 per-command modules (info, query, path, history, check, materialize, seek, verify-audit, view, install-hooks).
- **ESLint config**: Added `bin/cli/commands/seek.js`, `bin/cli/commands/query.js`, and other `bin/cli/` modules to the relaxed-complexity block alongside `bin/warp-graph.js`.

## [10.10.0] — 2026-02-12 — VERIFY-AUDIT: Chain Verification

Implements cryptographic verification of audit receipt chains (M4.T1). Walks chains backward from tip to genesis, validating receipt schema, chain linking, Git parent consistency, tick monotonicity, trailer-CBOR consistency, OID format, and tree structure.

### Added

- **`AuditVerifierService`** (`src/domain/services/AuditVerifierService.js`): Domain service with `verifyChain()` and `verifyAll()` methods. Supports `--since` partial verification and ref-race detection.
- **`getCommitTree(sha)`** on `CommitPort` / `GraphPersistencePort`: Returns the tree OID for a given commit. Implemented in `GitGraphAdapter` (via `git rev-parse`) and `InMemoryGraphAdapter`.
- **`buildAuditPrefix()`** in `RefLayout`: Lists all audit writer refs under a graph.
- **`verify-audit` CLI command**: `git warp verify-audit [--writer <id>] [--since <commit>]`. Supports `--json` and `--ndjson` output. Exit code 3 on invalid chains.
- **Text presenter** for verify-audit: colored status, per-chain detail, trust warnings.
- **31 unit tests** in `AuditVerifierService.test.js` — valid chains, partial verification, broken chain detection, data mismatch, OID format validation, schema validation, warnings, multi-writer aggregation.
- **6 BATS CLI tests** in `cli-verify-audit.bats` — JSON/human output, writer filter, partial verify, tamper detection, no-audit-refs success.
- **Benchmark** in `AuditVerifierService.bench.js` — 1000-receipt chain verification (<5s target).

## [10.9.0] — 2026-02-12 — SHADOW-LEDGER: Audit Receipts

Implements tamper-evident, chained audit receipts per the spec in `docs/specs/AUDIT_RECEIPT.md`. When `audit: true` is passed to `WarpGraph.open()`, each data commit produces a corresponding audit commit recording per-operation outcomes. Audit commits form an independent chain per (graphName, writerId) pair, linked via `prevAuditCommit` and Git commit parents.

### Added

- **`audit: true` option** on `WarpGraph.open()` / constructor: Enables the audit receipt pipeline. Off by default — zero overhead when disabled.
- **`AuditReceiptService`** (`src/domain/services/AuditReceiptService.js`): Core service implementing canonicalization (domain-separated SHA-256 `opsDigest`), receipt record construction, Git object creation (blob → tree → commit → CAS ref update), retry-once on CAS conflict, degraded-mode resilience, and structured error codes.
- **`AuditMessageCodec`** (`src/domain/services/AuditMessageCodec.js`): Encode/decode audit commit messages with 6 trailers (`data-commit`, `graph`, `kind`, `ops-digest`, `schema`, `writer`) in lexicographic order.
- **`compareAndSwapRef()`** on `RefPort` / `GraphPersistencePort`: Atomic ref update with expected-old-value guard. Implemented in both `GitGraphAdapter` (via `git update-ref`) and `InMemoryGraphAdapter`.
- **`buildAuditRef()`** in `RefLayout`: Produces `refs/warp/<graphName>/audit/<writerId>` paths.
- **Spec amendment**: `timestamp` field changed from ISO-8601 string to POSIX millisecond integer (`uint`) in `docs/specs/AUDIT_RECEIPT.md`. All golden vector CBOR hex values regenerated.
- **34 unit tests** in `AuditReceiptService.test.js` — canonicalization, golden vectors, receipt construction, commit flow, CAS conflict/retry, error resilience, TickReceipt integration.
- **3 coverage tests** in `AuditReceiptService.coverage.test.js` — stats tracking for committed/skipped/failed counts.
- **5 codec tests** in `AuditMessageCodec.test.js` — round-trip, trailer order, missing/invalid trailers.
- **3 ref layout tests** in `RefLayout.audit.test.js` — `buildAuditRef` path construction.
- **4 CAS tests** in `RefPort.compareAndSwapRef.test.js` — genesis CAS, update CAS, mismatch rejection, pre-existing conflict.
- **7 integration tests** in `WarpGraph.audit.test.js` — audit off/on, ref advancement, chain linking, dirty-state skip, CBOR content verification, state correctness.
- **Benchmark stubs** in `AuditReceiptService.bench.js` for `computeOpsDigest` and `buildReceiptRecord`.

### Changed

- **`WarpGraph._onPatchCommitted()`**: When audit is enabled, invokes `joinPatch()` with receipt collection, then calls `AuditReceiptService.commit()` after state updates succeed. Logs `AUDIT_SKIPPED_DIRTY_STATE` when eager re-materialize is not possible.
- **`MessageCodecInternal`**: Added `audit` title constant and `dataCommit`/`opsDigest` trailer keys.
- **`MessageSchemaDetector`**: Recognizes `'audit'` message kind.
- **`WarpMessageCodec`**: Re-exports `encodeAuditMessage` and `decodeAuditMessage`.
- **`eslint.config.js`**: Added `AuditReceiptService.js` and `AuditMessageCodec.js` to relaxed complexity block.
- **`GraphPersistencePort.test.js`**: Added `compareAndSwapRef` to expected method list.
- **M3.T1.SHADOW-LEDGER** marked `DONE` in `ROADMAP.md`.

### Fixed

- **`WarpGraph.open()` audit validation**: Non-boolean truthy values (e.g. `'yes'`, `1`) now throw `'audit must be a boolean'`, matching existing `autoMaterialize` validation pattern.
- **`AuditReceiptService._commitInner()` cross-writer guard**: Rejects `TickReceipt` where `writer` does not match the service's `writerId`, preventing cross-writer attribution in the audit chain.
- **`GitGraphAdapter.compareAndSwapRef()`**: No longer retries on CAS mismatch — calls `plumbing.execute()` directly instead of `_executeWithRetry()`, since CAS failures are semantically expected.
- **`decodeAuditMessage()` hardened validation**: Decoder now validates graph name, writer ID, dataCommit OID format, opsDigest SHA-256 format, and schema as strict integer (rejects `1.5`), matching encoder strictness.
- **`AuditReceiptService.init()` cold-start logging**: Now logs `AUDIT_INIT_READ_FAILED` warning before falling back to genesis, giving operators visibility into unexpected cold starts.
- **`AuditReceiptService` dead write removed**: Removed unused `_tickCounter` field that was written but never read.
- **`WarpMessageCodec` JSDoc**: Updated from "three types" to "four types" and added `AuditMessageCodec` to the sub-module list.
- **`RefLayout` JSDoc**: Added `refs/warp/<graph>/audit/<writer_id>` to the module-level ref layout documentation.
- **`docs/GUIDE.md` trailer names**: Corrected trailer key names to include `eg-` prefix (e.g. `eg-data-commit` not `data-commit`).
- **`computeOpsDigest()` TextEncoder**: Hoisted to module-level constant to avoid per-call allocation.

## [10.8.0] — 2026-02-11 — PRESENTER: Output Contracts

Extracts CLI rendering into `bin/presenters/`, adds NDJSON output and color control. Net reduction of ~460 LOC in `bin/warp-graph.js`.

### Added

- **`--ndjson` flag**: Compact single-line JSON output with sorted keys for piping and scripting. Full payload structure preserved, `_`-prefixed internal keys stripped. Mutually exclusive with `--json` and `--view`.
- **`NO_COLOR` / `FORCE_COLOR` / `CI` support**: Plain-text output automatically strips ANSI escape codes when `NO_COLOR` is set, `FORCE_COLOR=0`, stdout is not a TTY, or `CI` is set. `FORCE_COLOR` (non-zero) forces color on.
- **`bin/presenters/json.js`**: `stableStringify()` (pretty-printed sorted JSON), `compactStringify()` (single-line sorted JSON), `sanitizePayload()` (strips `_`-prefixed keys).
- **`bin/presenters/text.js`**: All 9 plain-text renderers extracted from `warp-graph.js` — `renderInfo`, `renderQuery`, `renderPath`, `renderCheck`, `renderHistory`, `renderError`, `renderMaterialize`, `renderInstallHooks`, `renderSeek`.
- **`bin/presenters/index.js`**: Unified `present()` dispatcher replacing the 112-line `emit()` function. Handles format dispatch (text/json/ndjson), view mode routing (ASCII/SVG/HTML), and color control.
- **51 new unit tests** across `test/unit/presenters/` (json, text, present).
- **6 BATS integration tests** in `test/bats/cli-ndjson.bats` for NDJSON output and mutual-exclusion enforcement.

### Fixed

- **`--json` output sanitized**: Internal `_renderedSvg` and `_renderedAscii` keys are now stripped from JSON output. Previously these rendering artifacts leaked into `--json` payloads.
- **`package.json` files array**: Added `bin/presenters` so npm-published tarball includes the presenter modules (would have caused `MODULE_NOT_FOUND` at runtime).
- **`--view query` null guard**: `_renderedAscii` now uses `?? ''` fallback to prevent `"undefined"` in output when pre-rendered ASCII is missing.
- **`CliOptions` typedef**: Added missing `ndjson` property to JSDoc typedef.

### Changed

- **`bin/warp-graph.js`**: Reduced from 2893 to ~2430 LOC. Removed `stableStringify`, 9 `renderXxx` functions, `emit()`, `writeHtmlExport()`, ANSI constants. Replaced with 3-line `present()` call.
- **`renderSeek`**: Decomposed into `renderSeekSimple()`, `renderSeekList()`, `renderSeekState()`, and `renderSeekWithDiff()` to stay within ESLint complexity limits.
- **`renderCheck`**: Decomposed into `appendCheckpointAndWriters()` and `appendCoverageAndExtras()` helpers.
- **M2.T2.PRESENTER** marked `DONE` in `ROADMAP.md`.

## [10.7.0] — 2026-02-11 — MEM-ADAPTER: In-Memory Persistence

Adds `InMemoryGraphAdapter`, a zero-I/O implementation of `GraphPersistencePort` for fast tests.

### Added

- **`InMemoryGraphAdapter`** (`src/infrastructure/adapters/InMemoryGraphAdapter.js`): Full in-memory implementation of all five ports (Commit, Blob, Tree, Ref, Config). Uses Git's SHA-1 object format for content-addressable hashing. Accepts optional `author` and `clock` injection for deterministic tests.
- **`adapterValidation.js`** (`src/infrastructure/adapters/adapterValidation.js`): Extracted shared validation functions (`validateOid`, `validateRef`, `validateLimit`, `validateConfigKey`) used by both adapters.
- **Adapter conformance suite** (`test/unit/infrastructure/adapters/AdapterConformance.js`): ~25 shared behavioral tests that run against any `GraphPersistencePort` implementation, ensuring parity between Git and in-memory adapters.
- **`createInMemoryRepo()`** (`test/helpers/warpGraphTestUtils.js`): Test factory for instant in-memory adapter setup — no temp dirs, no git subprocesses.

### Fixed

- **`InMemoryGraphAdapter.writeTree()`**: Rejects malformed mktree entries missing a tab separator instead of silently producing garbage.
- **`InMemoryGraphAdapter._walkLog()`**: Replaced O(n) `queue.shift()` with index-pointer for O(1) dequeue; sort by date descending to match Git's reverse chronological ordering for merge DAGs.
- **`adapterValidation.validateRef()`**: Removed redundant `startsWith('--')` check (already covered by `startsWith('-')`).

### Changed

- **`GitGraphAdapter`**: Validation methods now delegate to shared `adapterValidation.js` functions. No behavioral change.

## [10.6.1] — 2026-02-11 — Code Review Fixups

Addresses code review feedback from PR #23 across SEEKDIFF and SHIELD features.

### Fixed

- **`SyncAuthService.verify()`**: Nonce is now reserved _after_ signature verification, preventing valid nonces from being consumed by requests with invalid signatures.
- **`HttpSyncServer.initAuth()`**: Validates `auth.mode` against allowed values (`'enforce'`, `'log-only'`), throwing on invalid strings instead of silently accepting them.
- **`parseSeekArgs()`**: `--diff-limit` without `--diff` now throws a clear usage error instead of being silently ignored.
- **`handleDiffLimitFlag()`**: Uses `Number()` instead of `parseInt()` to reject float values like `"1.5"` that were previously silently truncated to integers.
- **`buildTruncationHint()`**: Clamps remaining-change counts to non-negative values, preventing display of negative counts with pathological inputs.
- **`applyDiffLimit()`**: Comment corrected from "proportionally" to "sequentially" to match the actual greedy truncation behavior.

## [10.6.0] — 2026-02-11 — SHIELD: Hardened Sync Auth

Adds HMAC-SHA256 request signing with replay protection to the HTTP sync protocol. Gated by an `auth` options object — when absent, behavior is unchanged (full backward compatibility).

### Added

- **`SyncAuthService`** (`src/domain/services/SyncAuthService.js`): Core auth service with canonical payload construction, HMAC-SHA256 signing, verification with replay protection (nonce LRU cache), clock skew validation, key-id based key selection, and structured metrics.
- **`signSyncRequest()`** and **`canonicalizePath()`**: Exported helpers for client-side request signing and path canonicalization.
- **`serve({ auth })`**: Server-side auth configuration accepting `{ keys: Record<string, string>, mode: 'enforce' | 'log-only' }`. Creates a `SyncAuthService` instance internally.
- **`syncWith(url, { auth })`**: Client-side auth credentials accepting `{ secret: string, keyId?: string }`. Signs outgoing requests with HMAC-SHA256.
- **Auth headers**: `x-warp-sig-version`, `x-warp-key-id`, `x-warp-signature`, `x-warp-timestamp`, `x-warp-nonce` — 5 headers per signed request.
- **Canonical signed payload**: `warp-v1|KEY_ID|METHOD|PATH|TIMESTAMP|NONCE|CONTENT_TYPE|BODY_SHA256`.
- **Enforcement modes**: `enforce` (reject on failure) and `log-only` (warn but allow through) for gradual rollout.
- **Key-id based key selection**: Server accepts `keys: Record<string, string>` mapping key-id to secret, enabling zero-downtime key rotation and multi-tenant setups.
- **Auth metrics**: `authFailCount`, `replayRejectCount`, `nonceEvictions`, `clockSkewRejects`, `malformedRejects`, `logOnlyPassthroughs` via `getMetrics()`.
- **TypeScript types**: `SyncAuthServerOptions`, `SyncAuthClientOptions` interfaces in `index.d.ts`.
- **`SECURITY.md`**: Sync authentication section with threat model, restart semantics, key rotation guide, and configuration examples.
- **Unit tests**: `SyncAuthService.test.js` (42 tests) — canonical payload, path canonicalization, signing, verification reject/happy paths, metrics, constructor validation.
- **Integration tests**: `HttpSyncServer.auth.test.js` (15 tests) — enforce mode, log-only mode, backward compatibility, body-size ordering.
- **E2E tests**: `WarpGraph.syncAuth.test.js` (8 tests) — real HTTP with NodeHttpAdapter covering enforce, log-only, no-auth, wrong-secret, wrong-key-id, multi-key, and replay safety.

### Changed

- **`HttpSyncServer`**: Extracted `checkBodySize()` from `parseBody()` for DoS guard ordering (413 before auth). Added `_checkAuth()` private method and `initAuth()` factory for auth initialization.
- **`WarpGraph.syncWith()`**: Extracted `buildSyncAuthHeaders()` helper to stay within ESLint `max-lines-per-function` limit. Body string computed once and reused for both signing and `fetch()`.
- **M1.T1.SHIELD** marked `DONE` in `ROADMAP.md`.

## [10.5.0] — 2026-02-10 — SEEKDIFF: Structural Seek Diff

Shows _which_ nodes/edges were added/removed and _which_ properties changed (with old/new values) when stepping between ticks during seek exploration. Uses the existing `StateDiff.diffStates()` engine for deterministic, sorted output.

### Added

- **`--diff` flag** on `git warp seek`: Computes a structural diff between the previous cursor position and the new one. First seek uses baseline `"empty"` (everything appears as an addition); subsequent seeks use the previous cursor tick as baseline.
- **`--diff-limit=N` flag** on `git warp seek`: Caps the number of change entries in the structural diff (default 2000, minimum 1). When truncated, the payload includes `truncated: true`, `totalChanges`, and `shownChanges` metadata.
- **`WarpGraph.getStateSnapshot()`**: Returns a defensive copy of the current materialized `WarpStateV5` via `cloneStateV5()`. Returns null when no state is materialized (or auto-materializes when `autoMaterialize` is enabled). Prevents aliasing bugs when callers need to hold a reference across re-materializations.
- **ASCII structural diff section**: Colored `+` (green) / `-` (red) / `~` (yellow) lines in a `Changes (baseline: ...)` section, rendered in both plain text and `--view` (boxen) modes. Property changes show `old -> new` values.
- **JSON structural diff fields**: `structuralDiff`, `diffBaseline`, `baselineTick`, `truncated`, `totalChanges`, `shownChanges` added to the seek payload when `--diff` is active.
- **`formatStructuralDiff()`** export from `src/visualization/renderers/ascii/seek.js` for plain-text rendering.
- **SEEKDIFF milestone** (v10.5.0) added to `ROADMAP.md` and `scripts/roadmap.js` with 4 tasks (all closed).
- **Unit tests**: `WarpGraph.seekDiff.test.js` (8 tests) — state snapshot identity, defensive copy, forward/backward diff, first seek, same-tick no-op, property changes.
- **ASCII renderer tests**: 10 new tests — structural diff with tick/empty baselines, truncation message, null diff backward compat, removal entries, combined truncation, latest/load action payloads.
- **BATS E2E tests**: 9 new tests — `--diff --json` first seek, forward/backward structural diff, ASCII `Changes` section, `--latest --diff`, `--diff-limit` validation (=0, =-1, missing value), `--diff --save` rejection.

### Changed

- **`parseSeekArgs()`**: Extracted `parseSeekNamedAction()` helper for `--save`/`--load`/`--drop` parsing, reducing cyclomatic complexity. Now rejects `--diff` on non-navigating actions (`--save`, `--drop`, `--list`, `--clear-cache`, bare `status`).
- **`handleSeek()`**: Extracted `handleSeekStatus()` to stay within ESLint `max-lines-per-function` limit. `--diff` skips redundant re-materialization when `computeStructuralDiff` already materialized the target tick.
- **`computeStructuralDiff()`**: Short-circuits with an empty diff when `prevTick === currentTick`.
- **`buildSeekBodyLines()`**: Extracted `buildFooterLines()` for state summary + receipt + structural diff rendering.
- **`buildStructuralDiffLines()`**: Shows combined truncation message when both display-level (20 lines) and data-level (`--diff-limit`) truncation are active.
- **`--diff`/`--diff-limit`** added to `git warp --help` seek options.

## [10.4.2] — 2026-02-10 — TS policy enforcement (B3)

### Added

- **`scripts/ts-policy-check.js`**: Standalone policy checker that walks `src/`, `bin/`, `scripts/` and enforces two rules: (1) no `@ts-ignore` — use `@ts-expect-error` instead, (2) every inline `@type {*}` / `@type {any}` cast must carry a `// TODO(ts-cleanup): reason` tag.
- **`typecheck:policy` npm script**: Runs the policy checker (`node scripts/ts-policy-check.js`).
- **CI enforcement**: Policy check step added to both `ci.yml` (lint job) and `release-pr.yml` (preflight job), after the existing TypeScript step.
- **Pre-push hook**: Policy check runs in parallel with lint and typecheck.
- **BATS test timing**: `STARTING TEST` / `ENDED TEST` instrumentation in BATS helpers for diagnosing slow tests.

### Changed

- **Node.js >= 22.0.0**: Minimum engine bumped from 20 to 22, matching `@git-stunts/git-cas` requirement. CI matrix, release workflows, and documentation updated accordingly.
- **`@git-stunts/git-cas`**: Moved from `optionalDependencies` to `dependencies` now that Node 22 is the minimum.
- **Seek cache write is fire-and-forget**: `WarpGraph.materialize({ ceiling })` no longer awaits the persistent cache write — the CLI exits immediately after emitting output instead of blocking on background I/O (~30s → <1s for seek commands).
- **CLI uses `process.exit()`**: Ensures the process terminates promptly after emitting output, preventing fire-and-forget I/O from holding the event loop open.
- **Pre-push hook**: Removed BATS E2E tests (now CI-only) to keep pre-push fast.
- **`@ts-ignore` → `@ts-expect-error`** across 3 source files and 4 test files. `@ts-expect-error` is strictly better: it errors when the suppression becomes unnecessary.
- **~108 wildcard casts tagged** with `// TODO(ts-cleanup): reason` across ~30 source files in `src/`, `bin/`, and `scripts/`. Categorized reasons: `needs options type`, `type error`, `narrow port type`, `type patch array`, `type CLI payload`, `type http callback`, `type sync protocol`, `type lazy singleton`, `type observer cast`, and others.
- **`docs/archive/checklists/TYPESCRIPT_ZERO.md`**: B3 (Policy enforcement) marked complete.

## [10.4.1] — 2026-02-10 — Default crypto & join() fix

### Added

- **`defaultCrypto.js`** (`src/domain/utils/defaultCrypto.js`): Domain-local default crypto adapter wrapping `node:crypto` directly, following the `defaultCodec.js` / `defaultClock.js` pattern. Completes the BULKHEAD port injection pattern — all ports now have domain-local defaults.

### Fixed

- **`WarpGraph.join()`**: Replaced 4 references to non-existent `.elements.size` on ORSet with `orsetElements(...).length`. The `join()` happy path was always throwing a TypeError.

### Changed

- **`WarpGraph` constructor**: `this._crypto` now falls back to `defaultCrypto` when no crypto adapter is injected (same pattern as `this._codec = codec || defaultCodec`).
- **`BitmapIndexBuilder`**, **`StreamingBitmapIndexBuilder`**, **`BitmapIndexReader`**: Removed `if (!crypto) { return null; }` null guards from `computeChecksum`. Checksums are now always computed.
- **`BitmapIndexReader._validateShard`**: Removed `actualChecksum !== null &&` guard — checksum validation now always runs.
- **`StateSerializerV5.computeStateHashV5`**: Removed `crypto ? ... : null` ternary — always returns a hash string.

## [10.4.0] — 2026-02-09 — RECALL: Seek Materialization Cache

Caches materialized `WarpStateV5` at each visited ceiling tick as content-addressed blobs via `@git-stunts/git-cas`, enabling near-instant restoration for previously-visited ticks during seek exploration. Blobs are loose Git objects subject to Git GC (default prune expiry ~2 weeks, configurable) unless pinned to a vault.

### Added

- **`SeekCachePort`** (`src/ports/SeekCachePort.js`): Abstract port for seek materialization cache with `get`, `set`, `has`, `keys`, `delete`, `clear` methods.
- **`CasSeekCacheAdapter`** (`src/infrastructure/adapters/CasSeekCacheAdapter.js`): Git-CAS backed adapter with rich index metadata (treeOid, createdAt, ceiling, frontierHash, sizeBytes, codec, schemaVersion), LRU eviction (default max 200 entries), self-healing on read miss (removes dead entries when blobs are GC'd), and retry loop for transient write failures. **Requires Node >= 22.0.0** (inherited from `@git-stunts/git-cas`).
- **`seekCacheKey`** (`src/domain/utils/seekCacheKey.js`): Deterministic cache key builder producing `v1:t<ceiling>-<sha256hex>` keys. Uses SHA-256 via `node:crypto` with no fallback.
- **`buildSeekCacheRef`** in `RefLayout.js`: Builds `refs/warp/<graph>/seek-cache` ref path for the cache index.
- **`WarpGraph.open({ seekCache })`** / **`graph.setSeekCache(cache)`**: Optional `SeekCachePort` for persistent seek cache injection. Cache is checked after in-memory miss and stored after full materialization in `_materializeWithCeiling`.
- **`--clear-cache` flag** on `git warp seek`: Purges the persistent seek cache.
- **`--no-persistent-cache` flag** on `git warp seek`: Bypasses persistent cache for a single invocation (useful for full provenance access or performance testing).
- **Provenance degradation guardrails**: `_provenanceDegraded` flag on WarpGraph, set on persistent cache hit. `patchesFor()` and `materializeSlice()` throw `E_PROVENANCE_DEGRADED` with clear instructions to re-seek with `--no-persistent-cache`.
- **`SeekCachePort` export** from main entry point (`index.js`) and TypeScript definitions (`index.d.ts`).
- **Unit tests** (`test/unit/domain/seekCache.test.js`, 16 tests): Cache key determinism, WarpGraph integration with mock cache (hit/miss/error/degradation), provenance guardrails.
- **ROADMAP milestone RECALL** (v10.4.0): 6 tasks, all closed.

## [10.3.2] — 2026-02-09 — Seek CLI fixes & demo portability

### Added

- **`--save=NAME`, `--load=NAME`, `--drop=NAME` equals form**: `parseSeekArgs` now accepts `=`-separated values for `--save`, `--load`, and `--drop`, matching the existing `--tick=VALUE` form.

### Fixed

- **BATS CI: missing `append-patch.js` helper**: `test/bats/helpers/append-patch.js` was untracked, so Docker builds (which copy from the git context) never included it — causing test 55 to fail with `MODULE_NOT_FOUND` on Node 20.
- **`seek-demo.tape` not portable**: Replaced hardcoded `$HOME/git/git-stunts/git-warp` with `export PROJECT_ROOT=$(pwd)` captured before entering the temp sandbox.
- **`emitCursorWarning` / `applyCursorCeiling` JSDoc**: Clarified that non-seek commands intentionally pass `null` for `maxTick` to skip the cost of `discoverTicks()`.
- **`_resolveCeiling` treated `undefined` as valid**: The `'ceiling' in options` check returned `undefined` when options contained the key but no value. Switched to `options.ceiling !== undefined` so explicit `null` still overrides the instance ceiling but `undefined` correctly falls through.

## [10.3.1] — 2026-02-09 — Seek polish, arrowheads & demo GIF

### Added

- **Seek demo GIF** (`docs/seek-demo.gif`): Animated walkthrough showing `git warp seek` time-travel — graph topology visually changes at each tick while `git status` proves the worktree is untouched. VHS tape at `docs/seek-demo.tape`.
- **README seek demo**: Embedded `seek-demo.gif` in the CLI section below the seek command examples.
- **ROADMAP backlog**: New `## Backlog` section with two future ideas — structural seek diff (`diffStates()`) and git-cas materialization cache.
- **Op summary renderer** (`src/visualization/renderers/ascii/opSummary.js`): Extracted operation summary formatting from history renderer into a shared module used by both history and seek views.

### Fixed

- **ASCII graph arrowheads missing**: `drawArrowhead` was silently dropping arrows when the ELK endpoint fell inside a node's bounding box. Now steps back one cell to place the arrowhead just outside the node border.
- **Seek ASCII renderer**: Reworked swimlane dashboard with improved windowing, writer rows, tick receipt display, and op summary formatting.
- **Seek ceiling via public API**: Replaced direct `graph._seekCeiling` mutation in `materializeOneGraph` and `handleSeek` with `graph.materialize({ ceiling })`, using the public option instead of poking at internals.
- **Seek timeline missing currentTick**: When the active cursor referenced a tick absent from the discovered ticks array, the renderer fell back to index 0 and never showed the current tick marker. Now inserts the cursor tick at the correct sorted position so the window always centres on it.
- **Docs `--tick` signed-value syntax**: Updated GUIDE.md, README.md, and CHANGELOG examples to use `--tick=+N`/`--tick=-N` (equals form) for signed relative values, matching BATS tests and avoiding CLI parser ambiguity.
- **Ceiling cache stale on frontier advance**: `_materializeWithCeiling` cached state keyed only on ceiling + dirty flag, so it could return stale results when new writers appeared or tips advanced. Now snapshots the frontier (writer tip SHAs) alongside the ceiling and invalidates the cache when the frontier changes.
- **`resolveTickValue` duplicate tick 0**: The relative-tick resolver blindly prepended 0 to the ticks array, duplicating it when ticks already contained 0. Now checks before prepending.

### Changed

- **History renderer**: Extracted `summarizeOps` and `formatOpSummary` into shared modules, reducing duplication between history and seek views.

## [10.3.0] — 2026-02-09 — Time Travel (`git warp seek`)

Adds cursor-based time travel for exploring graph history. Navigate to any Lamport tick, save/load named bookmarks, and see materialized state at any point in time. Existing commands (`info`, `materialize`, `history`, `query`) respect the active cursor.

### Added

- **`git warp seek` command**: Step through graph history by Lamport tick.
  - `seek --tick N` — position cursor at absolute tick N.
  - `seek --tick=+N` / `seek --tick=-N` — step forward/backward relative to current position.
  - `seek --latest` — clear cursor and return to the present (latest state).
  - `seek --save NAME` / `seek --load NAME` — save and restore named cursor bookmarks.
  - `seek --list` — list all saved cursors.
  - `seek --drop NAME` — delete a saved cursor.
  - `seek` (bare) — show current cursor status.
- **`WarpGraph.discoverTicks()`**: Walks all writer patch chains reading only commit messages (no blob deserialization) to extract sorted Lamport timestamps and per-writer tick breakdowns.
- **`materialize({ ceiling })` option**: Replays only patches with `lamport <= ceiling`, enabling time-travel materialization. Skips auto-checkpoint when ceiling is active to avoid writing snapshots of past state.
- **Cursor persistence via refs**: Active cursor stored at `refs/warp/<graph>/cursor/active`, saved cursors at `refs/warp/<graph>/cursor/saved/<name>`. All data stored as JSON blobs.
- **ASCII seek renderer** (`src/visualization/renderers/ascii/seek.js`): Dashboard view with timeline visualization, writer inclusion status, and graph stats at the selected tick. Activated via `--view`.
- **Cursor-aware existing commands**: `info` shows active cursor in summary; `materialize` skips checkpointing when a cursor is active; `history` filters patches to the selected tick; `query` materializes at the cursor ceiling.
- **BATS CLI tests** (`test/bats/cli-seek.bats`, 10 tests): End-to-end integration tests for all seek operations.
- **Domain unit tests** (`test/unit/domain/WarpGraph.seek.test.js`, 12 tests): `discoverTicks()`, `materialize({ ceiling })`, ceiling caching, multi-writer ceiling, `_seekCeiling` instance state.
- **Renderer unit tests** (`test/unit/visualization/ascii-seek-renderer.test.js`, 7 tests): Timeline rendering, writer rows, dashboard layout.

### Changed

- **`RefLayout`**: New helpers `buildCursorActiveRef()`, `buildCursorSavedRef()`, `buildCursorSavedPrefix()` for cursor ref path construction.

### Fixed

- **Cursor blob validation**: Added `parseCursorBlob()` utility that validates JSON structure and numeric tick before use. `readActiveCursor`, `readSavedCursor`, and `listSavedCursors` now throw descriptive errors on corrupted cursor data instead of crashing.
- **GUIDE.md**: Added `--view seek` to the supported commands table.
- **CHANGELOG**: Fixed `RefLayout` helper names to match exported API (`buildCursorActiveRef`, not `buildCursorRef`).
- **`_materializeWithCeiling` cache**: Cache fast-path no longer returns empty `receipts: []` when `collectReceipts` is true; falls through to full materialization to produce real receipts.
- **`_resolveCeiling` null override**: `materialize({ ceiling: null })` now correctly clears `_seekCeiling` and materializes latest state, instead of ignoring the explicit null.
- **Seek timeline duplicate 0**: `buildSeekTimeline` no longer prepends tick 0 when `ticks` already contains it, preventing a duplicate dot in the timeline.
- **Seek timeline label drift**: Tick labels now stay vertically aligned under their dots for multi-digit tick values by computing target column positions instead of using fixed-width padding.
- **RefLayout docstring**: Added `cursor/active` and `cursor/saved/<name>` to the module-level ref layout listing.
- **BATS seek tests**: Use `--tick=+1` / `--tick=-1` syntax instead of `--tick +1` / `--tick -1` to avoid parser ambiguity with signed numbers.

### Tests

- Suite total: 2938 tests across 147 vitest files + 66 BATS CLI tests (up from 2883/142 + 56).
- New seek tests: 23 unit (14 domain + 9 renderer) + 10 BATS CLI = 33 total.
- New parseCursorBlob unit tests: 11 tests covering valid parsing, corrupted JSON, missing/invalid tick.

## [10.2.1] — 2026-02-09 — Compact ASCII graphs & hero GIF

### Changed

- **Compact ASCII node rendering**: Nodes are now 3 rows (border + label + border) instead of variable-height boxes, producing much denser graph output.
- **Tighter ELK layout spacing**: `nodeNode` reduced from 40→30, `betweenLayers` from 60→40, `NODE_HEIGHT` from 40→30 across all layout presets.
- **ASCII cell scaling**: `CELL_W` changed from 8→10 and `CELL_H` from 4→10 for better proportions with compact nodes.
- **Hero GIF revamp**: New Catppuccin Mocha theme, 6 scenes (empty log, info, query, path, warp refs, commit DAG), wider terminal (960×520).
- **README hero GIF**: Embedded `hero.gif` at the top of `README.md`.

## [10.2.0] — 2026-02-09 — Multi-runtime test matrix

Adds a Dockerized multi-runtime test suite across Node 20, Node 22, Bun, and Deno. Fixes the `materialize` CLI command crashing when creating checkpoints. Expands end-to-end coverage from 8 BATS tests and 7 integration tests to 56 BATS tests and 54 integration tests.

### Added

- **Multi-runtime Docker test matrix**: Four Dockerfiles (`docker/Dockerfile.{node20,node22,bun,deno}`) and a `docker-compose.test.yml` with profile-based orchestration. Unit + integration + BATS on Node 20/22; API integration on Bun and Deno. Run `npm run test:matrix` for all runtimes in parallel, or target individual runtimes via `npm run test:node20`, `test:node22`, `test:bun`, `test:deno`.
- **API integration test suite** (`test/integration/api/`, 10 files, 47 tests): Exercises the full programmatic API against real Git repos — lifecycle, multi-writer CRDT merge, query builder, traversals (BFS/DFS/shortest-path), checkpoints, tombstone GC, fork, edge cases (unicode IDs, self-edges, large properties), writer discovery, and sync.
- **Deno test wrappers** (`test/runtime/deno/`, 7 files): Standalone `Deno.test()` wrappers using `assertEquals`/`assert` from `std/assert`, covering lifecycle, multi-writer, query, traversal, checkpoint, edge cases, and tombstones. Uses `WebCryptoAdapter` for runtime-agnostic crypto.
- **Expanded BATS CLI tests** (`test/bats/`, 9 new files, 48 new tests): `cli-info`, `cli-query`, `cli-path`, `cli-history`, `cli-check`, `cli-materialize`, `cli-view-modes`, `cli-errors`, `cli-multiwriter`. Shared helpers extracted to `test/bats/helpers/setup.bash` with reusable seed scripts (`seed-graph.js`, `seed-multiwriter.js`, `seed-rich.js`).
- **Runtime-agnostic test helper** (`test/integration/api/helpers/setup.js`): Creates temp Git repos with `WebCryptoAdapter` pre-configured; works on Node, Bun, and Deno.
- **npm scripts**: `test:node20`, `test:node22`, `test:bun`, `test:deno`, `test:matrix`.

### Fixed

- **`materialize` CLI crash**: `WarpGraph.open()` calls in `openGraph()`, `materializeOneGraph()`, and the info handler's writer-patch lookup were missing the `crypto` option, causing `createCheckpoint()` to fail with "Invalid stateHash: expected string, got object". Now passes `NodeCryptoAdapter` in all three call sites.
- **`--graph nonexistent` silently succeeds**: `openGraph()` now validates that the specified graph exists before opening it, returning a proper `E_NOT_FOUND` error.
- **`--view html:FILE` not writing file**: The `html:FILE` view mode was accepted by the parser but never handled in `emit()`. Now wraps rendered SVG in an HTML document and writes it to the specified path (query and path commands).
- **BATS test key mismatch**: Materialize tests referenced `data["results"]` but the CLI outputs `data["graphs"]`. Fixed in `cli-materialize.bats` and `cli-multiwriter.bats`.
- **BATS path-not-found exit code**: `path not found` test expected exit 0, but the CLI intentionally returns exit 2 (`NOT_FOUND`). Fixed assertion in `cli-path.bats`.

### Changed

- **CI matrix strategy**: `.github/workflows/ci.yml` replaced the single Node 22 test job with a matrix strategy (`test-node` on Node 20+22, `test-bun`, `test-deno`), all using `docker-compose.test.yml`.
- **Extract `writeHtmlExport` helper**: Deduplicated the HTML wrapper template in `emit()` (query and path branches) into a shared `writeHtmlExport()` function.
- **Docker images run as non-root**: All four test images (`node20`, `node22`, `bun`, `deno`) now run tests as a non-root user to mirror CI environments and catch permission issues early.
- **Docker `--no-install-recommends`**: All Dockerfiles use `--no-install-recommends` to reduce image size and build time.
- **Pin Deno base image**: `Dockerfile.deno` now uses `denoland/deno:2.1.9` instead of `latest` for reproducible builds (the short `2.1` tag does not exist on Docker Hub).
- **Add `--build` to individual runtime scripts**: `test:node20`, `test:node22`, `test:bun`, `test:deno` now include `--build` so Dockerfile changes are always picked up.
- **Extract shared BATS seed setup**: Duplicated boilerplate (project root resolution, dynamic imports, persistence creation) extracted to `test/bats/helpers/seed-setup.js`.
- **Remove redundant CI Node.js setup**: `test-node` job no longer installs Node/npm on the host — tests run entirely in Docker, saving ~30-60s per matrix entry.
- **Fix `opts` spread order in test helpers**: Spread `...opts` before explicit params so callers cannot accidentally override `persistence`, `graphName`, `writerId`, or `crypto`.
- **Guard `cd` commands in BATS setup**: Added `|| return 1` to all `cd` calls in `setup.bash` to fail fast per ShellCheck SC2164.
- **Pin Bun base image**: `Dockerfile.bun` now uses `oven/bun:1.2-slim` instead of `latest` for reproducible builds.
- **Explicit `--view ascii` in BATS tests**: All `--view` invocations now pass the `ascii` mode explicitly rather than relying on the implicit default when the next token is a known command. Applied across `cli-check.bats`, `cli-query.bats`, and `cli-view-modes.bats`.
- **BATS multiwriter materialize**: Added missing `--graph demo` flag to the materialize test.
- **BATS info temp dir cleanup**: Empty-repo test now uses `trap ... RETURN` to clean up temp directory on assertion failure.
- **BATS seed scripts include crypto**: All `WarpGraph.open()` calls in seed scripts now pass `NodeCryptoAdapter` via the shared `seed-setup.js` module, matching the CLI and preventing `createCheckpoint()` crashes.
- **Stricter HTML export BATS test**: `--view html:FILE` test now asserts `<!DOCTYPE` and `<html` instead of falling back to `<svg`, ensuring raw SVG cannot pass as valid HTML output.
- **Deno Docker cache permissions**: `Dockerfile.deno` now chowns `/deno-dir` (Deno's global cache) to the `deno` user, fixing `Permission denied` errors when Deno fetches npm packages at runtime.

### Docs

- **JSDoc on changed/new functions**: Added missing JSDoc to `getGraphInfo`, `openGraph`, `writeHtmlExport`, `emit`, `materializeOneGraph` in `bin/warp-graph.js` and inner `openGraph` in `test/integration/api/helpers/setup.js`.

### Tests

- Suite total: 2883 tests across 142 vitest files + 56 BATS CLI tests (up from 2828/131 + 8).
- New API integration tests: 48 (lifecycle 6, multiwriter 4, querybuilder 7, traversal 7, checkpoint 3, tombstone-gc 4, fork 2, edge-cases 6, writer-discovery 5, sync 4).
- New BATS CLI tests: 48 (info 5, query 8, path 5, history 3, check 5, materialize 4, view-modes 7, errors 6, multiwriter 5).
- Deno integration tests: 18 (lifecycle 3, multiwriter 2, querybuilder 3, traversal 3, checkpoint 2, edge-cases 3, tombstone 2).

## [10.1.2] — 2026-02-08 — First public release

First publication to npm and JSR. Adds dual-registry CI/CD release system, broken link checking, and JSR compatibility fixes.

### Added

- **Dual-publish release workflow**: Tag-triggered CI pipeline (`release.yml`) that verifies metadata, publishes to npm and JSR in parallel via OIDC trusted publishing (no tokens), and creates a GitHub Release with auto-generated notes. Includes prerelease lane support (`rc`→`next`, `beta`→`beta`, `alpha`→`alpha` dist-tags).
- **Release preflight workflow**: `release-pr.yml` runs on every PR to main — lint, test, dry-run pack + JSR publish, and posts a predicted dist-tag comment.
- **Tag guard workflow**: `tag-guard.yml` rejects malformed non-semver tags before they trigger anything.
- **Reusable retry composite action**: `.github/actions/retry/action.yml` with linear backoff for registry publishes.
- **Broken link checker (lychee)**: `.lychee.toml` config for offline local-link validation; `.github/workflows/links.yml` CI workflow on markdown changes; `lint:links` npm script; pre-push hook runs lychee (graceful skip if not installed).
- **Release runbook**: `docs/release.md` with first-time OIDC setup steps and dist-tag mapping table.
- **`test:watch` and `test:coverage`** npm scripts.
- **JSR module docs**: `@module` JSDoc on all three jsr.json entrypoints (`.`, `./node`, `./visualization`).
- **JSR type declarations**: `@ts-self-types` directives on all entrypoints; new `GraphNode.d.ts` and `src/visualization/index.d.ts` for full "no slow types" compliance.

### Fixed

- **`no-misused-promises` lint errors**: `WarpGraph.js` polling `setInterval` and `NodeHttpAdapter.js` `createServer` callback now properly handle async returns via `.catch()` chains.
- **JSR `strip-ansi` module resolution**: Inlined the ANSI regex from `ansi-regex@6`/`strip-ansi@7` into `src/visualization/utils/ansi.js` — eliminates undeclared transitive dependency that JSR's module graph builder could not resolve.
- **Script recursion in Docker**: `test` and `benchmark` npm scripts now call `test:local`/`benchmark:local` inside Docker instead of recursing into themselves.
- **`postinstall` consumer failure**: Replaced with `prepare` (only runs in dev + before pack/publish) so consumers don't need `patch-package` or the `patches/` directory.

### Changed

- **package.json hardened for npm publish**: sharpened description, expanded keywords, added `sideEffects: false`, `publishConfig.access: "public"`, `packageManager: "npm@10"`, explicit `"import"` entries in exports, `"./package.json"` export, `prepack` quality gate (lint + test:local).
- **`patch-package` moved to devDependencies**: Build-time tool, not needed by consumers.
- **`@types/node` added to devDependencies**.
- **Removed `typesVersions`**: Redundant with `"types"` in export map (TS 4.7+).
- **CI triggers on version tags**: `ci.yml` now runs the full suite (Docker tests + BATS CLI) on `v*` tag pushes so the release workflow can gate on CI completion.

### Tests

- Suite total: 2828 tests across 131 files (unchanged).

## [10.1.1] — 2026-02-08 — BULKHEAD (cont.)

### Documentation

- **JSDoc audit across domain services**: Added missing `@param` tags for `codec` and `crypto` options in `BitmapIndexBuilder`, `BitmapIndexReader`, `CheckpointService`, `WarpGraph` constructor and `open()`. Documented `BlobValue` op type in `JoinReducer.applyOpV2`. Documented `shortestPath` failure return and `connectedComponent.maxDepth` in `LogicalTraversal`. Typed `getCurrentState` and `onCommitSuccess` callbacks in `Writer`.
- **JSDoc for visualization layer**: Added JSDoc to all undocumented exports in `renderers/ascii/` (`createBox`, `progressBar`, `createTable`) and `utils/` (`stripAnsi`, `timeAgo`, `formatDuration`, `truncate`, `padRight`, `padLeft`, `center`).
- **`WarpGraph.js` JSDoc fixes**: Added `@param httpPort` and `@throws` to `serve()`. Added 2 missing `@throws` codes to `fork()`. Fixed `TickReceipt` import path (`../types/` → `./types/`).
- **`index.d.ts` critical fixes**: Fixed 6 methods incorrectly declared as synchronous (`getNodes`, `getEdges`, `getNodeProps`, `getEdgeProps`, `hasNode`, `neighbors` — all return `Promise`). Removed nonexistent `getVersionVector()`. Added missing params to `open()` (`onDeleteWithData`, `clock`, `crypto`, `codec`), `serve()` (`httpPort`), and `BitmapIndexReader` (`crypto`). Added `maxDepth` to `connectedComponent` options.
- **`index.d.ts` completeness**: Added 18 missing public `WarpGraph` method declarations (`writer()`, `subscribe()`, `watch()`, `status()`, `syncCoverage()`, `createSyncRequest()`, `processSyncRequest()`, `applySyncResponse()`, `syncNeeded()`, `maybeRunGC()`, `runGC()`, `getGCMetrics()`, `join()`, `createWriter()`, getters for `persistence`, `onDeleteWithData`, `gcPolicy`, `temporal`). Added supporting type declarations (`StateDiffResult`, `Writer`, `PatchSession`, `WriterError`, GC types, sync protocol types, `TemporalQuery`, `TemporalNodeSnapshot`). Added 9 missing runtime export declarations (`createNodeAdd`, `createNodeTombstone`, `createEdgeAdd`, `createEdgeTombstone`, `createPropSet`, `createInlineValue`, `createBlobValue`, `createEventId`, `migrateV4toV5`) with supporting op/value types.

### Fixed

- **`NodeCryptoAdapter.hash()` / `hmac()` now use `async`**: Previously used `Promise.resolve()` wrapping, which let synchronous throws (e.g. unsupported algorithm) escape as uncaught exceptions instead of rejected promises. Now properly `async` so all errors become rejections.
- **`index.d.ts` HttpServerPort type declarations**: `listen()`, `close()`, and `address()` signatures now match the actual callback-based implementation. Previously declared a Promise-based options-object API that no adapter implemented.
- **`PatchBuilderV2` silent catch now logs**: The empty `catch {}` around `onCommitSuccess` now captures the error and logs it via `this._logger.warn()` with the commit SHA, aiding debugging when eager re-materialize fails. Accepts optional `logger` constructor param (defaults to `nullLogger`).
- **`DenoHttpAdapter.addressImpl()` type guard**: `state.server.addr` is now guarded against non-`NetAddr` types (`UnixAddr`, `VsockAddr`) by checking `addr.transport` before destructuring `hostname`/`port`. Returns `null` for non-TCP/UDP addresses.
- **`DenoHttpAdapter` / `BunHttpAdapter` streaming body size limit**: Both adapters now enforce `MAX_BODY_BYTES` (10 MB) via `request.body.getReader()` streaming instead of `request.arrayBuffer()`. This prevents memory exhaustion from chunked requests without `Content-Length` — the reader aborts after 10 MB instead of buffering the entire payload. Also pre-checks `Content-Length` header when present.
- **`NodeHttpAdapter` destroys request on 413**: After responding with 413 Payload Too Large, `req.destroy()` is now called to tear down the socket and stop buffering the remaining payload.
- **`BoundaryTransitionRecord` `hexToUint8Array` validation**: Now throws `RangeError` on odd-length, non-string, or invalid hex character input (e.g. `'GG'`). Previously, `parseInt('GG', 16)` returned `NaN` which silently coerced to `0` in the `Uint8Array`, allowing malformed authentication tags. `verifyBTR` now catches the `RangeError` and returns `{valid: false, reason: 'Invalid hex ...'}` instead of the misleading "Authentication tag mismatch".
- **`index.d.ts` `computeStateHashV5` signature**: `options` and `crypto` are now optional, matching the implementation which defaults to `{}` and returns `null` when crypto is absent.
- **`index.d.ts` `replayBTR` signature**: Added missing second `options?: { crypto?: CryptoPort; codec?: unknown }` parameter, matching the implementation.
- **`BoundaryTransitionRecord` JSDoc types**: Updated 7 `@param`/`@returns`/`@property` annotations from `Buffer` to `Uint8Array` to accurately reflect cross-runtime support via `WebCryptoAdapter`.
- **`index.d.ts` BTR type declarations**: `BTR.U_0`, `serializeBTR` return type, and `deserializeBTR` parameter type changed from `Buffer` to `Uint8Array`, matching the cross-runtime implementation.
- **`DenoHttpAdapter.closeImpl()` shutdown error handling**: `state.server` is now nullified in the rejection path, preventing stale references after a failed shutdown. Also prevents unhandled promise rejection when `close()` is called without a callback.
- **`ReducerV5.benchmark.js` stale comment**: Removed reference to hard CI limits that were previously removed.
- **`WarpStateIndexBuilder` JSDoc examples**: Added missing `await` to `builder.serialize()` and `buildWarpStateIndex()` examples, which became async in v10.1.0.
- **`WarpGraph.fork()` now propagates `crypto` and `codec`**: Previously, forked graphs lost the parent's `crypto` and `codec` options, causing `computeStateHashV5` to return `null` and dropping custom codecs. Now forwards both to `WarpGraph.open()`.
- **`DenoHttpAdapter.listen()` re-throws on bind failure without callback**: Previously, if `Deno.serve()` threw and no callback was provided, the error was silently swallowed. Now re-throws so callers are informed of bind failures.
- **`formatDuration()` input validation**: Now returns `'unknown'` for non-numeric, `NaN`, and negative inputs (consistent with `timeAgo`). Also added hour-level formatting for durations >= 60 minutes.
- **`box.js` removed redundant default export**: `export default { createBox }` wrapped the named export in an object; all consumers use the named import. Removed to avoid confusion.
- **`index.d.ts` HTTP adapter logger type**: `BunHttpAdapter` and `DenoHttpAdapter` constructor `logger.error` now accepts variadic `...args: unknown[]`, matching the implementation which calls `logger.error(msg, err)`.
- **`DenoHttpAdapter.listenImpl()` simplified**: Removed unnecessary intermediate closure — logic is now inlined at the call site.
- **`BunHttpAdapter` `ERROR_BODY_LENGTH`**: Now derived from `TextEncoder().encode().byteLength` instead of `String.length`, correctly measuring bytes rather than UTF-16 code units.

### Tests

- Benchmark consistency: All `runBenchmark()` calls in `Compaction.benchmark.js` and `ReducerV5.benchmark.js` now pass `WARMUP_RUNS` and `MEASURED_RUNS` explicitly instead of relying on matching defaults.
- `createMockClock`: `timestamp()` now captures-then-advances (like `now()`) instead of reading the already-advanced time. Prevents silent disagreement when both methods are called to represent the same instant.
- `createMockClock.test.js`: New test file validating `now()`/`timestamp()` consistency and independent clock advancement.
- `createGitRepo`: Temp directory is now cleaned up in a `catch` block if git init or config fails, preventing CI temp dir accumulation.
- `setupGraphState`: Added coupling comment documenting reliance on `WarpGraph._cachedState` internal field.
- `BunHttpAdapter` `startServer` JSDoc: Added note about `Bun.serve()` synchronous callback timing differing from Node's async `server.listen`.
- `WarpGraph.forkCryptoCodec.test.js`: New test file validating that `fork()` propagates `crypto` and `codec` to forked graphs (3 tests).
- `DenoHttpAdapter.test.js`: Added tests for listen throw-without-callback, close rejection without callback, and state.server nullification on shutdown error (3 new tests).
- `visualization-utils.test.js`: Added tests for `formatDuration` edge cases: `NaN`, negative, non-numeric, and hour-level formatting (5 new tests).
- Suite total: 2828 tests across 131 files.

## [10.1.0] — 2026-02-06 — BULKHEAD (cont.)

### Breaking Changes

- **`CryptoPort.hash()` and `CryptoPort.hmac()` are now async**: Both methods now return `Promise<string>` and `Promise<Buffer|Uint8Array>` respectively, enabling Web Crypto API support across browsers, Deno, and Bun. All domain callers updated to `await`. If you have a custom `CryptoPort` implementation, update `hash()` and `hmac()` to return Promises (or mark them `async`).
- **Functions that were synchronous are now async**: `computeStateHashV5()`, `BitmapIndexBuilder.serialize()`, `WarpStateIndexBuilder.serialize()`, `buildWarpStateIndex()`, `createBTR()`, `verifyBTR()`, `replayBTR()`. All return Promises and must be `await`ed.

### Added

- **`WebCryptoAdapter`**: New `CryptoPort` implementation using the standard Web Crypto API (`globalThis.crypto.subtle`). Works in browsers, Deno, Bun, and Node.js 20+. Includes XOR-based constant-time comparison for environments without `crypto.timingSafeEqual`.
- **`BunHttpAdapter`**: New `HttpServerPort` implementation using `Bun.serve()`. Bridges between Bun's `Request`/`Response` API and the port's plain-object contract. Includes error handling with 500 responses.
- **`DenoHttpAdapter`**: New `HttpServerPort` implementation using `Deno.serve()`. Same bridging pattern as `BunHttpAdapter`, with graceful shutdown support.
- **`CommitPort.commitNodeWithTree()`**: New method for creating commits pointing to a specified tree (used by `CheckpointService` and `PatchBuilderV2`).
- **`CommitPort.nodeExists()`**: New method for checking whether a commit exists.
- **`RefPort.listRefs()`**: New method for listing refs matching a prefix.

### Refactored

- **Port composition via prototype mixin**: `GraphPersistencePort` and `IndexStoragePort` are now composed from their focused ports (`CommitPort`, `BlobPort`, `TreePort`, `RefPort`, `ConfigPort`) via prototype descriptor copying, replacing ~300 lines of duplicated method stubs. Collision detection prevents silent shadowing. `GraphPersistencePort` remains the backward-compatible composite — existing `GitGraphAdapter` implementations require no changes.
- **`NodeHttpAdapter` error handling**: Extracted `dispatch()` helper that wraps request handling in try/catch and returns 500 on unhandled errors, preventing silent connection hangs.
- **Test DRY refactoring**: 22 test files migrated to shared helpers from `test/helpers/warpGraphTestUtils.js` (`createMockPersistence`, `createMockLogger`, `createMockClock`, `createGitRepo`, `addNodeToState`, `addEdgeToState`, `setupGraphState`). New `test/benchmark/benchmarkUtils.js` consolidates benchmark utilities (`TestClock`, `median`, `forceGC`, `logEnvironment`, `randomHex`, `runBenchmark`). Net reduction of ~400 lines across test files.

### Tests

- Added `GraphPersistencePort.test.js` — validates prototype mixin composition, collision detection, and focused port coverage
- Updated `CryptoPort.test.js` for async `hash()`/`hmac()` semantics
- Suite total: 2837 tests across 132 files

## [10.0.0] — BULKHEAD

### Added

#### BULKHEAD — Hexagonal Architecture Hardening (v10.0.0)

Architectural hardening milestone that eliminates all hexagonal boundary violations — domain code no longer imports from Node.js built-ins or concrete infrastructure adapters. This unblocks multi-runtime publishing (JSR/Deno/Bun).

- **Port injection for codec** (`BK/WIRE/2`): All domain services now accept `codec` via dependency injection instead of importing `CborCodec` directly. Domain-local `defaultCodec.js` provides a fallback using `cbor-x` directly. Pattern: `this._codec = codec || defaultCodec`.
- **Port injection for crypto** (`BK/WIRE/1`): All domain services now accept `crypto` via `CryptoPort` instead of importing `node:crypto`. Graceful degradation: `computeChecksum()` and `computeStateHashV5()` return `null` when no crypto adapter is provided.
- **Hex boundary violations eliminated** (`BK/WIRE/3`): Zero imports from `node:crypto`, `node:http`, `node:module`, `node:path`, `node:url`, or `perf_hooks` in `src/domain/`. All infrastructure access goes through injected ports.
- **Consolidated clock adapter** (`BK/DRY/2`): Merged `PerformanceClockAdapter` and `GlobalClockAdapter` into single `ClockAdapter` with constructor DI and factory statics (`ClockAdapter.node()`, `ClockAdapter.global()`). Old adapter files are now re-export shims marked `@deprecated`.
- **Five focused persistence ports** (`BK/SRP/4`): Split `GraphPersistencePort` (14+ methods) into `CommitPort`, `BlobPort`, `TreePort`, `RefPort`, and `ConfigPort`. `GraphPersistencePort` remains as backward-compatible composite. Domain services document their minimal port surface via JSDoc.
- **`CodecPort` interface** (`BK/PORT/1`): New abstract port for encode/decode operations.
- **`CryptoPort` interface** (`BK/PORT/2`): New abstract port for hash/HMAC operations.
- **`HttpServerPort` interface** (`BK/PORT/3`): New abstract port for HTTP server operations.
- **`NodeCryptoAdapter`**: Infrastructure adapter implementing `CryptoPort` using `node:crypto`.
- **`NodeHttpAdapter`**: Infrastructure adapter implementing `HttpServerPort` using `node:http`.
- **`defaultCodec.js`**: Domain-local CBOR codec using `cbor-x` directly (no infrastructure import).
- **`defaultClock.js`**: Domain-local clock using `globalThis.performance`.
- **`nullLogger.js`**: Domain-local no-op `LoggerPort` for silent defaults.
- **Domain service decomposition** (`BK/SRP/1-3`): `WarpMessageCodec` split into focused sub-codecs (`AnchorMessageCodec`, `CheckpointMessageCodec`, `PatchMessageCodec`, `MessageCodecInternal`, `MessageSchemaDetector`). `CommitDagTraversalService` split into `DagTraversal`, `DagTopology`, `DagPathFinding`. `HttpSyncServer` extracted from `SyncProtocol`.
- **`KeyCodec`** (`BK/SRP/2`): Extracted key encoding/decoding from `JoinReducer` into standalone service.
- **Error hierarchy** (`BK/ERR/1`): All domain errors now extend `WarpError` base class. New `WriterError` for writer-specific failures.

### Tests

- Added port contract tests: `CodecPort.test.js`, `CryptoPort.test.js`, `HttpServerPort.test.js`, `CommitPort.test.js`, `BlobPort.test.js`, `TreePort.test.js`, `RefPort.test.js`, `ConfigPort.test.js`
- Added `WarpError.test.js`, `WriterError.test.js`, `KeyCodec.test.js`, `HttpSyncServer.test.js`
- Added shared ASCII renderer test: `ascii-shared.test.js`
- Updated all existing test files to inject `NodeCryptoAdapter` where crypto is needed
- Suite total: 2725 tests across 126 files

## [9.0.0] — ECHO

### Added

#### ECHO — Observer Geometry (v9.0.0)

Implements [Paper IV](https://doi.org/10.5281/zenodo.18038297) (Echo and the WARP Core) from the AION Foundations Series: observer-scoped views, temporal queries, and translation cost estimation.

- **Observer-scoped views** (`EC/VIEW/1`): New `graph.observer(name, config)` returns a read-only `ObserverView` projecting the materialized graph through an observer lens. Config accepts `match` (glob pattern for visible nodes), `expose` (property key whitelist), and `redact` (property key blacklist — takes precedence over expose). The view supports the full query/traverse API: `hasNode()`, `getNodes()`, `getNodeProps()`, `getEdges()`, `query()`, and `traverse.*` (BFS, DFS, shortestPath). Edges are only visible when both endpoints pass the match filter. Requires materialized state.
- **Temporal query operators** (`EC/TEMPORAL/1`): New `graph.temporal.always(nodeId, predicate, { since })` and `graph.temporal.eventually(nodeId, predicate, { since })` implement CTL\*-style temporal logic over patch history. Both operators replay patches incrementally, extracting node snapshots at each tick boundary and evaluating the predicate. `always` returns true only if the predicate held at every tick where the node existed. `eventually` short-circuits on the first true tick. The `since` option filters by Lamport timestamp. Predicates receive `{ id, exists, props }` with unwrapped property values.
- **Translation cost estimation** (`EC/COST/1`): New `graph.translationCost(configA, configB)` computes the directed MDL (Minimum Description Length) cost of translating observer A's view into observer B's view. Returns `{ cost, breakdown: { nodeLoss, edgeLoss, propLoss } }` normalized to [0, 1]. Weights: node loss 50%, edge loss 30%, property loss 20%. Identical views produce cost 0; completely disjoint views produce cost 1. The cost is asymmetric: `cost(A→B) ≠ cost(B→A)` in general.

#### Visualization M2 — History, Path, Materialize Renderers (v7.8.1)

- **`git warp --view history`**: Patch timeline renderer with operation summaries, pagination, and node filtering. Shows per-patch operation counts (nodes added/removed, edges added/removed, properties set) with color-coded indicators.
- **`git warp --view path`**: Visual path diagram between two nodes with arrow connectors and edge labels. Supports line-wrapping for long paths and displays hop count.
- **`git warp --view materialize`**: Progress dashboard showing per-writer patch contribution bars, node/edge/property statistics with scaled bar charts, and checkpoint creation status.
- **`summarizeOps` export**: New public function from `history.js` for computing operation type counts from patch ops arrays.
- **`graph.getPropertyCount()`**: New public method on `WarpGraph` returning the number of property entries in materialized state, replacing direct `_cachedState` access in the CLI.
- **Enriched `handleMaterialize` payload**: CLI now populates `writers` (per-writer patch counts), `properties`, and `patchCount` fields for the view renderer.
- **Enriched `handleHistory` payload**: CLI now includes `opSummary` in history entries for real operation summaries instead of `(empty)` fallbacks.

### Documentation

- **GUIDE.md comprehensive rewrite**: Restructured from concept-first reference manual to progressive-disclosure user guide. Quick Start with full working example now at the top. New sections: Writing Data (Writer API, PatchSession, edge properties, onDeleteWithData), Reading Data (all query methods), Graph Traversals (BFS, DFS, shortest path, connected component), Forks, Wormholes, Provenance, Slice Materialization, GC, Bitmap Indexes, Sync Protocol, CLI, Git Hooks. Internal CRDT details moved from user-facing examples to 8 appendixes (Conflict Resolution Internals, Git Ref Layout, Patch Format, Error Code Reference, Tick Receipts, Sync Protocol, Garbage Collection, Bitmap Indexes). Scrubbed raw `WarpStateV5` shapes from user-facing sections; all examples now use the public API (`hasNode`, `getNodeProps`, etc.).
- **JSDoc hygiene pass**: Added or fixed JSDoc across 8 source files:
  - `MigrationService.js`: Added full JSDoc to exported `migrateV4toV5` function; fixed ESLint `no-unnecessary-boolean-literal-compare` errors.
  - `BoundaryTransitionRecord.js`: Added `@param`/`@returns` to `validateBTRStructure`, `verifyHmac`, `verifyReplayHash` (previously bare `@private`).
  - `WormholeService.js`: Added full JSDoc to `collectPatchRange` helper.
  - `LogicalTraversal.js`: Added class-level JSDoc block.
  - `HookInstaller.js`: Added JSDoc to `extractVersion` and 5 module-level helpers; added `@private` to 9 class methods; fixed incomplete `getHookStatus` return type (added `foreign?`, made `current` optional).
  - `GlobalClockAdapter.js`, `PerformanceClockAdapter.js`: Added `@extends ClockPort` to class JSDoc.

### Tests

- Added `test/unit/domain/services/ObserverView.test.js` (23 tests) — node visibility, property filtering, edge visibility, query/traverse through observer
- Added `test/unit/domain/services/TemporalQuery.test.js` (23 tests) — always/eventually operators, acceptance criteria, multi-writer scenarios
- Added `test/unit/domain/services/TranslationCost.test.js` (16 tests) — identical/disjoint/subset configs, property redaction, edge loss, normalization
- Total new tests: 62. Suite total: 2410 tests across 106 files.

### TypeScript

- Added `ObserverConfig`, `ObserverView`, `TemporalQuery`, `TranslationCostBreakdown`, `TranslationCostResult` type declarations
- Added `observer()`, `translationCost()`, and `temporal` getter to `WarpGraph` class

## [8.0.0] — HOLOGRAM

### Breaking Changes

- **`patchesFor()` is now async**: `patchesFor(entityId)` now uses `_ensureFreshState()` like other query methods, so it auto-materializes when `autoMaterialize` is enabled. The return type changed from `string[]` to `Promise<string[]>` — all call sites must be `await`ed.

### Added

#### HOLOGRAM — Provenance & Holography (v8.0.0)

Implements [Paper III](https://doi.org/10.5281/zenodo.17963669) (Computational Holography & Provenance Payloads) and [Paper IV](https://doi.org/10.5281/zenodo.18038297) (Rulial Distance & Observer Geometry) from the AION Foundations Series: provenance payloads, slicing, wormholes, BTRs, and prefix forks.

- **Patch I/O declarations** (`HG/IO/1`): Patches now carry optional `reads` and `writes` string arrays for provenance tracking. Auto-populated during `commitPatch()` by inspecting ops: `NodeAdd(X)` writes X; `NodeRemove(X)` reads X; `EdgeAdd(A→B)` reads A, reads B, writes edge key; `EdgeRemove(A→B)` reads edge key; `PropSet(X, key)` reads and writes X. Backward compatible — legacy patches without fields load correctly.
- **Provenance index** (`HG/IO/2`): New `ProvenanceIndex` class maps node/edge IDs to contributing patch SHAs. New `graph.patchesFor(entityId)` returns all patches that affected an entity. Index built during materialization, persisted in checkpoints, updated incrementally on commit.
- **ProvenancePayload class** (`HG/PROV/1`): New `ProvenancePayload` class implements the boundary encoding `(U_0, P)` from Paper III as a first-class type with monoid operations. Constructor accepts ordered patch sequence. `concat(other)` for monoid composition. `static identity()` for empty payload. `replay(initialState?)` for deterministic materialization. Immutable after construction. Monoid laws verified. Additional utilities: `at()`, `slice()`, `toJSON()`, `fromJSON()`, and `Symbol.iterator`.
- **Slice materialization** (`HG/SLICE/1`): New `graph.materializeSlice(nodeId)` computes backward causal cone and materializes only patches that contributed to the target node. Uses BFS over ProvenanceIndex, topologically sorts patches by Lamport timestamp, replays via ProvenancePayload. Returns `{ state, patchCount, receipts? }`.
- **Wormhole compression** (`HG/WORM/1`): New `graph.createWormhole(fromSha, toSha)` compresses a range of patches into a single wormhole edge. Wormhole contains sub-payload (ProvenancePayload) for replay. `composeWormholes(first, second)` for monoid composition. `replayWormhole()` for materialization. New `WormholeError` class with typed error codes.
- **Boundary Transition Records** (`HG/BTR/1`): New BTR packaging format binds `(h_in, h_out, U_0, P, t, kappa)` for tamper-evident exchange. `createBTR(initialState, payload, { key })` creates signed records. `verifyBTR(btr, key)` validates HMAC and optional replay. CBOR serialization via `serializeBTR()`/`deserializeBTR()`.
- **graph.fork() API** (`HG/FORK/1`): New `graph.fork({ from, at, forkName?, forkWriterId? })` creates a forked graph at a specific point in a writer's chain. Fork shares history up to `at` commit (Git content-addressed dedup). Fork gets a new writer ID and operates independently. Mutual isolation verified. New `ForkError` class with typed error codes.

### Fixed

- **`materializeSlice` duplicate replay**: Fixed bug where `payload.replay()` was always called even when `collectReceipts` was true, causing double materialization. Now branches cleanly: uses `reduceV5()` directly when collecting receipts, `ProvenancePayload.replay()` otherwise.
- **`materializeSlice` double I/O optimization**: `_computeBackwardCone()` now returns `Map<sha, patch>` with already-loaded patches instead of `Set<sha>`, eliminating a second round of patch loading during slice materialization.
- **Fork parameter validation error codes**: Changed error codes from `E_FORK_WRITER_NOT_FOUND`/`E_FORK_PATCH_NOT_FOUND` to `E_FORK_INVALID_ARGS` for missing/invalid `from` and `at` parameters. These codes now properly distinguish between "missing argument" vs "entity not found after lookup".
- **Fork writer ID validation error code**: Changed error code from `E_FORK_NAME_INVALID` to `E_FORK_WRITER_ID_INVALID` when `forkWriterId` validation fails.
- **Fork name collision prevention**: Auto-generated fork names now include a 4-character random suffix (e.g., `graph-fork-1234567890-abcd`) to prevent collisions when two `fork()` calls happen within the same millisecond.
- **Consolidated full-state serialization**: `StateSerializerV5.serializeFullStateV5` and `deserializeFullStateV5` now delegate to `CheckpointSerializerV5`, ensuring BTR and Checkpoint use the same canonical format. Eliminates wire-format incompatibility between the two serializers.
- **`ProvenanceIndex` missing entries guard**: `deserialize()` and `fromJSON()` now throw `"Missing or invalid ProvenanceIndex entries"` if the entries field is undefined or not an array, instead of failing with cryptic iteration errors.
- **`ProvenanceIndex` deterministic iteration**: `[Symbol.iterator]` now uses `#sortedEntries()` to yield entities in deterministic sorted order, matching `toJSON()` and `serialize()` behavior.
- **`deserializeWormhole` structural validation**: Now validates JSON structure before constructing the wormhole, providing clear error messages for missing/invalid fields instead of cryptic failures deep in `ProvenancePayload.fromJSON`.
- **`patchesFor` auto-materialize alignment**: Now uses `_ensureFreshState()` for consistency with other query methods (see Breaking Changes above).
- **Remove misleading `Object.freeze` from `PatchBuilderV2`**: The `reads` and `writes` getters no longer call `Object.freeze()` on the returned Set since it doesn't prevent Set mutations anyway. The defensive copy is the real protection.
- **Error surfacing in `_loadPatchBySha`**: Errors during patch loading are now properly thrown instead of being swallowed, improving debuggability when patches fail to load.
- **Fresh state guard in `materializeSlice`**: Now ensures fresh state before accessing the provenance index, preventing stale index reads after writes.
- **Dirty state guard in `patchesFor`**: Added state guard to `patchesFor()` to throw `E_STALE_STATE` when cached state is dirty and `autoMaterialize` is off.
- **HMAC key validation in BTR**: `createBTR()` now validates that the HMAC key is provided and non-empty, throwing early on misconfiguration.
- **`ForkError` constructor null-safety**: Constructor now coalesces `options` before reading properties, so `new ForkError(msg, null)` no longer throws `TypeError`.
- **`deserializeFullStateV5` null buffer guard**: Now returns `createEmptyStateV5()` when buffer is null or undefined, instead of crashing inside `decode()`.
- **`deserializeFullStateV5` null-safe ORSet fields**: `nodeAlive` and `edgeAlive` now fall back to `{}` when missing from the decoded object, preventing `TypeError` in `orsetDeserialize()`.
- **Negative index support in `ProvenancePayload.at()`**: Negative indices now work correctly (e.g., `payload.at(-1)` returns the last patch), matching JavaScript array semantics.
- **Defensive copies from `PatchBuilderV2` getters**: The `reads` and `writes` getters now return frozen copies instead of the live internal Sets, preventing external mutation.
- **Forward `provenanceIndex` in `CheckpointService.create()`**: The `create()` wrapper now forwards the optional `provenanceIndex` parameter to `createV5()`, preventing silent data loss when using the convenience API.
- **Strip `writerId` from wormhole patches**: `createWormhole()` now strips the extraneous `writerId` field from patches before constructing `ProvenancePayload`, matching the documented `PatchEntry` type contract and reducing serialization size.
- **`ProvenanceIndex.fromJSON` defensive fallback**: Now passes `json.entries || []` to `#buildIndex()` so missing or undefined entries fall back to an empty array, consistent with `deserialize()` behavior.
- **`deserializeFullStateV5` version validation**: Now distinguishes null/undefined input (returns empty state) from version mismatch (throws `Error` with actual version). Serialized state now includes `version: 'full-v5'` for forward compatibility detection. Pre-versioned checkpoints remain loadable for backward compatibility.

### Refactored

- **Deduplicate `createEmptyStateV5`**: `CheckpointSerializerV5` now imports `createEmptyStateV5` from `JoinReducer.js` instead of reimplementing it locally.
- **`_computeBackwardCone` BFS optimization**: Replaced `queue.shift()` (O(n) per pop) with an index pointer for O(1) dequeue, avoiding quadratic behavior on large causal cones.
- **Extract `_onPatchCommitted` helper**: Consolidated the duplicated `onCommitSuccess` callback (from `createPatch()`, `writer()`, and `createWriter()`) into a single `_onPatchCommitted(writerId, opts)` method. Any future changes to post-commit behavior now happen in one place.
- **`ProvenanceIndex` DRY refactor**: Extracted common patterns in `ProvenanceIndex` to reduce duplication; added defensive copy on `getPatchesFor()` return value to prevent external mutation.
- **DRY up patch construction in `PatchBuilderV2`**: Have `commit()` use `createPatchV2()` for patch construction, consolidating the conditional reads/writes inclusion logic in one place.
- **Consolidate `REQUIRED_FIELDS` in `BoundaryTransitionRecord`**: Use the module-level constant in `deserializeBTR()` instead of a local duplicate.

### Documentation

- **Provenance semantics in `PatchBuilderV2`**: Added design note explaining why `removeNode`/`removeEdge` are tracked as reads (observed-dot dependencies) rather than writes (new data creation).
- **`loadCheckpoint` return type**: Updated JSDoc to include the optional `provenanceIndex` field in the documented return shape.
- **Updated `errors/index.js` module JSDoc**: Comment now correctly describes "domain operations" instead of stale "bitmap index operations".

### Tests

- Added provenance tracking tests to `PatchBuilderV2.test.js` (+20 tests)
- Added `test/unit/domain/services/ProvenancePayload.test.js` (49 tests) — monoid laws, replay verification, fuzz tests
- Added `test/unit/domain/services/ProvenanceIndex.test.js` (38 tests) — index construction, queries, serialization
- Added `test/unit/domain/services/WormholeService.test.js` (17 tests) — compression, composition, replay
- Added `test/unit/domain/services/BoundaryTransitionRecord.test.js` (42 tests) — creation, verification, tamper detection
- Added `test/unit/domain/WarpGraph.fork.test.js` (20 tests) — fork creation, isolation, edge cases
- Added `test/unit/domain/WarpGraph.patchesFor.test.js` (13 tests) — provenance queries
- Added `test/unit/domain/WarpGraph.materializeSlice.test.js` (19 tests) — causal cones, slice correctness
- Added `WormholeError` to index exports test coverage
- Added `test/unit/domain/errors/ForkError.test.js` (4 tests) — constructor null-safety, defaults
- Strengthened `CheckpointSerializerV5.test.js` (+6 tests) — edgeBirthEvent round-trip, legacy bare-lamport format, version mismatch error, edgeBirthEvent assertions on null/undefined/missing-field paths
- **Test quality improvements**:
  - Made `ProvenanceIndex` stress test deterministic by removing wall-clock timing assertion (performance testing belongs in benchmarks)
  - Deduplicated `createMockPersistence` helper in `PatchBuilderV2.test.js`
  - Consolidated doubled async assertions in `WarpGraph.fork.test.js` to avoid calling `graph.fork()` twice per test
  - Consolidated doubled async assertions in `WormholeService.test.js` (5 instances)
  - Created `test/helpers/warpGraphTestUtils.js` with shared utilities (OID generators, mock persistence, V2 operation helpers, patch factories) designed for parallel-safe execution
  - Refactored `patchesFor`, `materializeSlice`, `BoundaryTransitionRecord`, and `ProvenancePayload` tests to use shared utilities, removing ~250 lines of duplication
  - Fixed non-deterministic dates in test helpers — `createMockPatchWithIO` and `createMockPatch` now use fixed date `'2026-01-01T00:00:00.000Z'` instead of `new Date().toISOString()`
  - Fixed inconsistent SHA format in `createSamplePatches()` — now uses `generateOidFromNumber()` for 40-character OIDs instead of 8-character strings
  - Refactored `WormholeService.test.js` to use shared utilities from `warpGraphTestUtils.js`, eliminating ~100 lines of duplicated helpers
  - Converted 5 error tests in `WormholeService.test.js` from try/catch + `expect.fail()` to idiomatic `expect().rejects.toMatchObject()` pattern

### TypeScript

- **`ProvenanceIndex` type declarations**: Updated `index.d.ts` to match the runtime API:
  - Changed `toJSON()` return type to `{ version: number; entries: Array<[string, string[]]> }`
  - Changed `fromJSON()` parameter type to match
  - Changed `addPatch()` return type from `void` to `this`
  - Added missing methods: `static empty()`, `has()`, `entities()`, `clear()`, `merge()`, `serialize()`, `static deserialize()`, and `[Symbol.iterator]()`

## [7.8.0] - 2025-02-06

### Added

- **Visualization system** - New `--view` flag for visual ASCII output
  - `git warp --view info` - Graph overview with writer timelines and box-framed summaries
  - `git warp --view check` - Health dashboard with progress bars and status indicators
- Visualization module scaffold (`src/visualization/`) with ASCII renderers and utilities
- Snapshot tests for ASCII renderer output stability
- Dependencies: chalk, boxen, cli-table3, figures, string-width, wrap-ansi

## [7.7.1] — Documentation & Hardening

### Documentation

- **Comprehensive JSDoc pass**: Added or enhanced JSDoc documentation across the entire codebase.
  - **WarpGraph.js**: Added JSDoc to 3 helper functions, added `@throws` to ~15 async methods, added `@deprecated` to `createWriter()`, improved return types, enhanced `query()` with examples.
  - **JoinReducer.js**: Documented 19 functions including `applyOpV2`, outcome helpers, `join`, `joinStates`, `reduceV5`, `cloneStateV5`.
  - **PatchBuilderV2.js**: Enhanced all public methods with `@throws`, examples, and fluent return type documentation.
  - **QueryBuilder.js**: Added 17 helper function docs, 8 class method docs, new type definitions.
  - **LogicalTraversal.js**: Documented helper functions and standardized traversal method documentation.
  - **CRDT primitives**: Added module-level documentation explaining semilattice properties, add-wins semantics, GC safety invariants, EventId comparison logic.
  - **Services**: Documented `StreamingBitmapIndexBuilder`, `CommitDagTraversalService`, `IndexRebuildService`, `SyncProtocol` with comprehensive `@throws` and parameter docs.
  - **Infrastructure**: `GitGraphAdapter` module-level docs, retry strategy; `CborCodec` canonical encoding docs.
  - **Utilities & Errors**: `roaring.js`, `TickReceipt.js`, `QueryError`, `SyncError` with error code tables and examples.

### Fixed

- **StreamingBitmapIndexBuilder checksum compatibility**: Use `canonicalStringify` for deterministic checksums; bump `SHARD_VERSION` to 2 for reader compatibility; cache `RoaringBitmap32` constructor for performance.
- **GitGraphAdapter robustness**: Fail fast when `plumbing` is missing; include `stderr` in transient error detection; preserve empty-string config values; harden exit-code detection in `isAncestor` and `configGet`.
- **JoinReducer validation**: Enforce exactly 4 segments in `decodeEdgePropKey` (no silent truncation on malformed keys).
- **StateDiff edge visibility**: Filter edges by endpoint visibility — edges with tombstoned endpoints are now treated as invisible. Use precomputed node sets for O(1) lookups.
- **WarpGraph watch polling**: Add `pollInFlight` guard to prevent overlapping async poll cycles causing state mismatches.
- **WarpGraph subscriber notifications**: Skip notifying non-replay subscribers when diff is empty.
- **CborCodec**: Validate Map keys are strings; fix RFC 7049 doc to clarify we use JS lexicographic sort, not canonical CBOR.
- **SyncProtocol**: Use typed error code `E_SYNC_DIVERGENCE` for divergence detection instead of fragile string matching.
- **IndexRebuildService**: Enforce `rebuildRef` requirement when `autoRebuild` is true.
- **roaring.js**: Use Symbol sentinel to distinguish "not checked" from "indeterminate" availability.

### Refactoring

- **Centralized `canonicalStringify`**: New `src/domain/utils/canonicalStringify.js` shared by `BitmapIndexBuilder`, `BitmapIndexReader`, and `StreamingBitmapIndexBuilder` to prevent checksum algorithm drift.
- **Shared `SHARD_VERSION`**: Extracted to `src/domain/utils/shardVersion.js` to prevent version drift between `BitmapIndexBuilder` and `StreamingBitmapIndexBuilder`.
- **GitGraphAdapter `getExitCode`**: Extracted standalone helper function for consistent exit code extraction across `refExists`, `readRef`, `nodeExists`, and `_isConfigKeyNotFound`.
- **WarpGraph `watch()` pattern matching**: Pre-compile regex pattern once instead of on every `matchesPattern()` call for improved performance.
- **`canonicalStringify` JSON semantics**: Updated to match `JSON.stringify` behavior — top-level `undefined` returns `"null"`, array elements that are `undefined`/`function`/`symbol` become `"null"`, object properties with such values are omitted.

### Types

- **index.d.ts**: Added `LoadOptions` interface for `IndexRebuildService.load()` with `strict`, `currentFrontier`, `autoRebuild`, and `rebuildRef` options.
- **index.d.ts**: Added `configGet(key: string): Promise<string | null>` and `configSet(key: string, value: string): Promise<void>` to `GitGraphAdapter` class.

### Tests

- Bug fixes verified by existing test suite (2,094 tests pass).
- Additional coverage for edge visibility filtering, CborCodec validation, and watch polling guards.

## [7.7.0] — PULSE

### Added

#### PULSE — Subscriptions & Reactivity (v7.7.0)

- **State diff engine** (`PL/DIFF/1`): New `diffStates(before, after)` function computes deterministic diff between two `WarpStateV5` materialized states. Returns `{ nodes: { added, removed }, edges: { added, removed }, props: { set, removed } }`. Handles null `before` (initial state). O(N) single-pass comparison. Deterministic output ordering (sorted keys/IDs). Used by subscription system to notify handlers of graph changes. Includes `isEmptyDiff()` and `createEmptyDiff()` utilities.
- **Subscription API** (`PL/SUB/1`): New `graph.subscribe({ onChange, onError? })` returns `{ unsubscribe() }`. After `materialize()`, if state changed since last materialize, computes diff and calls `onChange(diff)` for all subscribers. Errors in handlers are isolated — caught and forwarded to `onError` if provided. Multiple subscribers supported. Unsubscribe stops future notifications.
- **Optional initial replay** (`PL/SUB/2`): New `replay` option for `graph.subscribe({ onChange, replay: true })`. When set, immediately fires `onChange` with a diff from empty state to current state. If cached state is not yet available (no prior `materialize()`), replay is deferred until the first `materialize()` call. Enables subscribers to bootstrap with current graph state without missing data.
- **Pattern-based watch** (`PL/WATCH/1`): New `graph.watch(pattern, { onChange, onError? })` returns `{ unsubscribe() }`. Like `subscribe()` but filters changes to only those matching the glob pattern. Filters apply to node IDs in `nodes.added`/`nodes.removed`, edge endpoints (`from`/`to`), and property `nodeId`. Uses same glob syntax as `query().match()` (e.g., `'user:*'`, `'order:123'`, `'*'`). Handler not called if all changes are filtered out. Reuses subscription infrastructure.
- **Polling integration** (`PL/WATCH/2`): New `poll` option for `graph.watch(pattern, { onChange, poll: 5000 })`. When set, periodically calls `hasFrontierChanged()` and auto-materializes if the frontier has changed (e.g., remote writes detected). Minimum poll interval is 1000ms. The interval is automatically cleaned up on `unsubscribe()`. Errors during polling are forwarded to `onError` if provided.

### Tests

- Added `test/unit/domain/services/StateDiff.test.js` (27 tests) — node/edge/prop diffs, null before, identical states, determinism
- Added `test/unit/domain/WarpGraph.subscribe.test.js` (28 tests) — subscribe/unsubscribe, onChange after materialize, error isolation, multiple subscribers, replay option
- Added `test/unit/domain/WarpGraph.watch.test.js` (41 tests) — pattern filtering for nodes/edges/props, glob patterns, unsubscribe, error handling, polling integration with frontier change detection

## [7.6.0] — LIGHTHOUSE

### Added

#### LIGHTHOUSE — Observability (v7.6.0)

- **`graph.status()` API** (`LH/STATUS/1`): New async method returns a lightweight operational health snapshot: `{ cachedState: 'fresh' | 'stale' | 'none', patchesSinceCheckpoint, tombstoneRatio, writers, frontier }`. O(writers) cost — does NOT trigger materialization. `cachedState` reflects dirty flag and frontier change detection.
- **Structured operation timing** (`LH/TIMING/1`): Core operations (`materialize()`, `syncWith()`, `createCheckpoint()`, `runGC()`) now emit structured timing logs via `LoggerPort` at info level. Format: `[warp] materialize completed in 142ms (23 patches)`. Uses injected `ClockPort` for testable timing. New `clock` option on `WarpGraph.open()` (defaults to `PerformanceClockAdapter`). Failed operations log timing with error context.
- **CLI status enhancement** (`LH/CLI/1`): `git warp check` now surfaces full `graph.status()` output. Human mode: color-coded staleness (green/yellow/red) with patch count, tombstone ratio, and writer count. JSON mode: raw `status` object included in check payload.
- **Tick receipt data structure** (`LH/RECEIPTS/1`): New `TickReceipt` immutable type: `{ patchSha, writer, lamport, ops: [{ op, target, result, reason? }] }`. Deep-frozen after creation. Canonical JSON serialization with deterministic key ordering. Exported from package root: `createTickReceipt`, `tickReceiptCanonicalJson`, `TICK_RECEIPT_OP_TYPES`, `TICK_RECEIPT_RESULT_TYPES`. TypeScript declarations added to `index.d.ts`.
- **Tick receipt emission during materialization** (`LH/RECEIPTS/2`): New `materialize({ receipts: true })` returns `{ state, receipts }` with per-patch decision records. Each receipt records per-op outcomes: `applied`, `superseded` (with LWW winner reason), or `redundant`. **Zero-cost invariant**: when `receipts` is false/omitted (default), strictly zero overhead — no arrays allocated, no strings constructed on the hot path. Return type unchanged (just `state`). OR-Set decisions: NodeAdd/EdgeAdd track new-dot vs re-add. NodeTombstone/EdgeTombstone track effective vs already-gone. PropSet decisions: LWW comparison with reason string showing winner info.

### Fixed

- **`status()` false staleness after eager commits**: `_lastFrontier` is now updated in all three `onCommitSuccess` callbacks and after `applySyncResponse()`, so `status()` correctly reports `'fresh'` instead of `'stale'` after local writes and sync operations.
- **Receipt forward-compatibility**: Unknown/future op types in the receipt-enabled materialization path are now silently skipped instead of throwing a validation error. The op is still applied to state; it just doesn't appear in the receipt.
- **Duplicate tombstone ratio in CLI**: `git warp check` no longer prints tombstone ratio twice when `graph.status()` is available.
- **`EmptyGraph` branding in WALKTHROUGH.md**: Replaced all remaining occurrences with `git-warp`/`Git Warp`.
- **`Empty Graph Container` in Dockerfile**: Updated to `Git Warp Container`.

### Tests

- Added `test/unit/domain/WarpGraph.status.test.js` (25 tests) — status() field correctness, no-materialize guarantee, frontier freshness after eager commits and sync
- Added `test/unit/domain/WarpGraph.timing.test.js` (15 tests) — timing logs for all 4 operations, clock injection
- Added `test/unit/domain/WarpGraph.receipts.test.js` (19 tests) — receipt emission, backward compatibility, zero-cost
- Added `test/unit/domain/types/TickReceipt.test.js` (44 tests) — construction, immutability, validation, canonical JSON
- Added `test/unit/domain/services/JoinReducer.receipts.test.js` (31 tests) — per-op outcome correctness, unknown op forward-compatibility
- Total new tests: 134. Suite total: 1998 tests across 91 files.

## [7.5.0] — COMPASS

### Added

#### COMPASS — Advanced Query Language (v7.5.0)

- **Object shorthand in `where()`** (`CP/WHERE/1`): `where({ role: 'admin' })` filters nodes by property equality. Multiple properties = AND semantics. Object and function forms can be mixed via chaining. Only primitive values (string, number, boolean, null) are accepted — non-primitive values (objects, arrays, functions) throw `E_QUERY_WHERE_VALUE_TYPE` since cloned property snapshots would never `===` match.
- **Multi-hop traversal** (`CP/MULTIHOP/1`): `outgoing(label, { depth: [1, 3] })` traverses 1–3 hops in a single call. `depth: 2` shorthand for exactly 2 hops. `depth: [0, N]` includes the start set (self-inclusion at depth 0). Default `[1, 1]` preserves existing single-hop behavior. Cycle-safe with deterministic ordering. Depth values must be non-negative integers with min ≤ max.
- **Aggregation** (`CP/AGG/1`): `aggregate({ count: true, sum: 'props.total' })` computes count/sum/avg/min/max over matched nodes without materializing the full result set. Terminal operation — calling `select()`, `outgoing()`, or `incoming()` after `aggregate()` throws. Non-numeric values silently skipped. Spec fields are validated: `sum`/`avg`/`min`/`max` must be strings, `count` must be boolean.

### Fixed

- **`aggregate()` spec validation**: Passing non-string paths (e.g. `sum: true`) or non-boolean count (e.g. `count: 'yes'`) now throws `QueryError` with code `E_QUERY_AGGREGATE_TYPE` instead of a late `TypeError`.
- **`Math.min/max` stack overflow**: Replaced `Math.min(...values)` / `Math.max(...values)` in aggregation with `.reduce()` to avoid `RangeError` on arrays with >65K elements.
- **`normalizeDepth` validation**: Negative, non-integer, and min>max depth values now throw `QueryError` (`E_QUERY_DEPTH_TYPE` or `E_QUERY_DEPTH_RANGE`) instead of producing undefined behavior.
- **`applyMultiHop` depth-0 inclusion**: `depth: [0, N]` now correctly includes the start set in results. Previously, nodes at hop 0 were silently dropped.
- **`where()` primitive enforcement**: Object shorthand values are validated as primitives. Non-primitive values (objects, arrays, functions) throw `QueryError` with code `E_QUERY_WHERE_VALUE_TYPE`.
- **ROADMAP.md fenced code block**: Added `text` language identifier to the Task DAG code fence (fixes markdownlint MD040).

## [7.0.0]

### Added

- **git-warp CLI** - canonical `git warp` entrypoint (shim + PATH install)
- **Installer scripts** - `scripts/install-git-warp.sh` and `scripts/uninstall-git-warp.sh`
- **Docker bats CLI test** coverage for `git warp` commands
- **Pre-push hook** - runs lint, unit tests, benchmarks, and Docker bats CLI suite
- **`graph.serve()`** - one-line HTTP sync transport for multi-writer graphs
- **`graph.syncWith()`** - sync with HTTP peer or direct graph instance
- **`graph.getWriterPatches(writerId)`** - public API for writer patch history

#### AUTOPILOT — Kill the Materialize Tax

- **Auto-invalidation** (`AP/INVAL/1-3`): `_stateDirty` flag tracks staleness. Local commits via `createPatch()`, `writer.commitPatch()`, and `PatchSession.commit()` eagerly apply patches to cached state — no stale reads after writes.
- **Auto-materialize** (`AP/LAZY/1-2`): `autoMaterialize: boolean` option on `WarpGraph.open()`. When enabled, query methods (`hasNode`, `getNodeProps`, `neighbors`, `getNodes`, `getEdges`, `query().run()`, `traverse.*`) auto-materialize instead of throwing.
- **Auto-checkpointing** (`AP/CKPT/1-3`): `checkpointPolicy: { every: N }` option on `WarpGraph.open()`. After `materialize()` processes N+ patches, a checkpoint is created automatically. Failures are swallowed — never breaks materialize.
- **Post-merge hook** (`AP/HOOK/1-2`): `post-merge` Git hook detects warp ref changes after `git pull` and prints a warning (or auto-materializes if `warp.autoMaterialize` git config is set). Installed via `scripts/hooks/` on `npm install`.
- **`git warp materialize`** CLI command: materializes and checkpoints all graphs (or a single graph with `--graph`).
- **`git warp install-hooks`** CLI command: installs/upgrades the post-merge hook with interactive conflict resolution.
- **ROADMAP.md** with task DAG and `scripts/roadmap.js` tracking tool.

#### Error Handling

- **`QueryError` with error codes**: State guard throws now use `QueryError` with `E_NO_STATE` (no cached state) and `E_STALE_STATE` (dirty state) instead of bare `Error`.

#### GROUNDSKEEPER — Index Health & GC

- **Index staleness detection** (`GK/IDX/1-2`): Frontier metadata stored alongside bitmap indexes. `loadIndexFrontier()` and `checkStaleness()` detect when writer tips have advanced past the indexed state. Auto-rebuild option on `IndexRebuildService.load()`.
- **Tombstone garbage collection** (`GK/GC/1`): `GCPolicy` wired into post-materialize path (opt-in via `gcPolicy` option). Warns when tombstone ratio exceeds threshold.

#### WEIGHTED — Edge Properties (v7.3.0)

- **Edge property key encoding** (`WT/EPKEY/1`): `encodeEdgePropKey()`/`decodeEdgePropKey()` with `\x01` prefix for collision-free namespacing against node property keys.
- **`patch.setEdgeProperty(from, to, label, key, value)`** (`WT/OPS/1`): New PatchBuilderV2 method for setting properties on edges. Generates `PropSet` ops in the edge namespace.
- **LWW semantics for edge properties** (`WT/OPS/2`): Existing JoinReducer LWW pipeline handles edge properties transparently — no special-case logic needed.
- **`graph.getEdgeProps(from, to, label)`** (`WT/OPS/3`): New convenience method returning edge properties as a plain object. `getEdges()` now returns a `props` field on each edge.
- **Schema v3** (`WT/SCHEMA/1`): Minimal schema bump signaling edge property support. `detectSchemaVersion()` auto-detects from ops. Codec handles v2 and v3 transparently.
- **Mixed-version sync safety** (`WT/SCHEMA/2`): `assertOpsCompatible()` guard throws `E_SCHEMA_UNSUPPORTED` when v2 reader encounters edge property ops. Node-only v3 patches accepted by v2 readers. Fail fast, never silently drop data.
- **Edge property visibility gating** (`WT/VIS/1`): Edge props invisible when parent edge is tombstoned. Birth-lamport tracking ensures re-adding an edge starts with a clean slate (old props not restored).
- **`SchemaUnsupportedError`** — New error class with code `E_SCHEMA_UNSUPPORTED` for sync compatibility failures.

#### HANDSHAKE — Multi-Writer Ergonomics (v7.4.0)

- **Two-form writer API** (`HS/WRITER/1`): `graph.writer()` returns stable identity writer (resolved from git config or generated); `graph.writer(id)` returns explicit-identity writer. `createWriter()` deprecated with console warning.
- **Sync-then-materialize** (`HS/SYNC/1`): `syncWith(peer, { materialize: true })` atomically syncs and materializes, returning `{ applied, attempts, state }`.
- **Error audit** (`HS/ERR/1`): Classified all 93 throw sites across the codebase (documented in `docs/error-audit.md`).
- **Error codes with recovery hints** (`HS/ERR/2`): `E_NO_STATE` and `E_STALE_STATE` messages now include actionable recovery guidance (call `materialize()` or enable `autoMaterialize`).
- **CAS failure detection** (`HS/CAS/1`): `PatchBuilderV2.commit()` throws `WriterError` with code `WRITER_CAS_CONFLICT` and `expectedSha`/`actualSha` properties on compare-and-swap mismatch.
- **Delete guard option** (`HS/DELGUARD/1`): `onDeleteWithData: 'reject' | 'cascade' | 'warn'` option on `WarpGraph.open()` (default `'warn'`).
- **Reject and warn modes** (`HS/DELGUARD/2`): `removeNode()` throws on nodes with attached data in reject mode; logs `console.warn` in warn mode.
- **Cascade deletion** (`HS/DELGUARD/3`): Cascade mode auto-generates `EdgeRemove` ops for all connected edges before `NodeRemove`. Generated ops appear in the committed patch for auditability.

#### Query API (V7 Task 7)

- **`graph.hasNode(nodeId)`** - Check if node exists in materialized state
- **`graph.getNodeProps(nodeId)`** - Get all properties for a node (returns `Record<string, unknown>` since v13.0.0)
- **`graph.neighbors(nodeId, dir?, label?)`** - Get neighbors with direction/label filtering
- **`graph.getNodes()`** - Get all visible node IDs
- **`graph.getEdges()`** - Get all visible edges as `{from, to, label}` array

All query methods operate on `WarpStateV5` (materialized state), never commit DAG topology.

#### WARP State Index (V7 Task 6)

- **`WarpStateIndexBuilder`** - New index builder that indexes WARP logical edges from `edgeAlive` OR-Set
- **`buildWarpStateIndex(state)`** - Convenience function to build and serialize index from state
- Index built from materialized state, not Git commit parents (TECH-SPEC-V7.md compliance)

### Changed

- **ESLint hardened** to zero-tolerance: `typescript-eslint` strict type-checked rules on `src/` and `bin/`, max-complexity 10, max-lines-per-function 50, max-depth 3 (with relaxations for algorithm-heavy modules).
- **`_ensureFreshState()`** now throws `E_STALE_STATE` when cached state is dirty and `autoMaterialize` is off (previously silently returned stale data).
- **`QueryBuilder.run()`** `where`/`select` loops parallelized with `Promise.all`.
- **`StreamingBitmapIndexBuilder.registerNode()`** returns `Promise<number>` via `Promise.resolve()` for API compatibility.
- **`createCheckpoint()`** reuses cached state when fresh, guarded against recursive auto-checkpoint calls.
- **`execGitConfigValue`** in CLI uses `execFileSync` with argument array instead of shell string (prevents command injection).
- **`eslint.config.js`** uses `fileURLToPath`-based `__dirname` for broader Node.js compatibility.
- **Repo ping** now uses `git rev-parse --is-inside-work-tree` for plumbing compatibility
- **CLI imports** avoid eager `index.js` loading to suppress `url.parse` warnings from optional deps
- **v7-guards.test.js** - Added `WarpStateIndexBuilder.js` to required V7 components
- **Benchmarks** now run in non-watch mode for CI/pre-push safety
- **Docker test image** copies hooks/patches before `npm install` to support postinstall
- **Git ref reads** guard missing refs to avoid fatal `show-ref` errors in empty repos

### Documentation

- **Complete JSDoc coverage** across 21 source files
- **ROADMAP.md** — consolidated task tracking with dependency DAG
- **`docs/V7_TEST_MAPPING.md`** - Maps TECH-SPEC-V7.md Task 5 requirements to existing test files
  - Documents how existing tests cover WARP contracts (write, materialize, convergence, determinism)
  - Confirms legacy tests deleted (not skipped)
  - Provides verification commands
- Hook docs updated in README/CONTRIBUTING
- Example imports clarified for external consumers

### Tests

- Added `test/unit/domain/WarpGraph.invalidation.test.js` (11 tests) — dirty flag + eager re-materialize
- Added `test/unit/domain/WarpGraph.writerInvalidation.test.js` (10 tests) — Writer API invalidation
- Added `test/unit/domain/WarpGraph.lazyMaterialize.test.js` (46 tests) — auto-materialize guard
- Added `test/unit/domain/WarpGraph.autoCheckpoint.test.js` (14 tests) — auto-checkpoint trigger
- Added `test/unit/domain/WarpGraph.autoMaterialize.test.js` (7 tests) — option validation
- Added `test/unit/domain/WarpGraph.checkpointPolicy.test.js` (9 tests) — option validation
- Added `test/unit/domain/WarpGraph.patchCount.test.js` (7 tests) — patch counter tracking
- Added `test/unit/domain/services/HookInstaller.test.js` (29 tests) — hook install/upgrade/append/replace
- Added `test/unit/domain/WarpGraph.query.test.js` (21 tests) - Query API tests
- Added `test/unit/domain/services/WarpStateIndexBuilder.test.js` (13 tests) - WARP state index tests
- Added `test/unit/domain/WarpGraph.writerApi.test.js` (5 tests) — writer() two-form API
- Added `test/unit/domain/WarpGraph.syncMaterialize.test.js` (3 tests) — syncWith materialize option
- Added `test/unit/domain/WarpGraph.errorCodes.test.js` (27 tests) — E_NO_STATE/E_STALE_STATE codes and hints
- Added `test/unit/domain/services/PatchBuilderV2.cas.test.js` (7 tests) — CAS conflict detection
- Added `test/unit/domain/WarpGraph.deleteGuard.test.js` (6 tests) — onDeleteWithData option validation
- Added `test/unit/domain/WarpGraph.deleteGuardEnforce.test.js` (13 tests) — reject/warn/cascade enforcement
- Added `test/unit/domain/WarpGraph.cascadeDelete.test.js` (8 tests) — cascade deletion with edge cleanup
- Total test count: 1833 (85 test files)

## [6.0.0] - 2026-01-31

### Breaking Changes

#### WARP Unification Complete

- **`WarpGraph` is now the recommended API** for all new projects
- **`EmptyGraph` is now a wrapper** - Implementation moved to `EmptyGraphWrapper.js`, maintains full API compatibility
- **Schema:2 is now the default** for `WarpGraph.open()` and `openMultiWriter()`
- **Legacy EmptyGraph engine removed** - Old implementation frozen in wrapper for compatibility

### Added

#### WARP v5 (OR-Set CRDT)

- **OR-Set CRDTs** - `Dot`, `VersionVector`, `ORSet` for add-wins semantics
- **`JoinReducer`** - CRDT join operation with schema:2 support
- **`PatchBuilderV2`** - Schema:2 patch builder with dot tracking
- **`CheckpointSerializerV5`** - V5 checkpoint format with OR-Set state
- **`SyncProtocol`** - Network sync request/response with frontier comparison
- **`GCPolicy` & `GCMetrics`** - Tombstone garbage collection
- **Backfill rejection** - Graph reachability validation against checkpoint frontier

#### Migration Support

- **`migrateV4toV5()`** - Exported from package root for schema migration
- **Migration boundary validation** - Prevents opening schema:2 with unmigrated v1 history

#### API Status Documentation

- **README API Status section** - Clear guidance on recommended vs deprecated APIs
- **Migration examples** - Code samples for EmptyGraph → WarpGraph migration

### Changed

- `WarpGraph.open()` now defaults to `schema: 2`
- `EmptyGraph.openMultiWriter()` explicitly passes `schema: 2`
- `EmptyGraph` constructor shows deprecation warning (once per process)

### Removed

- `src/legacy/EmptyGraphLegacy.js` - Legacy engine code removed (wrapper preserves API)

## [4.0.0] - 2026-01-31

### Added

#### Multi-Writer Support (WARP Protocol v4)

- **`EmptyGraph.openMultiWriter()`** - New static factory for creating multi-writer graphs with deterministic convergence
- **`WarpGraph`** - Main API class for WARP multi-writer graph operations
- **`PatchBuilder`** - Fluent API for constructing graph mutations as atomic patches
  - `.addNode(nodeId)` - Add a node
  - `.removeNode(nodeId)` - Tombstone a node
  - `.addEdge(from, to, label)` - Add an edge
  - `.removeEdge(from, to, label)` - Tombstone an edge
  - `.setProperty(nodeId, key, value)` - Set a property
  - `.commit()` - Commit the patch atomically

#### State Materialization

- **`graph.materialize()`** - Reduces all patches from all writers to current state
- **`graph.materializeAt(checkpointSha)`** - Incremental materialization from checkpoint
- **`graph.discoverWriters()`** - List all writers who have contributed to the graph

#### Checkpoints

- **`CheckpointService`** - Create, load, and incrementally rebuild from checkpoints
- **`graph.createCheckpoint()`** - Snapshot current state for fast recovery
- Checkpoint format: `state.cbor`, `frontier.cbor` in Git tree

#### Coverage & Sync

- **`graph.syncCoverage()`** - Create octopus anchor ensuring all writers reachable from single ref

#### CRDT Foundation

- **`LWW` (Last-Writer-Wins)** - Register type for conflict resolution
- **`EventId`** - Total ordering tuple `(lamport, writerId, patchSha, opIndex)`
- **`Reducer`** - Deterministic fold algorithm with LWW semantics
- **`Frontier`** - Writer progress tracking `Map<writerId, lastPatchSha>`
- **`StateSerializer`** - Canonical state hashing for determinism verification

#### Infrastructure

- **`WarpMessageCodec`** - Encode/decode patch, checkpoint, and anchor commit messages with Git trailers
- **`CborCodec`** - Canonical CBOR encoding for deterministic serialization
- **`RefLayout`** - Ref path builders and validators for WARP ref structure
- **`LegacyAnchorDetector`** - Backward compatibility for v3 JSON anchors

#### GitGraphAdapter Extensions

- **`commitNodeWithTree()`** - Create commits pointing to custom trees (for patch attachments)
- **`listRefs(prefix)`** - List refs under a prefix (for writer discovery)

### Performance

- 10K patches reduce in ~100ms (50x faster than 5s requirement)
- Memory usage ~35MB for 10K patches (well under 500MB limit)
- Incremental materialization from checkpoints for O(new patches) recovery

### Documentation

- Added "Multi-Writer API (WARP v4)" section to README
- Created `docs/MULTI-WRITER-GUIDE.md` - Comprehensive user guide
- Created `docs/WARP-TECH-SPEC-ROADMAP.md` - Full protocol specification
- Created `docs/WARP-V5-HANDOFF.md` - Handoff notes for v5 implementation

### Testing

- Determinism tests: verify `reduce([A,B]) === reduce([B,A])`
- Tombstone stability tests: concurrent add/tombstone/property scenarios
- Performance benchmarks: 1K, 5K, 10K, 25K patch scaling
- v3 backward compatibility tests: legacy anchor detection
- Integration tests: real Git operations with multiple writers

## [3.0.0] - 2025-01-30

### Added

#### Managed Mode & Durability

- **`EmptyGraph.open()`** - New static factory for creating managed graphs with automatic durability guarantees
- **Anchor commits** - Automatic creation of anchor commits to prevent GC of disconnected subgraphs
- **`graph.sync(sha)`** - Manual ref synchronization for `autoSync: 'manual'` mode
- **`graph.anchor(ref, shas)`** - Power user method for explicit anchor creation

#### Batching API

- **`graph.beginBatch()`** - Start a batch for efficient bulk writes
- **`GraphBatch.createNode()`** - Create nodes without per-write ref updates
- **`GraphBatch.commit()`** - Single octopus anchor for all batch nodes
- **`graph.compactAnchors()`** - Utility to compact anchor chains into single octopus

#### Validation & Error Handling

- **`EmptyMessageError`** - New error type for empty message validation (code: `EMPTY_MESSAGE`)
- Empty messages now rejected at write time (prevents "ghost nodes")

#### Index Improvements

- **Canonical JSON checksums** - Deterministic checksums for cross-engine compatibility
- **Shard version 2** - New format with backward compatibility for v1
- **`SUPPORTED_SHARD_VERSIONS`** - Reader accepts both v1 and v2 shards

#### Performance

- **`isAncestor()`** - New method on GitGraphAdapter for ancestry checking
- **Fast-forward detection** - `syncHead()` skips anchor creation for linear history
- **Octopus anchoring** - Batch.commit() creates single anchor with N parents

#### Cancellation

- AbortSignal propagation added to all TraversalService methods
- AbortSignal support in StreamingBitmapIndexBuilder finalization

#### Node Query API

- **`getNode(sha)`** - Returns full GraphNode with all metadata (sha, author, date, message, parents)
- **`hasNode(sha)`** - Boolean existence check without loading full node data
- **`countNodes(ref)`** - Count nodes reachable from a ref without loading all nodes into memory

#### Batch Operations

- **`createNodes(nodes)`** - Create multiple nodes in a single operation with placeholder parent refs

#### Caching & Resilience

- **LRU Cache** - Loaded shards now use an LRU cache to bound memory usage
- **Retry Logic** - `GitGraphAdapter` now retries transient Git failures with exponential backoff and decorrelated jitter
  - Uses `@git-stunts/alfred` resilience library
  - Retries on: "cannot lock ref", "resource temporarily unavailable", "connection timed out"
  - Configurable via `retryOptions` constructor parameter
- **CachedValue Utility** - Reusable TTL-based caching utility in `src/domain/utils/CachedValue.js`
- **Memory Warning** - `BitmapIndexReader` logs a warning when ID-to-SHA cache exceeds 1M entries (~40MB)

### Changed

- `SHARD_VERSION` bumped from 1 to 2 (v1 still readable)
- **TraversalService** - Refactored path reconstruction into unified `_walkPredecessors()` and `_walkSuccessors()` helpers
- **HealthCheckService** - Now uses `CachedValue` utility instead of inline caching logic

### Fixed

- **Durability bug** - Nodes created via `createNode()` were not reachable from any ref, making them vulnerable to Git GC
- **Ghost nodes** - Empty messages allowed at write time but rejected during iteration

### Documentation

- Added `SEMANTICS.md` - Durability contract and anchor commit semantics
- Updated `README.md` - Durability warning, mode selection guide, new API docs
- Added **Memory Considerations** section documenting memory requirements for large graphs

## [2.5.0] - 2026-01-29

### Added

- **Git Hooks**: Custom pre-commit hook runs ESLint on staged files (`npm run setup:hooks` to enable)
- **Cancellation Support**: Abort long-running operations with `AbortSignal`
  - `checkAborted(signal, operation)` - Throws `OperationAbortedError` if aborted
  - `createTimeoutSignal(ms)` - Creates auto-aborting signal for timeouts
  - Added `signal` parameter to `iterateNodes()` and `rebuildIndex()`
  - Demo scripts now use 60-second timeout to prevent indefinite hangs
- **Dijkstra's Algorithm**: `weightedShortestPath()` with custom weight provider
  - Supports async weight functions for Lagrangian cost calculations
  - Returns `{ path, totalCost }`
- **A\* Search**: `aStarSearch()` with heuristic guidance
  - Supports both `weightProvider` and `heuristicProvider` callbacks
  - Tie-breaking favors higher g(n) for efficiency
  - Returns `{ path, totalCost, nodesExplored }`
- **Bidirectional A\***: `bidirectionalAStar()` - meets in the middle from both ends
  - Separate forward/backward heuristics
  - Optimal path finding with potentially fewer explored nodes
- **MinHeap Utility**: `src/domain/utils/MinHeap.js` for priority queue operations
  - Methods: `insert()`, `extractMin()`, `peekPriority()`, `isEmpty()`, `size()`
- **Lagrangian Demo**: `npm run demo:lagrangian` - Resource-aware pathfinding
  - Event payloads now include `metrics: { cpu, mem }` for weight calculations
  - Demonstrates Dijkstra, A\*, and cost optimization concepts
- **Streaming Benchmark**: `npm run demo:bench-streaming` - Memory profile for 100K+ nodes
  - Verifies constant memory overhead during iteration (~7% variance)
  - Measures stream throughput (~24K nodes/sec)
- **Traversal Benchmark**: `npm run demo:bench-traversal` - Weighted pathfinding at scale
  - Tests Dijkstra, A*, Bidirectional A* on linear and diamond graphs (100-5000 nodes)
  - Compares algorithm performance characteristics
- **OperationAbortedError**: New error class for cancellation scenarios

### Changed

- **Cancellation**: `createTimeoutSignal()` now uses native `AbortSignal.timeout()` for cleaner implementation
- **BitmapIndexReader**: Non-strict mode now caches empty shards on validation/parse failures to avoid repeated I/O
- **BitmapIndexReader**: Refactored for reduced complexity with extracted helper methods (`_validateShard`, `_parseAndValidateShard`, `_loadShardBuffer`, `_getEdges`)
- **StreamingBitmapIndexBuilder**: Parallel shard writes using `Promise.all` for improved performance during flush and finalize operations
- **TraversalService**: `findPath()` now accepts `maxNodes` parameter for consistency with `bfs`/`dfs`
- **index.js**: `loadIndex()` now resets cached `_traversal` so subsequent access uses the new index
- **Async Weight Providers**: `weightProvider` callbacks now properly awaited in all algorithms
  - Fixes bug where async weight functions returned Promises instead of numbers
- **README**: Reorganized sections for better flow - moved Use Cases up, improved navigation

### Fixed

- **Constructor Validation**: All services now fail fast with clear error messages when required dependencies are missing
  - `BitmapIndexReader` requires `storage`
  - `IndexRebuildService` requires `graphService` and `storage`
  - `StreamingBitmapIndexBuilder` requires positive `maxMemoryBytes`
  - `GraphService` requires `persistence`, positive `maxMessageBytes`, and string `message`
  - `TraversalService` requires `indexReader`
- **Examples**: Improved robustness across demo scripts
  - `lagrangian-path.js`: handles empty graphs and malformed JSON gracefully
  - `explore.js`: guards against empty events, removes unused import, adds curly braces, adds eslint overrides, wraps all JSON.parse calls
  - `setup.js`: clears timeout to allow immediate process exit
  - `streaming-benchmark.js`: handles divide-by-zero and -Infinity edge cases when no heap samples
  - `traversal-benchmark.js`: catches JSON parse errors in weight provider, refactored deep nesting
  - `inspect-index.js`: renamed misleading `totalEdges` to `totalEdgeLists`
  - `event-sourcing.js`: removed unused eslint-disable directives
- **ESLint Code Style**: Comprehensive cleanup across all example scripts
  - Added curly braces to all single-line if/else blocks
  - Converted string concatenation to template literals
  - Split multi-variable declarations (one-var rule)
  - Refactored deeply nested blocks to reduce max-depth violations
  - Converted 4-parameter functions to options objects (max-params rule)
  - Removed unused variables and redundant eslint-disable directives
- **Error Classes**: Removed redundant `Error.captureStackTrace` calls in `ShardValidationError` and `ShardCorruptionError`
- **GitLogParser**: Removed `trim()` from final record to preserve message content exactly
- **BitmapIndexReader**: `_validateShard` now guards against missing/invalid `envelope.data` before computing checksum
- **StreamingBitmapIndexBuilder**: `_mergeChunks` wraps JSON parse, bitmap deserialize, and serialization errors in `ShardCorruptionError`
- **Cancellation**: `checkAborted` now passes `'unknown'` as fallback when operation is undefined
- **TraversalService**: Path reconstruction methods now guard against undefined predecessors to prevent infinite loops
- **TraversalService**: `_reconstructBidirectionalPath` guards fixed to check `undefined` instead of `null`
- **Tests**: Improved test stability and resilience
  - NoOpLogger performance test uses generous threshold for CI environments
  - BitmapIndexBuilder tests use hex-like SHAs for realism
  - Streaming index tests store raw buffers and use resilient assertions
  - GraphService test uses idiomatic `expect().rejects.toThrow()` pattern
  - StreamingBitmapIndexBuilder test mock uses SHA-256 checksums matching production
  - logging.integration test properly invokes async IIFE for `.rejects` matcher
  - Weight provider not awaited in `weightedShortestPath`, `aStarSearch`, and `bidirectionalAStar`

### Docs

- README: Added `text` language specifier to output code blocks
- TASKLIST: Fixed table formatting and grammar
- ARCHITECTURE: Fixed table separator spacing, renamed CacheRebuildService to IndexRebuildService
- WALKTHROUGH: Added language specifiers, converted bold to headings, fixed deleted demo-adapter.js reference
- **TypeScript**: Comprehensive type declaration updates
  - Added `OperationAbortedError`, `IndexError`, `ShardLoadError`, `ShardCorruptionError`, `ShardValidationError`, `StorageError` classes
  - Added `checkAborted` and `createTimeoutSignal` function declarations
  - Added `signal` parameter to `IterateNodesOptions` and `RebuildOptions`
  - Added `maxMemoryBytes`, `onFlush`, `onProgress` to `RebuildOptions`
  - Added `maxNodes` to `PathOptions`
  - Added `weightedShortestPath`, `aStarSearch`, `bidirectionalAStar` method declarations
  - Added `throwOnCycle` to `TopologicalSortOptions`

## [2.4.0] - 2026-01-29

### Added

- **Interactive Docker Demo**: Production-ready demo using real `GitGraphAdapter` with plumbing
  - `npm run demo:setup` - Creates container with sample e-commerce event graph (idempotent)
  - `npm run demo` - Drops into container shell for exploration
  - `npm run demo:explore` - Runs interactive graph explorer demonstrating traversal, projections, and path finding
  - `npm run demo:inspect` - Visualizes sharded bitmap index with ASCII distribution charts
- **Idempotent Demo Setup**: `setup.js` now detects existing demo data and cleans up before re-running
- **Performance Telemetry**: `explore.js` includes high-resolution timing comparing O(1) bitmap lookups vs git log (with speedup factors)
- **Index Inspector**: New `inspect-index.js` script pretty-prints shard distribution, node counts, and memory estimates

### Changed

- **Plumbing Upgrade**: Upgraded `@git-stunts/plumbing` from `^2.7.0` to `^2.8.0`
  - Version 2.8.0 adds `log` and `show` to the command whitelist
- **NUL Byte Handling**: `GitGraphAdapter.logNodesStream()` now strips NUL bytes from format strings
  - The `-z` flag handles NUL termination automatically
  - Node.js `child_process` rejects args containing null bytes

### Removed

- **Demo Adapter Hack**: Deleted `examples/demo-adapter.js` bypass adapter
  - Demo scripts now use production `GitGraphAdapter` directly

### Fixed

- **Demo Scripts**: `examples/setup.js` and `examples/explore.js` now use proper plumbing integration

## [2.3.0] - 2026-01-18

### Added

- **OID Validation**: New `_validateOid()` method in `GitGraphAdapter` validates all Git object IDs before use
- **DEFAULT_INDEX_REF Export**: The default index ref constant is now exported for TypeScript consumers
- **Benchmark Environment Notes**: Added reproducibility information to THE_STUNT.md

### Changed

- **Configurable Rebuild Limit**: `CacheRebuildService.rebuild()` now accepts an optional `{ limit }` parameter (default: 10M)
- **Docker Compose v2**: CI workflow updated to use `docker compose` (space-separated) instead of legacy `docker-compose`
- **Robust Parent Parsing**: Added `.filter(Boolean)` to handle empty parent lines from root commits
- **UTF-8 Streaming**: `TextDecoder` now uses `{ stream: true }` option to correctly handle multibyte characters split across chunks

### Security

- **OID Injection Prevention**: All OIDs validated against `/^[0-9a-fA-F]{4,64}$/` pattern
- **OID Length Limits**: OIDs cannot exceed 64 characters
- **Format Parameter Guard**: `logNodes`/`logNodesStream` now conditionally add `--format` flag to prevent `--format=undefined`

### Fixed

- **UTF-8 Chunk Boundaries**: Commit messages with multibyte UTF-8 characters no longer corrupted when split across stream chunks
- **Empty Parent Arrays**: Root commits now correctly return `[]` instead of `['']` for parents

### Tests

- **Stronger Assertions**: `CacheRebuildService.test.js` now verifies `writeBlob` call count
- **End-to-End Coverage**: Enabled `getParents`/`getChildren` assertions in integration tests
- **Public API Usage**: Benchmarks now use public `registerNode()` instead of private `_getOrCreateId()`

## [2.2.0] - 2026-01-08

### Added

- **Comprehensive Audit Fixes**: Completed three-phase audit (DX, Production Readiness, Documentation)
- **iterateNodes to Facade**: Added `iterateNodes()` async generator method to EmptyGraph facade for first-class streaming support
- **JSDoc Examples**: Added @example tags to all facade methods (createNode, readNode, listNodes, iterateNodes, rebuildIndex)
- **Input Validation**: GraphNode constructor now validates sha, message, and parents parameters
- **Limit Validation**: iterateNodes validates limit parameter (1 to 10,000,000) to prevent DoS attacks
- **Graceful Degradation**: BitmapIndexService.\_getOrLoadShard now handles corrupt/missing shards gracefully with try-catch
- **RECORD_SEPARATOR Constant**: Documented magic string '\x1E' with Wikipedia link explaining delimiter choice
- **Error Handling Guide**: Added comprehensive Error Handling section to README with common errors and solutions
- **"Choosing the Right Method" Guide**: Added decision table for listNodes vs iterateNodes vs readNode

### Changed

- **API Consistency**: Standardized readNode signature from `readNode({ sha })` to `readNode(sha)` for consistency
- **Ref Validation**: Added 1024-character length limit to prevent buffer overflow attacks
- **Error Messages**: Enhanced error messages with documentation links (#ref-validation, #security)
- **Code Quality**: Refactored GitGraphAdapter.commitNode to use declarative array construction (flatMap, spread)
- **README Examples**: Fixed all code examples to match actual API signatures (readNode, await keywords)

### Security

- **Length Validation**: Refs cannot exceed 1024 characters
- **DoS Prevention**: iterateNodes limit capped at 10 million nodes
- **Input Validation**: GraphNode constructor enforces type checking on all parameters
- **Better Error Context**: Validation errors now include links to documentation

### Documentation

- **JSDoc Complete**: All facade methods now have @param, @returns, @throws, and @example tags
- **README Accuracy**: All code examples verified against actual implementation
- **Error Scenarios**: Documented common error patterns with solutions
- **Usage Guidance**: Added decision tree for choosing appropriate methods

### Technical Debt Reduced

- Eliminated magic string (RECORD_SEPARATOR now a documented constant)
- Improved code readability with declarative programming (flatMap vs forEach)
- Enhanced robustness with graceful degradation patterns

### Audit Results

- **DX Score**: 8/10 → 9/10 (API consistency improved)
- **IQ Score**: 9/10 → 9.5/10 (code quality improvements)
- **Combined Health Score**: 8.5/10 → 9.5/10
- **Ship Readiness**: YES - All critical and high-priority issues resolved

## [2.1.0] - 2026-01-08

### Added

- **Ref Validation**: Added `_validateRef()` method in `GitGraphAdapter` to prevent command injection attacks
- **Production Files**: Added LICENSE, NOTICE, SECURITY.md, CODE_OF_CONDUCT.md, CONTRIBUTING.md
- **CI Pipeline**: GitHub Actions workflow for linting and testing
- **Enhanced README**: Comprehensive API documentation, validation rules, performance characteristics, and architecture diagrams
- **npm Metadata**: Full repository URLs, keywords, engines specification, and files array

### Changed

- **Dependency Management**: Switched from `file:../plumbing` to npm version `@git-stunts/plumbing: ^2.7.0`
- **Description**: Enhanced package description with feature highlights
- **Delimiter**: Confirmed use of ASCII Record Separator (`\x1E`) for robust parsing

### Security

- **Ref Pattern Validation**: All refs validated against `/^[a-zA-Z0-9_/-]+(\^|\~|\.\.|\.)*$/`
- **Injection Prevention**: Refs cannot start with `-` or `--` to prevent option injection
- **Command Whitelisting**: Only safe Git plumbing commands permitted through adapter layer

## [2.0.0] - 2026-01-07

### Added

- **Roaring Bitmap Indexing**: Implemented a sharded index architecture inspired by `git-mind` for O(1) graph lookups.
- **CacheRebuildService**: New service to scan Git history and build/persist the bitmap index as a Git Tree.
- **Streaming Log Parser**: Refactored `listNodes` to use async generators (`iterateNodes`), supporting graphs with millions of nodes without OOM.
- **Docker-Only Safety**: Integrated `pretest` guards to prevent accidental host execution.
- **Performance Benchmarks**: Added a comprehensive benchmark suite and D3.js visualization.

### Changed

- **Hexagonal Architecture**: Full refactor into domain entities and infrastructure adapters.
- **Local Linking**: Switched to `file:../plumbing` for explicit local-first development.
- **Delimiter Hardening**: Moved to a Null Byte separator for robust `git log` parsing.

## [1.0.0] - 2025-10-15

### Added

- Initial release with basic "Empty Tree" commit support.
