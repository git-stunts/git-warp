# Spike Report: Frontier-Relative Verified Derivations & `Support.for()`

> [!WARNING]
> **Status: DO NOT MERGE — Bounded Research Spike (Draft PR `#1470`, branch `spike/1435-frontier-relative-recovery`).**
> This report records empirical evidence for `#1435` and `#1132`. It does **not** declare `#1132` satisfied, does **not** promote this prototype into production, preserves all existing publication safeguards and ordinary cross-platform Git writer commits, and leaves `#1435`, `#1366`, `#1443`, `package.json`, and `index.ts` untouched.

## Reproducing All 15 Experiments Locally

All **15 real-Git experiments (25 integration tests)** run hermetically with zero host Node/Rust/Wesley setup — only `git` and `docker`:

### Standalone Docker Compose (requires only `git` and `docker`)

```bash
git fetch origin pull/1470/head:spike-1435 && git checkout spike-1435
docker compose -f docker/docker-compose.spike-1435.yml run --build --rm spike
```

### Fast Cached Local Harness

```bash
bash scripts/reproduce-frontier-recovery-spike.sh
```

### Committed Spike Artifacts

| Path | LOC | Responsibility |
| --- | ---: | --- |
| `src/domain/services/cone/recovery/VerifiedDerivationHologram.ts` | 154 | Frozen value object binding `stored` basis, laws, intrinsic `verificationStatus`, fail-closed `causalClosure` and `dotMembership` witnesses, `predecessorRevision`, and `derivationRef`. |
| `src/domain/services/cone/recovery/DerivationSupportAssessment.ts` | 480 | `Support.for(hologram, liveTips, options)` separating `historicalVerification`, `lawCompatibility`, `causalClosure`, `dotMembership`, `completeness`, `currency`, and peer root equivocation (`incompatible-root`). |
| `src/domain/services/cone/recovery/DotMembershipAssessment.ts` | 115 | R2 epistemic classifier distinguishing `missing-evidence` from `positively-refuted` (`refuted-never-minted`, `refuted-wrong-or-set`). |
| `src/domain/services/cone/recovery/ExactDotMembershipWitness.ts` | 250 | R1 exact per-OR-Set historical dot-membership witness backed by persisted `ConeDotPage.owners` (`0` extra trie records; `pagesRead` metered). |
| `src/domain/services/cone/recovery/FrontierRelativeRecoverySpike.ts` | 381 | `verifyFrontier()` and `extendCoverage()` over `ConeRecordStorePort` / `ConePatchFeedPort` / `ConeFold` / `requireAddDotOwnership` without mutating `cone/head`. |
| `src/domain/services/cone/recovery/CausalClosureWitness.ts` | 260 | Genesis-to-frontier vector-clock (`witnessedClockCounters` + `mintedMaxDots`) and Lamport (`observedFrontier`) causal closure envelope. |
| `src/domain/services/cone/recovery/CausalCutAudit.ts` | 33 | Public `auditCausalClosure(entries, frontier)` helper returning `'closed'` or `'torn-causal-gap'` with dimensional gaps. |
| `src/domain/services/cone/recovery/RecoveryBudget.ts` | 148 | Deterministic `MeteredConePatchFeed` enforcing `maxPatchDecodes`, `maxResurrectionReads`, and `maxTotalPatchReads` (`E_RECOVERY_BUDGET_EXHAUSTED`). |
| `test/helpers/FrontierRelativeRecoveryFixture.ts` | 323 | Real-Git test harness with `CountingConePatchFeed`, v21 `SubstrateVersionGate`, `MeteredAdmissionInventory`, and `StructuralObserver.fold`. |
| `test/integration/application/Spike.frontierRelativeRecovery.core.integration.test.ts` | 444 | Experiments 1–7 (concurrent Dave, fail-closed refusal, historical preservation, incremental delta, foreign add-dots, incompatible derivations, interrupted restart). |
| `test/integration/application/Spike.frontierRelativeRecovery.differential.integration.test.ts` | 405 | Experiments 8–9 (interleaved differential parity, 20-writer `ConeConcurrency` & 21-writer retirement probe, absence proofs, wildcard scans). |
| `test/integration/application/Spike.frontierRelativeRecovery.challenges.integration.test.ts` | 779 | Experiments 10–13 (acquisition linearization & torn cuts, budget non-confluence vs `ReadBudget` confluence, missing/tampered resurrection patches, 4-way Support independence & root equivocation). |
| `test/integration/application/Spike.frontierRelativeRecovery.exp14.integration.test.ts` | 310 | Experiment 14 (self-consistent but causally impossible support, causal closure vs physical snapshot linearizability, 4 incomplete-audit evasion probes). |
| `test/integration/application/Spike.frontierRelativeRecovery.exp15.integration.test.ts` | 557 | Experiment 15 (R1/R2 remediation verification across Cases 15a–15e + Exp 15f storage/read costs and fail-closed missing dot-page storage errors). |
| `docker/docker-compose.spike-1435.yml` | 30 | Self-contained hermetic Docker Compose runner (`network_mode: none`, `Dockerfile.node22-slim`). |
| `scripts/reproduce-frontier-recovery-spike.sh` | 11 | Fast cached local Docker harness wrapper. |

