# Spike Report: Frontier-Relative Verified Derivations & `Support.for()`

> [!WARNING]
> **Status: DO NOT MERGE — Bounded Research Spike (Draft PR `#1470`, branch `spike/1435-frontier-relative-recovery`).**
> This report records empirical evidence for `#1435` and `#1132`. It does **not** declare `#1132` satisfied, does **not** remove or weaken existing publication safeguards, and leaves `#1435`, `#1366`, `#1443`, `package.json`, and `index.ts` untouched. Ordinary cross-platform Git writer commits remain unchanged.

## Executive Summary

Whole-lane derived-basis rebuilds fail whenever an ordinary writer registers or advances concurrently during replay. This spike prototyped **frontier-relative verified derivations** (`VerifiedDerivationHologram`), a multi-dimensional **`Support.for()`** support gate (`DerivationSupportAssessment`), incremental delta extension (`FrontierRelativeRecoverySpike`), deterministic patch-read budget enforcement (`RecoveryBudget`), and causal-closure auditing (`CausalCutAudit`), tested across **13 real-Git experiments (16 integration test cases)** inside hermetic Docker (`7.98s` total, `16/16` passing).

```mermaid
flowchart LR
  Live["Live Writer Refs"] --> Pin["Pin Frontier F_0"]
  Pin --> Verify["verifyFrontier(F_0) -> H_0"]
  Verify --> Support["Support.for(H_0, liveTips)"]
  Support -->|complete + current + verified| CurrentRead["Serve Current Read"]
  Support -->|pinned F_0 + verified| HistRead["Serve Historical Read at C_0"]
  Support -->|uncovered or stale| Extend["extendCoverage(H_0, F_1) -> H_1"]
  Support -->|removed or incompatible| Scratch["Fail Closed -> Scratch verifyFrontier"]
  Extend --> Support
```

### Prototype Scope

| File | LOC | Responsibility |
| --- | ---: | --- |
| `src/domain/services/cone/recovery/VerifiedDerivationHologram.ts` | 125 | Frozen value object binding `stored` basis, `admissionLaw`, `derivationLaw`, intrinsic `verificationStatus`, `predecessorRevision`, and `derivationRef`. |
| `src/domain/services/cone/recovery/DerivationSupportAssessment.ts` | 404 | `Support.for(hologram, liveTips, options)` separating `historicalVerification`, `lawCompatibility`, `completeness`, `currency`, and peer root agreement (`incompatible-root`). |
| `src/domain/services/cone/recovery/FrontierRelativeRecoverySpike.ts` | 344 | `verifyFrontier()` and `extendCoverage()` over `ConeRecordStorePort` / `ConePatchFeedPort` / `ConeFold` / `requireAddDotOwnership`, without mutating `cone/head`. |
| `src/domain/services/cone/recovery/RecoveryBudget.ts` | 148 | Deterministic `MeteredConePatchFeed` enforcing `maxPatchDecodes`, `maxResurrectionReads`, and `maxTotalPatchReads` (`E_RECOVERY_BUDGET_EXHAUSTED`). |
| `src/domain/services/cone/recovery/CausalCutAudit.ts` | 79 | `auditCausalClosure(entries, frontier)` classifying cuts as `'closed'` or `'torn-causal-gap'`. |

---

## Measured Results Across All 13 Experiments

Executed in hermetic Docker via:

```bash
bash scripts/run-in-docker.sh npx vitest run \
  test/integration/application/Spike.frontierRelativeRecovery.core.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.differential.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.challenges.integration.test.ts
```