## Architecture Overview

```mermaid
flowchart LR
  Live["Live Writer Refs"] --> Pin["Pin Frontier F_0"]
  Pin --> Verify["verifyFrontier(F_0) -> H_0 + CausalClosureWitness"]
  Verify --> Support["Support.for(H_0, liveTips)"]
  Support -->|closed + complete + current + verified| CurrentRead["Serve Current Read"]
  Support -->|closed + pinned F_0 + verified| HistRead["Serve Historical Read at C_0"]
  Support -->|torn-causal-gap or unwitnessed| RefuseCausal["Fail Closed: E_DERIVATION_CAUSAL_GAP"]
  Support -->|uncovered or stale| Extend["extendCoverage(H_0, F_1) -> H_1"]
  Support -->|removed or incompatible| Scratch["Fail Closed -> Scratch verifyFrontier"]
  Extend --> Support
```

---

## Measured Results Across All 15 Experiments

Verified in both `bash scripts/reproduce-frontier-recovery-spike.sh` (`5/5` files, `25/25` tests) and standalone `docker compose -f docker/docker-compose.spike-1435.yml run --build --rm spike` (`5/5` files, `25/25` tests).

| Exp | Scenario | Result | Exact Measured Evidence |
| --- | --- | --- | --- |
| **1** | Concurrent writer registration mid-rebuild (Dave) | PASS | `H_0` completed (`patchesValidated=2`), Dave's commit & ref survived untouched; `Support.for` reported `uncoveredWriters=['dave']`, `completeness='incomplete-uncovered-writers'`, `supportsCurrentRead=false`, `supportsHistoricalReadAt(F_0)=true`. |
| **2** | Fail-closed refusal of current reads on uncovered writer | PASS | `ConeLaneBasis.advanceForRead()` threw `E_DERIVED_BASIS_REBUILD_REQUIRED`; `ConeReadExecutor.read()` returned `FailedObservationReceipt` (`cause='E_DERIVED_BASIS_REBUILD_REQUIRED'`); **`patchesDecoded=0`**. |
| **3** | Preservation of historical observations at pinned `C_0` | PASS | After Alice updated `task:api` (`todo` -> `done`) and Dave created `task:dave`, pinned `H_0.root` still observed `status='todo'` and `task:dave` absent; `supportsHistoricalReadAt(F_0)=true`, `supportsCurrentRead=false`. |
| **4** | Incremental admission of subsequently discovered history | PASS | `verifyFrontier(F_0)` decoded `5` patches (Alice@3, Bob@2); `extendCoverage(H_0, F_1)` decoded **`4`** delta patches (Alice@+2, Dave@+2; Bob not queried), linked `predecessorRevision === H_0.revision`, restored `supportsCurrentRead=true`. |
| **5a/5b** | Foreign-writer add-dot rejection in prefix & suffix | PASS | Real Git commits carrying foreign `Dot('alice', 99)` (prefix `mallory`, even with pre-epoch `cone/head`) and `Dot('alice', 77)` (suffix `eve`) rejected with `E_PATCH_FOREIGN_ADD_DOT`; prior `H_0` stayed intact; domain-layer enforcement verified even with decode-boundary bypass. |
| **6** | Concurrent incompatible derivations | PASS | Three derivations (`add-dot-ownership/1` @ `F_1`, `legacy-unverified/0` @ `F_1`, `add-dot-ownership/1` @ `F_0`) coexisted durably under distinct refs; mismatched law refused with `E_DERIVATION_INCOMPATIBLE_LAW`. |
| **7** | Interrupted recovery and restart | PASS | Injected `E_SPIKE_INTERRUPTED` left writer refs and `H_0` unharmed and `h1Ref === null`; restart succeeded with **`patchesDecoded=3`** (uncovered deltas only). |
| **8a** | Differential comparison (interleaved `alice`, `bob`, `carol`) | PASS | `incrementalDecoded=4` vs `scratchDecoded=6`; logical parity (nodes, props, edges, plurality, `entities()`, `StructuralObserver.fold`) **and** bit-for-bit physical OID parity (`root=7a707411...7a58`, `basis=9807e1d0...73bb`). |
| **8b** | 20-writer `ConeConcurrency` probe + 21st-writer retirement | PASS | 20 concurrent writers (`w00..w19`): `winner=w19 ('val-19')`, `15` siblings, `overflow=4`; even-first (`decoded=10, patchAt=0`), odd-first (`decoded=10, patchAt=0`), reverse skewed-lamport, and scratch (`decoded=21`) matched bit-for-bit (`root=28d1a16c...b2ab`). With 21st writer `w20` retiring top-16: Order A (`decoded=1, patchAt=4`), Order B (`decoded=4, patchAt=0`), and scratch (`patchAt=4`) matched bit-for-bit (`root=f6ec60d4...fb6e`, `siblings=['w03','w02','w01','w00']`, `overflow=0`). |
| **9a** | Negative dependency / absence proof (`task:ghost`) | PASS | `blocksAbsenceProof=true` on `H_0` once Dave manifested `task:ghost` while historical absence at `F_0` held; cleared to `false` after `extendCoverage`. |
| **9b** | Wildcard entity scan (`entities()` + `StructuralObserver.fold`) | PASS | `blocksEntityScan=true` on `H_0` once Dave created `task:gamma`; post-extension `entities()` and `StructuralObserver.fold({ match: '*' })` matched scratch (`['task:alpha','task:beta','task:gamma']`) and physical root OID. |
| **10a** | Post-enumeration Dave registration | PASS | `ConeReadExecutor` + `RetainedConeRead` delivered `task:dave` absent bound to `H_0.revision` (causally `'closed'` at `T_0`); `Support.for(H_0, liveTips_0, { liveTipsAfter: liveTips_1 })` flagged `completeness='complete'`, `currency='sample-stale'`, `supportsCurrentRead=false`, `supportsHistoricalReadAt(F_0)=true`. |
| **10b** | Torn multi-ref cut across causal dependency | PASS | Torn cut `{ alice: A_1, bob: B_1, zane: Z_1 }` physically folded `task:zane` without causal prerequisite `task:child`; `auditCausalClosure` detected `'torn-causal-gap'` (`dot` & `lamport`: `required=2, covered=1`). Extending to `A_2` restored `'closed'`. |
| **11a** | Derivation budget non-confluence sweep | PASS | 21-writer schedules (`w00..w20`): A (`25` total, `4` res, step `5`), B (`21` total, `0` res, step `4`), Scratch (`25` total, `4` res). Non-confluence proven at `maxResurrectionReads=3`, cumulative `maxTotalPatchReads=21..24`, and step `maxTotalPatchReads=4`: B succeeded (`root=6ebadb5b...d35e`) while A & Scratch failed closed (`E_RECOVERY_BUDGET_EXHAUSTED`), leaving `H_20` intact and `h21ARef === null`. |
| **11b** | Post-derivation `ReadBudget` confluence sweep | PASS | Settled `H_21_A`, `H_21_B`, and `scratch21` produced 100% identical `OpticReceipt` classes, `{ records, bytes }` counters, readings, and retained Coordinates across property read (`{ records: 1, bytes: 76, work: 1 }`, swept `bytes=75..77`) and entity inventory (`{ records: 22, bytes: 428, work: 22 }`, swept `R-1, B-1, W-1, exact, +1`). |
| **12** | Missing & tampered resurrection patches | PASS | Real sparse Git object stores omitting `w00..w03` (`unavailable`, `w03`) or `w00..w01` (`unavailable`, `w01`), plus tampered payload (`inconsistent`, `w03`), all obstructed fail-closed (`ConeObstructedError` -> `ConeRecoveryObstruction`), with zero fabrication, zero silent truncation, intact `H_20` (`winner='val-19'`, `15` siblings, `overflow=4`), and `h21Ref === null`. |
| **13** | Support independence & root equivocation | PASS | Proven 4-way independence of `historicalVerification` x `lawCompatibility` (`custom-verified/1` preserves `historicalVerification='verified'`; `legacy-unverified/0` refuses `supportsHistoricalReadAt` even under matching law), 4-way independence of `completeness` x `currency` (`current`, `historical`, `sample-stale`, `unestablished`), and fail-closed refusal (`disagreement='incompatible-root'`, `E_DERIVATION_ROOT_DIVERGENCE`, `supportsHistoricalReadAt=false`) on distinct trie root or `ownedReferences` mark under identical law and frontier. |
| **14a** | Direct `Support.for(hTorn, liveTipsTorn)` tautology proof | PASS | Frontier-equality dimensions were tautologically green (`completeness='complete'`, `currency='current'`, `disagreement='none'`), while `causalClosure='torn-causal-gap'` blocked BOTH current & historical support (`E_DERIVATION_CAUSAL_GAP`, `supportsCurrentRead=false`, `supportsHistoricalReadAt=false`, `blocksAbsenceProof=true`, `blocksEntityScan=true`). Healing with `alice: A_2` restored `causalClosure='closed'`. |
| **14b** | Causal closure vs physical snapshot linearizability | PASS | Straddling independent cut `{ alice: A_1, zane: Z_1 }` never existed at any Git wall-clock instant yet is causally `'closed'` (`supportsHistoricalReadAt=true`); `liveTipsAfter: { alice: A_2, zane: Z_1 }` flagged `currency='sample-stale'` and `supportsCurrentRead=false`. |
| **14c** | Four incomplete-audit evasion probes | PASS | (1) Unwitnessed hologram -> `E_DERIVATION_CAUSAL_UNWITNESSED`; (2) Clean delta `[bob2]` (`patchesDecoded=1`) preserved earlier `zane -> alice` gap (`torn-causal-gap`); (3) Completely omitted writer `carol` caught (`covered=0 < required=1`); (4) Lamport-skew (`alice` at `lamport=11`, `mintedMaxDots=1`) + `NodeRemove(['alice:2'])` caught on `dimension='dot'` (`required=2, covered=1`). |
| **15a** | Sparse dot: referenced `alice:2` never minted (R1/R2) | PASS (REFUTED) | `ConeFold` unchanged (unowned remover claim preserved); R1/R2 `Support.for` against live tips returned `dotMembership='positively-refuted'` (`refuted-never-minted`, `E_DERIVATION_DOT_REFUTED`, `supportsCurrentRead=false`, `supportsHistoricalReadAt=false`); offline (`liveTips=null`) returned `missing-evidence` (`E_DERIVATION_DOT_MISSING_EVIDENCE`). |
| **15b** | Sparse dot: `alice:2` minted in omitted non-monotone `A_3` (R1/R2) | PASS (MISSING-EVIDENCE + HEALS) | **15b-i:** Against real `liveTips` (`alice->A_3`): `dotMembership='missing-evidence'` (`E_DERIVATION_DOT_MISSING_EVIDENCE`), refused current & historical support; against synthetic torn tips: refused (`E_DERIVATION_DOT_REFUTED`); `extendCoverage` to `A_3` healed to `dotMembership='verified'`, `supportsCurrentRead=true`, `task:a2` tombstoned. **15b-ii:** Both `causalClosure='torn-causal-gap'` (`lamport`) and `dotMembership='missing-evidence'` detected (`E_DERIVATION_CAUSAL_GAP` precedes dot code). |
| **15c** | Sparse dot: different entity / OR-Set (R1/R2) | PASS (CONTRACT + REFUTED) | **15c-i (same `'node'` set):** `JoinReducer` (`#1124` F1) hid `task:other` and `ConeDotLedger` refused with `ConeSharedDotObstruction` (`E_CONE_SHARED_DOT`) unchanged. **15c-ii (cross-set `'edge'` vs `'node'`):** `ConeFold` unchanged, while R1/R2 positively refuted (`refuted-wrong-or-set`, `witnessedInSet='edge'`, `E_DERIVATION_DOT_REFUTED`) both live and offline. |
| **15d** | Sparse dot: `alice:2` minted, removed by `bob`, referenced by `zane` | PASS (VERIFIED) | `ConeDotPage.claim(2).owners=['task:target']` (`isLive()===false`) satisfied exact historical dot membership (`dotMembership='verified'`, `supportsCurrentRead=true`, `supportsHistoricalReadAt=true`). |
| **15e** | Legitimate counter gaps (`reserveAllocation` / prop-only) (R1) | PASS (BOTH 15e-i & 15e-ii) | **15e-i (trailing add `alice:3`):** `closed` + `verified`. **15e-ii (property-only `A_2`, `context:{alice:2}`, zero adds):** `witnessedClockCounters['alice']=2`, `mintedMaxDots['alice']=1`, `causalClosure='closed'`, `dotMembership='verified'` (`pagesRead=0`), `supportsCurrentRead=true` — **inverse false negative eliminated**. |
| **15f** | R1/R2 incremental storage & read costs + missing dot-page blob | PASS | `0` extra `ConeRoot` trie records/bytes (bit-for-bit root OID match vs `ConeIngest.rebuildFromAuthority` at `F_0` and `F_3`); `pagesRead=0` on add-only & prop-only deltas, `2` on 1-page remove delta, `4` on 2-page remove delta (`<= 2` per unique `(writer, pageIndex)`); `0` record/feed reads in `Support.for`; missing `ConeDotPage` blob fails closed (`E_MISSING_OBJECT`), transient failure propagates `ConeStoreUnavailableError`. |

---

## Confluence Taxonomy

Experiment 8b and Experiment 11 establish that "confluence" is not a single property in `git-warp`; three distinct properties behave differently:

| Confluence Property | Verdict | Scope & Condition | Empirical Evidence |
| --- | --- | --- | --- |
| **Result confluence** | **HOLDS** | Logical observations (nodes, props, edges, plurality, `entities()`, `StructuralObserver.fold`) and `#1347` physical trie root OIDs are invariant across fold schedules, including >16-contender register overflow and partial retirement. | Exp 8a (`7a707411...`), Exp 8b (`28d1a16c...`, `f6ec60d4...`), Exp 11a (`6ebadb5b...`). |
| **Derivation cost confluence** | **DOES NOT HOLD** | Incremental derivation and rebuild work are schedule-dependent whenever a register exceeds `CONE_CONCURRENT_SET_CAP = 16` and partial retirement triggers `ConeConcurrencyRecovery` `patchAt` resurrection reads. | Exp 8b & Exp 11a: Schedule B (`21` total, `0` res, step `4`) succeeds while Schedule A & Scratch (`25` total, `4` res, step `5`) obstruct under tight recovery budgets (`res=3`, `total=21..24`, `step=4`). |
| **Observation cost confluence** | **HOLDS ON SETTLED DERIVATIONS** | Post-derivation `ConeReadExecutor` `{ records, bytes, work }` charges, `OpticReceipt` classes, obstructions, and retained `Coordinate` bindings are invariant across schedules **provided derivation stays outside `advanceForRead`**. | Exp 11b: identical outcomes across `H_21_A`, `H_21_B`, and `scratch21` at every `ReadBudget` boundary (`{ records: 1, bytes: 76 }` and `{ records: 22, bytes: 428 }`). |