| Exp | Scenario | Result | Exact Measured Evidence |
| --- | --- | --- | --- |
| **1** | Concurrent writer registration mid-rebuild (Dave) | PASS | `H_0` completed (`patchesValidated=2`), Dave's commit & ref survived untouched; `Support.for` reported `uncoveredWriters=['dave']`, `completeness='incomplete-uncovered-writers'`, `supportsCurrentRead=false`, `supportsHistoricalReadAt(F_0)=true`. |
| **2** | Fail-closed refusal of current reads on uncovered writer | PASS | `ConeLaneBasis.advanceForRead()` threw `E_DERIVED_BASIS_REBUILD_REQUIRED`; `ConeReadExecutor.read()` returned `FailedObservationReceipt` (`cause='E_DERIVED_BASIS_REBUILD_REQUIRED'`); **`patchesDecoded=0`**. |
| **3** | Preservation of historical observations at pinned `C_0` | PASS | After Alice updated `task:api` (`todo` -> `done`) and Dave created `task:dave`, pinned `H_0.root` still observed `status='todo'` and `task:dave` absent; `supportsHistoricalReadAt(F_0)=true`, `supportsCurrentRead=false`. |
| **4** | Incremental admission of subsequently discovered history | PASS | `verifyFrontier(F_0)` decoded `5` patches (Alice@3, Bob@2); `extendCoverage(H_0, F_1)` decoded **`4`** delta patches (Alice@+2, Dave@+2; Bob not queried), linked `predecessorRevision === H_0.revision`, restored `supportsCurrentRead=true`. |
| **5a/5b** | Foreign-writer add-dot rejection in prefix & suffix | PASS | Real Git commits carrying foreign `Dot('alice', 99)` (prefix `mallory`, even with pre-epoch `cone/head`) and `Dot('alice', 77)` (suffix `eve`) rejected with `E_PATCH_FOREIGN_ADD_DOT`; prior `H_0` stayed intact; domain-layer enforcement verified even with decode-boundary bypass. |
| **6** | Concurrent incompatible derivations | PASS | Three derivations (`add-dot-ownership/1` @ `F_1`, `legacy-unverified/0` @ `F_1`, `add-dot-ownership/1` @ `F_0`) coexisted durably under distinct refs; mismatched law refused with `E_DERIVATION_INCOMPATIBLE_LAW`. |
| **7** | Interrupted recovery and restart | PASS | Injected `E_SPIKE_INTERRUPTED` left writer refs and `H_0` unharmed and `h1Ref === null`; restart succeeded with **`patchesDecoded=3`** (uncovered deltas only). |
| **8a** | Differential comparison (interleaved `alice`, `bob`, `carol`) | PASS | `incrementalDecoded=4` vs `scratchDecoded=6`; logical parity (nodes, props, edges, plurality, `entities()`, `StructuralObserver.fold`) **and** bit-for-bit physical OID parity (`root=04f4fd49...1feb`, `basis=fbe54240...0501`). |
| **8b** | 20-writer `ConeConcurrency` probe + 21st-writer retirement | PASS | 20 concurrent writers (`w00..w19`): `winner=w19 ('val-19')`, `15` siblings, `overflow=4`; even-first (`decoded=10, patchAt=0`), odd-first (`decoded=10, patchAt=0`), reverse skewed-lamport, and scratch (`decoded=21`) matched bit-for-bit (`root=86aca72e...2042`). With 21st writer `w20` retiring top-16: Order A (`decoded=1, patchAt=4`), Order B (`decoded=4, patchAt=0`), and scratch (`patchAt=4`) matched bit-for-bit (`root=b9c7db4b...3a8c`, `siblings=['w03','w02','w01','w00']`, `overflow=0`). |
| **9a** | Negative dependency / absence proof (`task:ghost`) | PASS | `blocksAbsenceProof=true` on `H_0` once Dave manifested `task:ghost` while historical absence at `F_0` held; cleared to `false` after `extendCoverage`. |
| **9b** | Wildcard entity scan (`entities()` + `StructuralObserver.fold`) | PASS | `blocksEntityScan=true` on `H_0` once Dave created `task:gamma`; post-extension `entities()` and `StructuralObserver.fold({ match: '*' })` matched scratch (`['task:alpha','task:beta','task:gamma']`) and physical root OID. |
| **10a** | Challenge 1a: Post-enumeration Dave registration | PASS | `ConeReadExecutor` + `RetainedConeRead` delivered `task:dave` absent bound to `H_0.revision` (causally `'closed'` at `T_0`); `Support.for(H_0, liveTips_0, { liveTipsAfter: liveTips_1 })` flagged `completeness='complete'`, `currency='sample-stale'`, `supportsCurrentRead=false`, `supportsHistoricalReadAt(F_0)=true`. |
| **10b** | Challenge 1b: Torn multi-ref cut across causal dependency | PASS | Torn cut `{ alice: A_1, bob: B_1, zane: Z_1 }` physically folded `task:zane` without causal prerequisite `task:child`; `auditCausalClosure` detected `'torn-causal-gap'` (`zane` requires `alice >= 2`, covered `1`). Extending to `A_2` restored `'closed'`. |
| **11a** | Challenge 2a: Derivation budget non-confluence sweep | PASS | 21-writer schedules (no extra base): A (`25` total, `4` res, step `5`), B (`21` total, `0` res, step `4`), Scratch (`25` total, `4` res). Non-confluence proven at `maxResurrectionReads=3`, cumulative `maxTotalPatchReads=21..24`, and step `maxTotalPatchReads=4`: B succeeded (`root=ac84d23a...a799`) while A & Scratch failed closed (`E_RECOVERY_BUDGET_EXHAUSTED`), leaving `H_20` intact and `h21ARef === null`. |
| **11b** | Challenge 2b: Post-derivation `ReadBudget` confluence sweep | PASS | Settled `H_21_A`, `H_21_B`, and `scratch21` produced 100% identical `OpticReceipt` classes, `{ records, bytes }` counters, readings, and retained Coordinates across property read (`{ records: 1, bytes: 76, work: 1 }`, swept `bytes=75..77`) and entity inventory (`{ records: 22, bytes: 428, work: 22 }`, swept `R-1, B-1, W-1, exact, +1`). |
| **12** | Challenge 3: Missing & tampered resurrection patches | PASS | Real sparse Git object stores omitting `w00..w03` (`unavailable`, `w03`) or `w00..w01` (`unavailable`, `w01`), plus tampered payload (`inconsistent`, `w03`), all obstructed fail-closed (`ConeObstructedError` -> `ConeRecoveryObstruction`), with zero fabrication, zero silent truncation, intact `H_20` (`winner='val-19'`, `15` siblings, `overflow=4`), and `h21Ref === null`. |
| **13** | Challenge 4: Support independence & root equivocation | PASS | Proven 4-way independence of `historicalVerification` x `lawCompatibility` (`custom-verified/1` keeps `historicalVerification='verified'`; `legacy-unverified/0` refuses `supportsHistoricalReadAt` even under matching law), 4-way independence of `completeness` x `currency` (`current`, `historical`, `sample-stale`, `unestablished`), and fail-closed refusal (`disagreement='incompatible-root'`, `E_DERIVATION_ROOT_DIVERGENCE`, `supportsHistoricalReadAt=false`) on distinct trie root or `ownedReferences` mark under identical law and frontier. |