---

## Key Challenge Analyses

### Challenge 1 & Challenge 5 (Exp 10 & Exp 14) — Self-Consistent but Causally Impossible Support

1. **Why a frontier sample cannot witness its own completeness/currency (Exp 14a):** Evaluating `Support.for(hTorn, liveTipsTorn)` against the exact torn cut `{ alice: A_1, bob: B_1, zane: Z_1 }` used to derive `hTorn` yields `historicalVerification='verified'`, `lawCompatibility='compatible'`, `coveredWriters=['alice','bob','zane']`, `uncoveredWriters=[]`, `staleWriters=[]`, `removedWriters=[]`, `completeness='complete'`, `currency='current'`, and `disagreement='none'`. Frontier equality alone is tautological. Before binding `CausalClosureWitness`, `Support.for` would have granted `supportsCurrentRead=true` and `supportsHistoricalReadAt=true` to a causally impossible state where `task:zane` exists without its observed prerequisite `task:child`. Binding `causalClosure === 'closed'` as a mandatory prerequisite blocks **both** current and historical support fail-closed (`E_DERIVATION_CAUSAL_GAP`, `blocksAbsenceProof=true`, `blocksEntityScan=true`).
2. **Causal closure vs physical snapshot linearizability (Exp 14b):** Causal closure (a Mattern/Chandy-Lamport consistent cut) is strictly weaker than physical snapshot linearizability. When `alice` advances `A_1 -> A_2` and independent writer `zane` commits `Z_1` without observing `A_2`, the cut `{ alice: A_1, zane: Z_1 }` is causally `'closed'` (valid for historical observation) even though it never existed in Git at any real-time instant. Physical snapshot linearizability at delivery time `T_2` additionally requires quiescent ref verification (`liveTipsBefore === liveTipsAfter`, rejecting `currency='sample-stale'`) or write-side coordination.
3. **Omitted dependencies cannot escape incomplete audit inputs (Exp 14c):** Tracking `mintedMaxDots`, `requiredMaxDots`, and `requiredLamports` independently from genesis prevents all four evasion paths: unwitnessed manual holograms fail closed (`E_DERIVATION_CAUSAL_UNWITNESSED`); incremental `extendCoverage` inherits prior requirements so a clean delta (`[bob2]`, `1` patch decoded) cannot launder an earlier torn cut; iterating over all requirement keys catches completely omitted writers (`carol`: `covered=0 < required=1`); and comparing dot counters against `mintedMaxDots` instead of Lamport clocks defeats Lamport-skew evasion (`alice` at `lamport=11`, `mintedMaxDots=1` vs `NodeRemove(['alice:2'])` -> `dimension='dot'`, `required=2, covered=1`).