---

## Analysis of the Four Targeted Challenges

### Challenge 1 — Acquisition Completeness & Linearization (Exp 10)

1. **Snapshot linearization vs delivery currency (Exp 10a):** Because `for-each-ref` enumerates `liveTips_0` at `T_0` without freezing writers, Dave's commit at `T_1` arrives before `Support.for()` and answer delivery at `T_2`. The delivered reading and retained `Coordinate` accurately represent `C_0 = { alice: A_1, bob: B_1 }`, which was causally closed at `T_0` — so the read **linearizes at `T_0`**, not at `T_2`. Separating `currency: 'sample-stale'` from `completeness: 'complete'` prevents callers from mislabeling a `T_0`-linearized snapshot as quiescent at `T_2`.
2. **Torn multi-ref cuts linearize nowhere (Exp 10b):** An uncoordinated ref walk across `refs/warp/<lane>/writers/*` can read `alice = A_1`, miss `A_2`, and then read `zane = Z_1` whose `context` depends on `alice: 2`. `ConeFold` folds that cut without error, exposing `task:zane` without its causal prerequisite `task:child`. `auditCausalClosure` catches the exact gap (`requiredTick: 2`, `coveredTick: 1`), proving that **any claim of linearizability requires either causal-closure verification or atomic multi-ref snapshot acquisition**.

### Challenge 2 — Cost Confluence Split (Exp 11)

- **During derivation (Exp 11a — NOT cost-confluent):** Because `ConeConcurrency` evicts contenders beyond `CONE_CONCURRENT_SET_CAP = 16`, Schedule A (`H_20 + w20`) and canonical Scratch pay `4` extra `patchAt` resurrection reads (`25` total, step `5`), whereas Schedule B (`H_17 + w00..w03`) pays `0` resurrection reads (`21` total, step `4`). Under tight recovery budgets (`maxResurrectionReads = 3`, cumulative `21..24`, or step `4`), Schedule B succeeds while Schedule A and Scratch obstruct fail-closed with `E_RECOVERY_BUDGET_EXHAUSTED`.
- **After derivation settles (Exp 11b — STRICTLY cost-confluent):** Because `ConeConcurrentSet.with()`, `ConeConcurrencyRecovery.of()`, and `ConeConcurrencyCborWire.ts` converge to byte-identical trie records, settled bases `H_21_A`, `H_21_B`, and `scratch21` exhibit **identical** `ConeReadExecutor` `ReadBudget` outcomes at every boundary (`B-1`, `R-1`, `W-1`, exact, `+1`) for both property reads (`{ records: 1, bytes: 76 }`) and entity inventory (`{ records: 22, bytes: 428 }`).

### Challenge 3 — Retention Sufficiency Law (Exp 12)

A pinned `H_20` basis tree is **not** self-sufficient for future incremental extension whenever any register holds `overflow > 0` (`ConeEvictedMember` entries). When `w20` retires top-16 contenders, `ConeConcurrencyRecovery` must read historical patches `w00..w03` via `patchAt`. If GC or shallow fetch prunes any evicted patch (all 4 missing, or even 2 of 4 missing), `extendCoverage` obstructs fail-closed (`ConeRecoveryObstruction` `'unavailable'`), and tampered payloads obstruct with `'inconsistent'`. Therefore, **GC retention must protect every patch SHA referenced in a pinned hologram's evicted sets** — or incremental extension must be treated as fallible and backed by authoritative history retention.