### Challenge 6 (Experiment 15) — Sparse Causal Evidence, Dot Identity & Approved R1/R2 Remediation

Baseline Experiment 15 (`b4f7e5931`) falsified scalar `mintedMaxDots` against `openDotMint.ts:28-55`, `OrdinalGeometry.ts:27-28`, and `#1120` / `#1124` F1 (`#1124#issuecomment-6964720305`), exposing two counterexample classes: (1) false-positive certification on unminted, omitted non-monotone, and cross-OR-Set dots (`15a`, `15b`, `15c-ii`) and (2) an inverse false-negative refusal on legitimate property-only gapped patches (`15e-ii`).

**Maintainer Ruling — R1 APPROVED, R2 APPROVED (Track A1):**

- **R1 (Split vector-clock dominance from exact per-OR-Set historical dot membership):** `CausalClosureWitness` tracks self-allocated `witnessedClockCounters` alongside `mintedMaxDots` and checks `patch.context` against `witnessedClockCounters` (preserving legitimate counter gaps and property-only patches like `15e-ii`). `ExactDotMembershipWitness` verifies explicit `NodeRemove.observedDots`, `EdgeRemove.observedDots`, and `ReferenceAttach.observed` claims against persisted `ConeDotPage.owners` in the folded `ConeRoot` (checking historical minting rather than current liveness, preserving `15d`).
- **R2 (Epistemic obstruction split in `Support.for()`):** `DotMembershipAssessment` classifies unresolved explicit dot claims into **`missing-evidence`** (`E_DERIVATION_DOT_MISSING_EVIDENCE`, e.g., `15b` against real live tips or offline `liveTips === null`) versus **`positively-refuted`** (`E_DERIVATION_DOT_REFUTED`, subdivided into `refuted-wrong-or-set` for `15c-ii` and `refuted-never-minted` when a writer's live chain is complete at `liveTips` and `counter <= witnessedClockCounters` for `15a`). Both block current and historical support fail-closed.
- **Admission boundary preserved:** `ConeFold`, `ConeDotLedger`, `JoinReducer`, `requireAddDotOwnership`, and sync/decode admission remain untouched (`#1120`/`#1124` F1 and `ConeSharedDotObstruction` preserved). Tightening persisted-history or sync admission requires a separate compatibility-reviewed decision.

#### Five Independent Propositions

| Proposition | Carrier / Witness | Verified Contract |
| --- | --- | --- |
| **1. Vector-clock dominance** | `patch.context` -> `CausalClosureWitness.witnessedClockCounters` | High-water mark of observed writer counters; legitimately advances across `reserveAllocation` gaps and property-only patches (Exp 15e-ii). |
| **2. Exact per-OR-Set historical dot membership** | `op.observedDots`/`op.observed` -> `ExactDotMembershipWitness` (`ConeDotPage.owners`) | Exact `(set, writer, counter)` historical minting in the folded cut, independent of current OR-Set liveness (Exp 15a–15d). |
| **3. Element & OR-Set ownership** | `ConeDotClaim` per `('node' \| 'edge')` page vs `JoinReducer` global tombstone set | `#1124` F1 floating tombstones in `JoinReducer` (`15c-i`) and `ConeSharedDotObstruction` in `ConeDotLedger` remain intact; cross-set references (`15c-ii`) are positively refuted at `Support.for()`. |
| **4. Causal closure** | `CausalClosureWitness` (`witnessedClockCounters` + `observedFrontier` Lamports) | Every declared vector-clock and Lamport prerequisite of folded patches is present in the cut. |
| **5. Operation admissibility** | `requireAddDotOwnership`, owned-reference admission, decode bounds | Individual patch lawfulness remains orthogonal to cut completeness and causal/dot-membership support. |

#### Measured R1/R2 Storage & Read Costs (Exp 15f)

| Metric | Measured Value | Boundary |
| --- | --- | --- |
| Extra `ConeRoot` trie records / bytes vs `ConeIngest.rebuildFromAuthority` | **`0` records / `0` bytes** | Bit-for-bit identical `ConeRoot` OID at `F_0` and `F_3` (reuses `ConeDotPage.owners`). |
| `ExactDotMembershipWitness.pagesRead` on add-only & property-only deltas | **`0` pages** | Zero `store.readRecords` calls when no explicit remove/attach dot claims exist. |
| `ExactDotMembershipWitness.pagesRead` on remove deltas | **`2` (1 page) / `4` (2 pages)** | Strictly bounded by `<= 2` dot pages (`node` + `edge`) per unique `(writer, pageIndex)`. |
| `Support.for()` I/O on ordinary reads | **`0` store reads / `0` feed reads** | Pure in-memory assessment over frozen hologram witnesses and observed tips. |
| Missing `ConeDotPage` blob / transient store failure | **Fail-closed** | Missing Git blob throws `PersistenceError` (`E_MISSING_OBJECT`); transient store failure propagates `ConeStoreUnavailableError`. |

### Challenges 2, 3 & 4 (Exp 11, Exp 12 & Exp 13)

- **Retention sufficiency (Exp 12):** A pinned hologram with `overflow > 0` is not self-sufficient for future `extendCoverage`: pruning any evicted patch (`w00..w03` or even `w00..w01`) causes `ConeConcurrencyRecovery` to obstruct fail-closed (`'unavailable'`), and tampered payloads obstruct with `'inconsistent'`.
- **Support independence & root equivocation (Exp 13):** Intrinsic `historicalVerification` stays separate from caller `lawCompatibility`; `completeness` stays separate from `currency` (`current | sample-stale | historical | unestablished`); and two peers with identical laws and frontier but distinct `root` or `ownedReferences` marks fail closed with `disagreement='incompatible-root'` (`E_DERIVATION_ROOT_DIVERGENCE`) for both current and historical reads.

---

## Minimum Coordination & Retention Obligations

| Advertised Operation | Minimum Coordination Obligation | Minimum Retention Obligation |
| --- | --- | --- |
| Ordinary per-writer commit (`refs/warp/<lane>/writers/<w>`) | Per-writer ref CAS only (cross-writer coordination-free). | Authoritative commit + CBOR patch blobs reachable from writer ref. |
| Historical read at pinned `Coordinate` (`H_0` at `F_0`) | Coordination-free read; `Support.for` requires `historicalVerification='verified'`, `lawMatch=true`, independent `causalClosure='closed'` (from genesis), and no `incompatible-root` equivocation. | Pinned basis tree + `CausalClosureWitness` + read-root pin during execution + custody Coordinate tree. |
| Bounded current read (`advanceForRead` / `ConeReadExecutor`) | Requires `causalClosure='closed'`; linearizes at `T_0` only if cut is causally closed; fails closed (`E_DERIVED_BASIS_REBUILD_REQUIRED`) on uncovered/removed writers. | Current `cone/head` tree + live writer suffixes since `cone/head`. |
| Out-of-band `verifyFrontier(F_0)` | Coordination-free (immutable Git tree write + isolated derivation ref CAS); computes genesis-to-`F_0` `CausalClosureWitness`. | Authoritative history for every writer in `F_0`. |
| `extendCoverage(H_0, F_1)` when `overflow === 0` | Coordination-free (isolated ref CAS); requires witnessed `H_0` (`status !== 'unwitnessed'`) and carries forward all prior causal requirements to block delta laundering. | `H_0` basis tree + `H_0.causalClosure` envelope + delta ranges `(H_0[w], F_1[w]]`. |
| `extendCoverage(H_0, F_1)` when `overflow > 0` | Coordination-free, **not** source-free: requires `patchAt` capability, recovery budget slack (`<= 16` reads per retired register), and witnessed `H_0`. | `H_0` basis tree + `CausalClosureWitness` + delta ranges **plus** every historical patch SHA referenced by `ConeEvictedMember` sets in `H_0`. |
| Quiescent delivery-time current snapshot (`T_2` linearizability) | Independent `causalClosure='closed'` **plus** post-delivery ref re-check (`liveTipsAfter === liveTipsBefore`, rejecting `sample-stale`) or write-side coordination (`git-locks` / quiescence). | Same as bounded current read. |
| Shared `refs/warp/<lane>/cone/head` promotion | Compare-and-swap (CAS) with monotonic promotion only after `Support.for().supportsCurrentRead === true` (including `causalClosure='closed'`). | New basis tree pinned before CAS; old basis retained if referenced by custody or capture ring. |
| Shared `refs/warp/<lane>/cone/retained` capture ring update | Bounded CAS retry loop or `git-locks` on the retained ref. | Ring tree must keep all retained basis trees reachable from GC. |
| Destructive GC / history pruning | `git-locks` or maintenance barrier respecting all active read pins, derivation refs, and `ConeEvictedMember` patch SHAs. | Never prune objects reachable from active writer refs, pinned Coordinates, derivation refs, or evicted resurrection evidence. |
| In-place `#1132` replacement (`GitConeLaneBasisRebuild`) | Existing guarded multi-ref publication (`#1435`) remains mandatory; this spike does not alter `#1132` or `#1435`. | Full authoritative writer history plus archive refs for previous heads. |

---

## Baseline Observation & Next Steps

- **Existing `#1435` tests observed (untouched):** `ConeReadExecutor.test.ts` (`44/44`), `Warp.addDotOwnership.integration.test.ts` (`1/1`), `ConeIngest.cost.integration.test.ts` (`2/2`), and `ConeIngest.test.ts` (`18/19`; 1 pre-existing failure on branch base `fad45f548` where `ConeIngest.advanceCaptured` calls `#requireFoldedWriters` after `#capturedStart` resets a removed-writer basis to empty).
- **Recommendation:** Keep `#1435` scoped and mergeable on its own branch, then track frontier-relative derivations + `Support.for()` + `CausalClosureWitness` + GC retention rules for evicted resurrection patches in a dedicated post-`#1435` design/implementation issue.