### Challenge 4 — Support Independence & Root Equivocation (Exp 13)

Conflating intrinsic verification with caller law compatibility hides whether a basis was never verified (`legacy-unverified/0`) versus verified under a different epoch (`custom-verified/1`). Conflating completeness with currency hides offline pinned-Coordinate reads (`currency: 'unestablished'`) and post-sample drift (`currency: 'sample-stale'`). Finally, comparing two derivations with identical `(admissionLaw, derivationLaw, frontier)` MUST compare both `root` and `ownedReferences`; otherwise silent root equivocation would go undetected. `Support.for()` now refuses any root or mark mismatch with `disagreement: 'incompatible-root'` (`E_DERIVATION_ROOT_DIVERGENCE`) for both current and historical reads.

---

## Minimum Coordination & Retention Obligations

| Advertised Operation | Minimum Coordination Obligation | Minimum Retention Obligation |
| --- | --- | --- |
| Ordinary per-writer commit (`refs/warp/<lane>/writers/<w>`) | Per-writer ref CAS only (cross-writer coordination-free). | Authoritative commit + CBOR patch blobs reachable from writer ref. |
| Historical read at pinned `Coordinate` (`H_0` at `F_0`) | Coordination-free read; `Support.for` checks `historicalVerification`, `lawMatch`, and root agreement. | Pinned basis tree + read-root pin during execution + custody Coordinate tree. |
| Bounded current read (`advanceForRead` / `ConeReadExecutor`) | Uncoordinated ref read linearizes at `T_0` only if cut is causally closed; fails closed (`E_DERIVED_BASIS_REBUILD_REQUIRED`) on uncovered/removed writers. | Current `cone/head` tree + live writer suffixes since `cone/head`. |
| Out-of-band `verifyFrontier(F_0)` | Coordination-free (immutable Git tree write + isolated derivation ref CAS). | Authoritative history for every writer in `F_0`. |
| `extendCoverage(H_0, F_1)` when `overflow === 0` | Coordination-free (isolated ref CAS); requires causally closed `F_1` if linearizability is claimed. | `H_0` basis tree + delta patch ranges `(H_0[w], F_1[w]]`. |
| `extendCoverage(H_0, F_1)` when `overflow > 0` | Coordination-free, **not** source-free: requires `patchAt` capability and recovery budget slack (`<= 16` reads per retired register). | `H_0` basis tree + delta ranges **plus** every historical patch SHA referenced by `ConeEvictedMember` sets in `H_0`. |
| Quiescent delivery-time current snapshot (`T_2` currency) | Post-delivery ref re-check (`liveTipsAfter`) or write-side coordination (`git-locks` / writer quiescence) to reject `sample-stale` and torn cuts. | Same as bounded current read. |
| Shared `refs/warp/<lane>/cone/head` promotion | Compare-and-swap (CAS) with monotonic frontier promotion after `Support.for().supportsCurrentRead === true`. | New basis tree pinned before CAS; old basis retained if referenced by custody or capture ring. |
| Shared `refs/warp/<lane>/cone/retained` capture ring update | Bounded CAS retry loop or `git-locks` on the retained ref. | Ring tree must keep all retained basis trees reachable from GC. |
| Destructive GC / history pruning | `git-locks` or maintenance barrier respecting all active read pins, derivation refs, and `ConeEvictedMember` patch SHAs. | Never prune objects reachable from active writer refs, pinned Coordinates, derivation refs, or evicted resurrection evidence. |
| In-place `#1132` replacement (`GitConeLaneBasisRebuild`) | Existing guarded multi-ref publication (`#1435`) remains mandatory until frontier-relative recovery is promoted in a dedicated follow-on PR. | Full authoritative writer history plus archive refs for previous heads. |

---

## Baseline Observation & Recommendation

- **Existing `#1435` tests observed (untouched):** `ConeReadExecutor.test.ts` (`44/44`), `Warp.addDotOwnership.integration.test.ts` (`1/1`), `ConeIngest.cost.integration.test.ts` (`2/2`), and `ConeIngest.test.ts` (`18/19`; 1 pre-existing failure on branch base `fad45f548` where `ConeIngest.advanceCaptured` calls `#requireFoldedWriters` after `#capturedStart` resets a removed-writer basis to empty).
- **Recommendation:** Keep `#1435` scoped and mergeable (fixing its 1 `ConeIngest.advanceCaptured` test expectation on `#1435`). Follow up in a dedicated post-`#1435` PR adopting frontier-relative derivations + 4-dimension `Support.for()` + `auditCausalClosure` + GC retention rules for evicted resurrection patches.
