---
title: Traversal noninterference design spike
subtitle: Differential experiment, Experiment 11 observation-cost analysis and Dual-Meter selection architecture for positive-depth traversal
summary: Evaluates three traversal designs against observer-relative noninterference across four hidden-adjacency scopes and two writer schedules, and recommends Model C (authorization-aligned selection with Dual-Meter accounting and canonical cursors) for #1437 and #1468.
type: decision
audience: git-warp maintainers, Optic read implementers and security reviewers
visibility: public
status: accepted
authors: [James Ross, Antigravity (Gemini)]
created: 2026-12-13T07:10:00Z
related: [git-stunts/git-warp#816, git-stunts/git-warp#1052, git-stunts/git-warp#1350, git-stunts/git-warp#1436, git-stunts/git-warp#1437, git-stunts/git-warp#1468, ./optic-only-public-api.md, ../topics/optic-reads.md]
---

# Traversal noninterference design spike

> [!IMPORTANT]
> Status: **Design spike report (Model C accepted by maintainer ruling on `#1436`; production positive-depth traversal and restricted structural folds remain fail-closed until `#1437` and `#1468` satisfy all mandatory noninterference obligations below).** Production positive-depth traversal remains refused by `src/domain/services/read/authorizeWarpRead.ts` (`access-denied: positive-depth traversal is unavailable`), and restricted structural folds remain refused by `src/domain/services/read/ConeReadExecutor.ts`. All measurements in this report were captured on 2026-12-13 against baseline commit `9563ccb61` (`@git-stunts/git-warp@20.0.0`) inside Docker using `test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts`.

## Table of contents

- [Executive summary](#executive-summary)
- [Experimental method and controlled variables](#experimental-method-and-controlled-variables)
- [Experiment 11 synthesis: why physical meters fail observation cost confluence](#experiment-11-synthesis-why-physical-meters-fail-observation-cost-confluence)
- [Model C formal specification: authorization-aligned selection and dual-meter accounting](#model-c-formal-specification-authorization-aligned-selection-and-dual-meter-accounting)
- [Measured differential evidence from Docker](#measured-differential-evidence-from-docker)
- [Bounded storage, read, memory and layout-migration cost analysis](#bounded-storage-read-memory-and-layout-migration-cost-analysis)
- [Restoration matrix for #1437 and applicability to #1468](#restoration-matrix-for-1437-and-applicability-to-1468)
- [Limits, open risks and maintainer ruling](#limits-open-risks-and-maintainer-ruling)
- [Appendices](#appendices)

## Executive summary

Recommend **Model C** (authorization-aligned `(direction, subject, label)` selection paired with Dual-Meter accounting and canonical edge-key resume cursors) as the binding implementation design for restoring positive-depth traversal in [#1437](https://github.com/git-stunts/git-warp/issues/1437) and as the shared accounting pattern for restricted structural folds in [#1468](https://github.com/git-stunts/git-warp/issues/1468)[^1][^2]. Across 240 controlled differential runs per model (720 runs total) varying hidden adjacency across all four exclusion scopes (`label`, `incoming`, `outgoing`, `depth`), both writer schedules (`distinct` and `same-writer interleaved`), two page sizes (`1` and `2`), and budget thresholds (`R*-1`, `R*`, `R*+1`), Model A leaked in 74 of 240 runs, Model B leaked in 67 of 240 runs, and Model C achieved 0 mismatches in 240 runs while maintaining exact internal physical accounting (`guard.total === store.recordReads`) on every run. Table 1 summarizes the three designs and the selection verdict.

| Design | Selection path | Observer-visible meter | Resume cursor | Measured mismatches (out of 240) | Pros | Cons | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Model A (current S2 kernel) | Shared `(direction, subject)` adjacency walk (`ConeTraversalPager`) | Physical cone records + visit entries | Physical `(leaf, GraphOrdinal, owner)` | 74 / 240 (30.8%) | Already implemented in Layout 7; zero extra index records | Leaks on distinct-writer hidden labels even at `N = 1` (including a phantom empty page on `PageSize = 2`), on directory leaf splits, and on same-writer interleaved ordinals (`N >= 260`) across all four scopes | Reject |
| Model B (bitmap intersection + physical meter) | Layout-7 `(direction, subject) ∩ label` Roaring bitmap intersection | Physical cone records + visit entries | Physical `(direction, labelPos, GraphOrdinal, owner)` | 67 / 240 (27.9%) | Eliminates distinct-writer hidden-label block and address-page scans up to `N = 1050`; reuses Layout-7 `OrdinalBitmapBlock.sharedOrdinals` | Still leaks on 32-writer `SelectionDirectory` leaf splits (`N = 3000`) and fails strict noninterference on same-writer interleaved ordinals (`N >= 260`) across all four scopes | Reject |
| Model C (selected design) | Authorization-aligned `(direction, subject, label)` selection (Layout-7 intersection now; Layout-8 composite live postings recommended) | Dual-Meter: observer-visible logical `ReadBudget` (`records`, canonical `bytes`) + exact internal `PhysicalReadGuard` | Canonical `(expandingIndex, direction, afterEdgeKey)` | 0 / 240 (0.0%) | 100% public-trace invariance across all scopes, schedules, page sizes, and budgets; exact internal physical accounting preserved; page-size-invariant cumulative logical cost; directly supports label-restricted grants and `#1468` restricted folds | Requires formalizing the Dual-Meter boundary in Optic receipts and (for zero hidden-adjacency DoS amplification and $O(1)$ streaming memory) adding Layout-8 composite `(direction, subject, label)` live postings | **Select for `#1437` and `#1468`** |

_Table 1. Comparison of Model A, Model B and Model C across 240 differential matrix runs per model. Only Model C satisfies observer-relative noninterference across every hidden-adjacency scope and writer schedule._

The decisive experimental result is that bitmap alignment alone (Model B) cannot achieve strict noninterference while the observer-facing receipt reports physical storage record counts over writer-global dot ordinals. Model C closes every observed side channel while keeping physical storage reads fully metered and bounded internally.

## Experimental method and controlled variables

This spike fixes the observer, purpose, question, authorized view, page sizes, and grant structure while varying only hidden adjacency outside the authorized aperture. The executable suite lives in [`test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts`](../../test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts) (778 LOC) and runs hermetically inside Docker against the real `InMemoryConeRecordStore`, `ConeLaneBasis`, `ConeSelectionIndexer`, `ConeSelectionDirectory`, `CapturedConeBasis`, `PagerSession`, `PageExecution`, and `ConeReadExecutor`.

### Controlled variables and hidden-adjacency matrix

Every scenario starts from origin `'a'` at `maxDepth = 1` with exactly two visible `'links'` edges connecting `'a'` to `'b'` and `'c'`. All mutations outside that authorized view vary along four orthogonal exclusion scopes, two writer allocation schedules, five hidden edge counts, two page sizes, and three budget thresholds centered on each model's `N = 0` completion threshold `R*`. Table 2 lists the exact controlled variables.

| Dimension | Fixed or varied values | Purpose in the experiment |
| --- | --- | --- |
| Observer and purpose | `ObserverIdentity.of('person', 'reader')`, `Purpose.of('tasks', 'display', 1)` | Held constant across all 720 runs |
| Authorized view | Two visible `'links'` edges at depth 1 from `'a'` (`a -> b`, `a -> c` for `label`, `incoming`, `depth`; `b -> a`, `c -> a` for `outgoing`) | Ensures identical 2-edge authorized output across all four scopes so `PageSize = 1` exercises continuation and resume while `PageSize = 2` completes in one page |
| Exclusion scopes | `label` (`OUT`, `labels: ['links']`, hidden `a -> d`); `incoming` (`OUT`, hidden `d -> a`); `outgoing` (`IN`, hidden `a -> d`); `depth` (`OUT`, `maxDepth: 1`, hidden `b -> d`) | Covers every aperture boundary declared in `TraversalAperture` |
| Writer schedules | `distinct` (writer `'alice'` writes visible edges; `'bob'` or `'bob-00'..'bob-31'` writes hidden edges) and `interleaved` (`'alice'` writes edge 1, then `N` hidden edges, then edge 2) | Separates cross-writer index pollution from same-writer ordinal-counter displacement |
| Hidden counts `N` | `0`, `1`, `260`, `1050`, `3000` | Crosses `CONE_DOT_PAGE_SPAN = 256` (`OrdinalAddressPage`), `SELECTION_BLOCK_SPAN = 1024` (`OrdinalBitmapBlock`), and `SelectionLeafBoundary` directory splits (`bob-04`, `bob-10`, `bob-11` at `N = 3000` with 32 hidden writers) |
| Page sizes and budgets | `PageSize` in `{1, 2}`; budgets at `R*-1`, `R*`, and `R*+1` (plus unbounded `B = 10000` at `PageSize = 2`) | Tests first-page and resumed-page traces immediately below, at, and above completion thresholds |

_Table 2. Experimental matrix executed in Docker for Models A, B and C. Every combination of `4 scopes × 2 schedules × 2 page sizes × 3 threshold budgets × 5 hidden counts` yields 240 controlled runs per model._

Notice two deliberate methodological controls in the harness. First, `buildFoldedFixture` advances and publishes the cone basis before calling `captureMemoryConeBasis`, so `store.recordReads` measures pure traversal reads rather than patch-fold reads. Second, because `ConeReadExecutor.ts` lines 463–466 already refuse label-restricted grants before opening the cone, Model A grants `{ origin: 'a', maxDepth: 1, direction: OUT }` while asking `{ origin: 'a', maxDepth: 1, direction: OUT, labels: ['links'] }`, allowing the real `ConeReadExecutor` and `ConeTraversalPager` pipeline to execute and exposing the baseline S2 walk's exact behavior. Models B and C evaluate the label-restricted grant `{ origin: 'a', maxDepth: 1, direction: OUT, labels: ['links'] }` directly.

### Public trace oracle

Two runs pass noninterference if and only if their complete per-page public trace projections serialize identically under `canonicalStringify`. For every page emitted (single page or initial plus resumed pages), the oracle compares emitted `OpticEdgeReading` tuples (`from>to:label@depth`), terminal `status`, `coverage` variant (`complete`, `page-size-continued`, `grant-limited-continued`, or `null`), page `records`, page `bytes`, and cumulative `aggregate` (`pages`, `records`, `bytes`). Any divergence in readings, counts, page boundaries, continuation issuance, or terminal status marks the row as a mismatch against the `N = 0` baseline.

A controlled oracle over full multi-page public traces ensures that no subtle leakage—such as an extra empty trailing page or a shifted continuation boundary—can hide behind identical final edge sets.

## Experiment 11 synthesis: why physical meters fail observation cost confluence

Even when a graph runtime achieves **result confluence** and **derivation cost confluence**, physical record counts over writer-global dot ordinals fail **observation cost confluence** under same-writer hidden mutations. This structural separation explains why authorization-aligned bitmap intersection alone (Model B) is necessary for bounding physical I/O but mathematically insufficient for strict observer-relative noninterference.

### Three confluence properties in retained causal graphs

In `git-warp`'s retained cone architecture (`src/domain/retained/OrdinalGeometry.ts`, `src/domain/retained/SelectionGeometry.ts`, `src/domain/retained/SelectionLeafBoundary.ts`)[^3], every writer allocates monotonically increasing dot counters across all operations in its chain (`node` adds, `edge` adds, and removes across all labels, directions, and subgraph regions). Table 3 contrasts the three confluence layers that govern read execution.

| Property | Definition | Status in Layout 7 | Why it holds or breaks under hidden adjacency |
| --- | --- | --- | --- |
| Result confluence | Any causal fold order over the same patch set yields the same authorized `OpticEdgeReading` set | Holds (with canonical ordering) | OR-Set semantics (`hydrateConeState`, `edgeVisible`) depend only on the patch set, not fold order |
| Derivation cost confluence | Folding the same patch set under content-defined boundaries produces the same retained record set | Holds (`SelectionLeafBoundary`, `ConeSelectionIndexer`) | Content-defined chunk boundaries (`SELECTION_LEAF_BOUNDARY_BITS = 4`) make directory leaves a deterministic function of the chunk set |
| Observation cost confluence | Two states with the same authorized view incur the same physical storage reads when answering a fixed read | **Fails** under writer-global ordinals and shared directories | Hidden edges written by `'alice'` advance `'alice'`'s counter across 256-dot `OrdinalAddressPage` and 1,024-dot `OrdinalBitmapBlock` boundaries; hidden writers split shared `(direction, subject)` directories via `SelectionLeafBoundary` |

_Table 3. Separation between result confluence, derivation cost confluence and observation cost confluence. Result and derivation confluence do not imply observation cost confluence._

Consider `'alice'` writing `a -> b` (`links`) at counter 5, then writing `N` hidden edges (whether excluded by label, direction, or depth), and then writing `a -> c` (`links`) at counter `6 + N`. Even if the storage engine maintains a dedicated composite `(out, 'a', 'links')` bitmap index containing only two set bits—counter `5` and counter `6 + N`—the physical placement of those two bits is a direct function of `N`:

1. At `N = 0` or `N = 1`, counters `5` and `6`/`7` share `OrdinalBitmapBlock` 0 (`[0, 1024)`) and `OrdinalAddressPage` 0 (`[0, 256)`), costing 1 block read and 1 address-page read.
2. At `N = 260`, counter `266` crosses `CONE_DOT_PAGE_SPAN = 256` into `OrdinalAddressPage` 1, adding `+1` physical address-page read in every exclusion scope (`label`, `incoming`, `outgoing`, and `depth`).
3. At `N = 1050`, counter `1056` crosses `SELECTION_BLOCK_SPAN = 1024` into `OrdinalBitmapBlock` 1 and `OrdinalAddressPage` 4, adding `+1` bitmap block per queried index plus `+1` address-page read in every exclusion scope.
4. At `N = 3000` with 32 distinct hidden writers (`bob-00..bob-31`), three chunks (`bob-04`, `bob-10`, `bob-11`) trigger `SelectionLeafBoundary.ends(chunk)` on `out/a`, promoting `'alice'` out of the unrooted directory tail into a rooted listed leaf (`bob-04`) and adding `+1` listed-leaf read on Layout-7 `(out, 'a') ∩ label('links')`.

Because writer-global counters couple the physical block and page coordinates of visible edges to hidden writes by the same writer, any observer-visible meter coupled to physical block, leaf, or address-page reads violates noninterference regardless of bitmap intersection.

## Model C formal specification: authorization-aligned selection and dual-meter accounting

Model C restores observation-trace invariance by decoupling the **observer-visible logical meter** (which governs `ReadBudget`, `OpticReceipt`, and continuation boundaries) from the **internal physical guard meter** (which enforces exact physical storage accounting and DoS protection), paired with authorization-aligned selection and canonical edge-key resume cursors. Figure 1 shows the data and accounting flow of Model C.

```mermaid
flowchart LR
    Q["TraversalQuestion + PageContinuation"] --> C["CapturedConeBasis + EffectiveAperture"]
    C -->|"narrower or denied"| REF["RefusedObservationReceipt (records=0, prior aggregate)"]
    C -->|"authorized"| P["DualMeterTraversalPager"]
    P -->|"exact physical keys"| G["PhysicalReadGuard (internal DoS ceiling)"]
    G -->|"within ceiling"| S["Authorization-aligned index + ConeRecordStore"]
    G -->|"ceiling exceeded"| FAIL["FailedObservationReceipt (opaque cause, logical spend only)"]
    S -->|"canonical edgeKey order"| V["Authorized Visible Stream"]
    V -->|"logical records + canonical bytes"| M["Observer ReadMeter (ReadBudget + ReadAccounting)"]
    M -->|"budget ok"| R["CompletedObservationReceipt + CanonicalCursor"]
    M -->|"budget hit"| EX["BudgetExhaustedObservationReceipt (or GrantLimitedContinuedCoverage)"]
```

_Figure 1. Model C Dual-Meter execution architecture. Physical storage reads are metered and capped inside `PhysicalReadGuard`, while observer-visible receipts, budgets, and continuation cursors depend exclusively on the authorized visible stream._

### Observer-visible logical meter contract

The observer's `ReadBudget` (`records`, `bytes`, `work`) and cumulative `ReadAccounting` (`pages`, `records`, `bytes`) measure strictly deterministic quantities derived from the authorized visible trace. Listing 1 states the exact charge rules enforced by `DualMeterTraversalPager`.

```text
1. Origin admission (first positive-depth page only, when maxDepth > 0):
   charge logical records += 1 before adding origin at depth 0 to TraversalVisits.
   (Zero-depth traversals charge 0 records and 0 bytes, completing immediately.)

2. Visible edge admission (in canonical compareStrings(edgeKey) order per (expandingIndex, direction)):
   Let retained = (depth + 1 < maxDepth && !visits.has(other)) ? 1 : 0.
   Let logicalRecords = 1 + retained.
   Let logicalBytes   = valueByteLength({ from, to, label, depth, present }).
   Charge meter.charge(logicalRecords) and meter.chargeBytes(logicalBytes) ATOMICALLY BEFORE yielding
   (production `#1437` and `#1468` must check and commit logical records and bytes together so a byte-budget boundary never mutates `records` without `bytes`).
   If either check fails, emit ReadBudgetStop at the canonical cursor after the last emitted edge.

3. Page-size boundary lookahead:
   After emitting pageSize.records readings, check whether another authorized visible edge exists
   to distinguish PageSizeContinuedCoverage from CompleteCoverage.
   That visibility lookahead charges 0 logical records; the next edge is charged when the resumed page emits it.
```

_Listing 1. Formal observer-visible logical accounting rules for Model C. Every charge is a pure function of the authorized visible graph and the observer's aperture._

Under Listing 1, the two-edge `maxDepth = 1` fixture has an exact logical completion cost of `R* = 3` (`1` origin + `2` visible edges) and `124` canonical bytes (`62` bytes per `OpticEdgeReading`), identically for both `PageSize = 1` (`Page 1: 2 records / 62 bytes`, `Page 2: 1 record / 62 bytes`, cumulative `3 records / 124 bytes`) and `PageSize = 2` (`Page 1: 3 records / 124 bytes`). At `maxDepth = 2` with `a -> b`, `a -> c`, `b -> d`, the exact logical cost is `6` (`1` origin + `1` edge `a->b` + `1` queued node `b` + `1` edge `a->c` + `1` queued node `c` + `1` edge `b->d`), directly verified by the fifth test in `TraversalNoninterferenceSpike.test.ts`.

### Internal physical guard meter and exact internal accounting

Model C does not suppress, approximate, or discount physical work. Every call to `ConeRecordStorePort` passes through `PhysicalReadGuard`, which records exact counts by record kind (`node`, `directoryHead`, `directoryLeaf`, `bitmapBlock`, `addressPage`, `edge`) and checks `guard.total + amount <= maxPhysicalRecords` before issuing storage I/O. In the spike suite, `expect(executor.guard.total).toBe(store.recordReads)` passes on every single Model C run. If an adversarial graph ever exceeds the operator-configured internal `maxPhysicalRecords` DoS ceiling, execution fails closed via `PageExecution.failed` with a `FailedObservationReceipt` (`cause: 'traversal-physical-guard-exceeded'`, reporting only the observer-visible logical `records` and `bytes` already charged on the meter before the failure and including them in `aggregate`) and never exposes physical record counts or impersonates a `BudgetExhaustedObservationReceipt`.

> [!WARNING]
> **Physical-guard terminal-outcome qualification:** The 240-run spike matrix used a generous default ceiling (`maxPhysicalRecords = 100,000`), while the separate tight-guard test (`maxPhysicalRecords = 3`) demonstrated guard enforcement at a single `N` without sweeping paired-graph hidden variation across the physical exhaustion boundary. **A hidden physical budget can still become a visible disclosure through its terminal outcome** whenever hidden adjacency causes `PhysicalReadGuard` to trip at a lower threshold in one paired graph than another (for example on Layout-7 shared directories or ordinal blocks). Closing that channel requires authorization-aligned Layout-8 postings (zero extra physical reads from hidden variation) verified by paired-graph physical exhaustion threshold sweeps (`G*-1`, `G*`, `G*+1`) in `#1437` and `#1468`.

### Canonical resume cursor and captured-basis contracts

Model C replaces `ConeNeighbourhoodCursor` (`{ direction, leaf, member: GraphOrdinal, owner }`) with `CanonicalCursor` (`{ expanding, direction, afterEdgeKey }`). Because `afterEdgeKey` identifies the last emitted canonical edge key rather than a physical directory leaf or writer-scoped `GraphOrdinal`, resumed pages neither expose nor depend on physical storage layout. Captured-basis binding (`CapturedConeBasis`), per-resume re-authorization against the exact initial `revision`, `EffectiveAperture` enforcement, and cumulative `ReadPageSession` caps remain identical to `ConeReadExecutor` and `PageExecution`.

Separating physical I/O guarding from observer-visible logical budgeting preserves exact internal accounting while making every public trace field invariant under hidden mutations.

## Measured differential evidence from Docker

All measurements below were produced by running `bash scripts/run-in-docker.sh -- npx vitest run test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts test/unit/domain/services/read/ConeReadExecutor.traversalAccess.test.ts` on 2026-12-13 (34 tests passed in 7.12s: 29 existing `ConeReadExecutor.traversalAccess` tests plus 5 spike tests emitting `SPIKE_1436_MODEL_A`, `SPIKE_1436_MODEL_B`, and `SPIKE_1436_MODEL_C`).

### Unbounded completion costs across hidden counts

Table 4 reports the exact unbounded completion costs (`PageSize = 2`, `budget.records = 10000`) measured in Docker for each model, scope, writer schedule, and hidden edge count `N`. For each cell, `r` is the observer-visible `receipt.aggregate.records`, `b` is `receipt.aggregate.bytes`, and `p` is exact `store.recordReads`.

| Model | Scope | Schedule | `N = 0` (`r / b / p`) | `N = 1` (`r / b / p`) | `N = 260` (`r / b / p`) | `N = 1050` (`r / b / p`) | `N = 3000` (`r / b / p`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Model A | `label` | `distinct` | `10 / 0 / 9` | `17 / 0 / 16` | `18 / 0 / 17` | `22 / 0 / 21` | `91 / 0 / 90` |
| Model A | `label` | `interleaved` | `10 / 0 / 9` | `10 / 0 / 9` | `11 / 0 / 10` | `15 / 0 / 14` | `23 / 0 / 22` |
| Model A | `incoming`, `outgoing`, `depth` | `distinct` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` |
| Model A | `incoming`, `outgoing`, `depth` | `interleaved` | `10 / 0 / 9` | `10 / 0 / 9` | `11 / 0 / 10` | `12 / 0 / 11` | `12 / 0 / 11` |
| Model B | `label` | `distinct` | `13 / 0 / 12` | `13 / 0 / 12` | `13 / 0 / 12` | `13 / 0 / 12` | `14 / 0 / 13` |
| Model B | `label` | `interleaved` | `13 / 0 / 12` | `13 / 0 / 12` | `14 / 0 / 13` | `16 / 0 / 15` | `16 / 0 / 15` |
| Model B | `incoming`, `outgoing`, `depth` | `distinct` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` | `10 / 0 / 9` |
| Model B | `incoming`, `outgoing`, `depth` | `interleaved` | `10 / 0 / 9` | `10 / 0 / 9` | `11 / 0 / 10` | `12 / 0 / 11` | `12 / 0 / 11` |
| Model C | `label` | `distinct` | `3 / 124 / 12` | `3 / 124 / 12` | `3 / 124 / 12` | `3 / 124 / 12` | `3 / 124 / 13` |
| Model C | `label` | `interleaved` | `3 / 124 / 12` | `3 / 124 / 12` | `3 / 124 / 13` | `3 / 124 / 15` | `3 / 124 / 15` |
| Model C | `incoming`, `outgoing`, `depth` | `distinct` | `3 / 124 / 9` | `3 / 124 / 9` | `3 / 124 / 9` | `3 / 124 / 9` | `3 / 124 / 9` |
| Model C | `incoming`, `outgoing`, `depth` | `interleaved` | `3 / 124 / 9` | `3 / 124 / 9` | `3 / 124 / 10` | `3 / 124 / 11` | `3 / 124 / 11` |

_Table 4. Unbounded completion cost (`PageSize = 2`, `B = 10000`) measured in Docker across Models A, B and C. In Model C, observer-visible `records` (`3`) and `bytes` (`124`) stay completely invariant while internal `physicalReads` (`p`) accurately record every storage read._

Two sharp findings stand out in Table 4. First, in Model A (`label`, `distinct`), adding just a single hidden edge from `'bob'` (`N = 1`) jumps observer-visible records from `10` to `17` (+7 records) rather than +2: because `ConeNeighbourhoodPager` checks `walk.emitted === walk.size` before testing `TraversalRule.reads` on `'bob'`'s hidden edge, it issues a phantom `PageSizeContinuedCoverage` continuation and forces a second page that spends 5 additional records only to emit zero readings. Second, in Model B (`label`, `distinct`), Layout-7 `(out, 'a') ∩ label('links')` eliminates all hidden-label block and page scans through `N = 1050` (`r = 13`, `p = 12`), but still leaks `+1` record at `N = 3000` (`r = 14`, `p = 13`) because 32 hidden writers trigger three `SelectionLeafBoundary` splits on `out/a` (`bob-04`, `bob-10`, `bob-11`), moving `'alice'` from the unrooted tail into a rooted listed leaf.

### Threshold-budget matrix across first and resumed pages

Table 5 summarizes the 240-run threshold-budget differential matrix (`R*-1`, `R*`, `R*+1`) across both `PageSize = 1` (first page plus resumed continuation page) and `PageSize = 2` (single page) for every model, scope, and writer schedule.

| Model | Scope | Schedule | `PageSize = 1` (`R*-1 / R* / R*+1`) | `PageSize = 2` (`R*-1 / R* / R*+1`) | Mismatched runs (out of 30) | First failing hidden count `N` and mechanism |
| --- | --- | --- | --- | --- | --- | --- |
| Model A | `label` | `distinct` | `14 / 15 / 16` | `9 / 10 / 11` | 17 / 30 | `N = 1` flips `R*` and `R*+1` to `budget-exhausted` (extra `'bob'` block/page + phantom continuation); `N = 3000` also diverges at `R*-1` on `PageSize = 1` due to `out/a` directory leaf split |
| Model A | `label` | `interleaved` | `14 / 15 / 16` | `9 / 10 / 11` | 12 / 30 | `N = 260` crosses 256-dot `OrdinalAddressPage` (`R*` exhausts); `N = 1050, 3000` cross 1024-dot `OrdinalBitmapBlock` (`R*` and `R*+1` exhaust) |
| Model A | `incoming`, `outgoing`, `depth` | `distinct` | `14 / 15 / 16` | `9 / 10 / 11` | 0 / 30 each | None (distinct writer's hidden edges do not touch the queried adjacency index) |
| Model A | `incoming`, `outgoing`, `depth` | `interleaved` | `14 / 15 / 16` | `9 / 10 / 11` | 15 / 30 each | `N = 260` flips `R*-1` (Page 1 read-ahead opens page 1 on `PageSize = 1`), `R*`, and `R*+1`; `N = 1050, 3000` cross 1024-dot block boundary |
| Model B | `label` | `distinct` | `20 / 21 / 22` | `12 / 13 / 14` | 5 / 30 | `N = 1, 260, 1050` pass (0 leaks); `N = 3000` leaks `+1` listed-leaf read on `out/a`, flipping `R*` and `R*+1` (plus `R*-1` on `PageSize = 1`) |
| Model B | `label` | `interleaved` | `20 / 21 / 22` | `12 / 13 / 14` | 17 / 30 | `N = 260` crosses 256-dot page (`R*` exhausts); `N = 1050, 3000` add `+3` physical records (2 blocks + 1 address page), diverging at `R*-1`, `R*`, and `R*+1` |
| Model B | `incoming`, `outgoing`, `depth` | `distinct` | `14 / 15 / 16` | `9 / 10 / 11` | 0 / 30 each | None |
| Model B | `incoming`, `outgoing`, `depth` | `interleaved` | `14 / 15 / 16` | `9 / 10 / 11` | 15 / 30 each | Same writer-global 256-dot page and 1024-dot block splits as Model A |
| Model C | All 4 scopes (`label`, `incoming`, `outgoing`, `depth`) | `distinct` and `interleaved` | `2 / 3 / 4` | `2 / 3 / 4` | **0 / 30 each (0 / 240 total)** | None — `R*-1` always yields `budget-exhausted` (`2` records, `62` bytes); `R*` and `R*+1` always yield `completed` (`3` records, `124` bytes) across both page sizes and all hidden counts |

_Table 5. Threshold-budget differential results (`R*-1`, `R*`, `R*+1`) across first and resumed pages for Models A, B and C. Total mismatches: Model A = 74/240, Model B = 67/240, Model C = 0/240._

Every single row in Table 5 confirms the same architectural conclusion: Model C is the only candidate whose public trace stays invariant across first and resumed pages at every threshold budget.

## Bounded storage, read, memory and layout-migration cost analysis

Model C's observer-visible Dual-Meter contract can run on top of two physical index substrates: existing **Layout-7 `(direction, subject) ∩ label` intersection** (zero migration) or **Layout-8 composite `(direction, subject, label)` live edge postings** (canonical `edgeKey`-ordered content-defined leaves). Comparing their bounded storage, read, memory, and migration costs shows why Layout-8 composite postings are the right production substrate for `#1437`, while Layout-7 intersection serves only as a bounded small-degree transitional baseline.

### Substrate cost comparison

All per-record byte figures in Table 6 are derived engineering estimates grounded in `src/infrastructure/adapters/ConeSelectionCborWire.ts` (128-byte fixed block bitsets plus ~60–90 bytes of CBOR map/key metadata, 8-byte 64-bit directory masks, and mean 16-entry `SelectionLeafBoundary` leaves) and `src/infrastructure/adapters/GitConeRecordStoreAdapter.ts` (`CONE_TRIE_LAYOUT`, currently layout 7).

| Cost axis | Model C on Layout-7 `(direction, subject) ∩ label` | Model C on Layout-8 composite `(direction, subject, label)` live postings | Architectural trade-off |
| --- | --- | --- | --- |
| Storage overhead per distinct edge representative | **0 extra bytes** (reuses existing Layout-7 `out`, `in`, and `label` selection blocks and directories) | **~40–72 bytes per posting × 2 directions** (`out` and `in`), grouped into content-defined leaves of ~16–64 canonical `edgeKey` entries (~1–4 KiB per leaf); **~80–144 bytes/edge** amortized (estimate) | Layout-8 adds modest, strictly linear storage per live edge and removes the need to intersect two global selection trees on label-restricted walks |
| Physical reads per visible page (with `k` visible edges emitted, `L` authorized labels) | `1` node + `2` adj-head + `2L` label-head + `O(L · (leaves + blocks + pages))` + `2k` edge/endpoint reads; worst case suffers `O(D_label_global)` directory scans when `label(l)` spans many writers unrelated to `subject` | `1` node + `O(L · log(leafCount))` seek to `afterEdgeKey` + `O(k / entriesPerLeaf)` leaf reads + `2k` edge/endpoint reads; **0 reads** on hidden labels, hidden writers, or unrelated nodes sharing `label(l)` | Layout-8 eliminates BOTH hidden-label directory-leaf amplification (observed at `N = 3000` in Table 4) AND global `label(l)` fan-in scanning on popular labels |
| Peak working memory per page | **$O(d_{vis})$** where $d_{vis}$ is the subject's authorized visible degree in one direction (must collect and sort `(writer, counter)` ordinals into canonical `edgeKey` order before emitting) | **$O(L)$** (k-way merge cursor across at most `L` sorted label streams, holding one leaf per active label; **$O(1)$** per single-label or unfiltered stream) | Layout-8 preserves `git-warp`'s strict bounded-memory invariant even on high-degree hub nodes; Layout-7 intersection would require capping or rejecting high-degree hubs |
| Write/fold amplification per edge add or remove | Existing 3 selection index updates (`out`, `in`, `label`) + 1 liveness block update | +2 composite posting leaf updates (`(out, from, label)` and `(in, to, label)`), plus optional unfiltered `(direction, subject)` canonical posting leaf if unfiltered walks also stream canonically; untouched leaves remain shared in Git's CAS tree | Content-defined leaf boundaries (`SelectionLeafBoundary` pattern) ensure each edge fold rewrites only its target leaf (plus root on boundary insertion) |
| Layout migration cost | None (Layout 7 unchanged) | Bump `CONE_TRIE_LAYOUT` from layout 7 to layout 8 (`GitConeRecordStoreAdapter.ts`); existing layout-7 heads fail closed (`E_CONE_LAYOUT_UNSUPPORTED`) and rebuild deterministically from the authoritative Git patch history via `ConeLaneBasis` / `git-warp-v20-to-v21` migration tooling | Cone tries are clone-local derived state (`GitConeRecordStoreAdapter.ts` line 112), so layout bumps never rewrite user Git patch history |

_Table 6. Bounded storage, read, memory and migration cost comparison between Layout-7 intersection and Layout-8 composite live edge postings under Model C. Estimates are derived from `ConeSelectionCborWire.ts` and `GitConeRecordStoreAdapter.ts`._

### Why Layout-8 composite postings close the remaining physical-guard gap

Although Model C's observer-visible logical meter already delivers 0/240 public-trace mismatches on Layout-7 storage, two physical constraints make Layout-8 composite canonical edge-posting leaves essential before restoring unrestricted-degree positive-depth traversal in `#1437`:

1. **Bounded memory on hub nodes:** Layout-7 ordinals are sorted by `(writerId, counter)`, not by `edgeKey`. Emitting edges in canonical `edgeKey` order over Layout-7 requires buffering the node's authorized incident edges in memory before sorting, which violates `git-warp`'s streaming memory bound on high-degree hubs. Storing canonical `edgeKey`-sorted composite leaves lets `DualMeterTraversalPager` stream directly in canonical order with $O(L)$ working memory and seek directly to `afterEdgeKey` on resume.
2. **Zero hidden-adjacency DoS amplification:** On Layout-7, scanning `SelectionIndex.label('links')` touches every writer chunk in the entire graph that ever wrote a `'links'` edge, and 32+ hidden writers on node `'a'` split `out/a`'s directory. Under Layout-8 composite `(direction, subject, label)` postings, every directory and leaf is scoped strictly to `(direction, subject, label)` (and `(direction, subject)` for all-label walks), so hidden labels, hidden directions, hidden depths, and same-writer interleaved dot counters contribute **zero** extra physical reads to `PhysicalReadGuard`.

Adopting Model C's Dual-Meter contract on a Layout-8 composite canonical edge-posting index gives both strict observer-relative noninterference and $O(1)$-per-edge physical and memory bounds.

## Restoration matrix for #1437 and applicability to #1468

Model C establishes clear, per-mode restoration gates for [#1437](https://github.com/git-stunts/git-warp/issues/1437) so each positive-depth traversal mode is re-enabled only when backed by paired-graph noninterference conformance tests, while providing the exact same Dual-Meter architecture for restricted structural folds in [#1468](https://github.com/git-stunts/git-warp/issues/1468).

### Traversal modes restorable under Model C (#1437)

Table 7 maps every positive-depth traversal mode currently refused by `authorizeWarpRead.ts` and `ConeReadExecutor.ts` to its restoration prerequisites and required conformance evidence.

| Traversal mode | Direction and filter posture | Required substrate and runtime changes for `#1437` | Mandatory paired-graph conformance evidence before enabling |
| --- | --- | --- | --- |
| Positive-depth directional traversal (`maxDepth > 0`, all labels) | `OUT`, `IN`, or `BOTH`; `labels: ALL` | `DualMeterTraversalPager` + `CanonicalCursor` + `PhysicalReadGuard` + Layout-8 canonical `(direction, subject)` live edge postings; remove `maxDepth > 0` blanket refusal in `authorizeWarpRead.ts` for verified modes | Paired graphs differing in hidden `incoming`, `outgoing`, and `depth` edges (distinct and same-writer interleaved across 256/1024/leaf-split boundaries), first and resumed pages (`PageSize = 1, 2`), logical budgets `R*-1`, `R*`, `R*+1`, byte-budget boundaries (atomic record+byte charging), and physical-guard exhaustion sweeps (`G*-1`, `G*`, `G*+1`) |
| Positive-depth label-filtered traversal (unrestricted-label grant) | `OUT`, `IN`, or `BOTH`; `question.aperture.labels !== ALL` | Same Dual-Meter pager + Layout-8 composite `(direction, subject, label)` live postings (k-way canonical merge across `|labels|`) | Paired graphs differing in hidden `label` edges (`N ∈ {0, 1, 260, 1050, 3000}`, 32-writer leaf splits, same-writer interleaved), verifying zero phantom trailing pages, exact logical/physical meters, and identical terminal outcomes across physical-guard sweeps (`G*-1`, `G*`, `G*+1`) |
| Label-restricted traversal grant (`grant.aperture.labels !== ALL`) | `WarpTraversalReadGrant` with explicit label subset | Lift `LABEL_RESTRICTED_GRANT` refusal in `ConeReadExecutor.ts` lines 463–466 once composite `(direction, subject, label)` postings and `DualMeterTraversalPager` are live | All label-filtered paired-graph checks above (including physical-guard sweeps `G*-1`, `G*`, `G*+1`) plus grant-narrowing refusal, grant-revocation refusal, and `EffectiveAperture` rejection before cone opening |
| Resumed multi-hop traversal (`maxDepth >= 2`, cycles, converging paths) | Any authorized direction and label set, resumed across node boundaries | Canonical `TraversalVisits` ordering (deterministic because incident edges stream in canonical `edgeKey` order) + `CanonicalCursor` + cumulative `ReadAccounting` + pinned `CapturedConeBasis` | Multi-hop (`maxDepth = 2, 3`) with cycles, self-loops, converging paths, hidden depth `maxDepth + 1` edges, `GrantLimitedContinuedCoverage` resume under widened/narrowed grants, physical-guard sweeps (`G*-1`, `G*`, `G*+1`), and `guard.total === store.recordReads` |

_Table 7. Mode-by-mode restoration matrix for `#1437`. Each mode remains closed in `authorizeWarpRead.ts` and `ConeReadExecutor.ts` until its paired-graph conformance suite passes in Docker._

### Direct applicability to #1468 (restricted structural folds)

The same architectural root cause blocks structurally restricted `StructuralObserver.fold` queries (`match` narrower than `'*'`) in [#1468](https://github.com/git-stunts/git-warp/issues/1468): walking shared cone families (`n` / `e`) charges physical records for hidden subjects and hidden trie bucket splits before subject filtering. Applying Model C's pattern to `#1468` requires two aligned pieces:

1. **Authorization-aligned subject-prefix index (or canonical subject-ordered posting leaves)** so a restricted `match` pattern (for example `'task:*'`) locates authorized subjects without scanning hidden-subject family records.
2. **Dual-Meter accounting on `StructuralFoldExecution`:** keep exact internal physical accounting on `PhysicalReadGuard` (counting every cone record opened, matching `store.recordReads` with zero suppression or discounting) while charging the observer-visible `ReadBudget` (`records`, `bytes`) deterministically from the authorized visible projected subjects and canonical `valueByteLength(reading.value)` bytes.

Coordinating Layout 8 across `#1437` and `#1468` allows both restricted traversal and restricted structural folds to ship on one unified Dual-Meter noninterference contract and a single layout transition.

## Limits, open risks and maintainer ruling

This spike establishes executable evidence in an in-memory cone store (`InMemoryConeRecordStore`) and identifies three explicit boundaries that `#1437` must verify on the production Git trie adapter (`GitConeRecordStoreAdapter`) before lifting the interim refusal.

### Scope limits and remaining uncertainties

First, the spike executed against `InMemoryConeRecordStore`, which exercises the exact same `ConeLaneBasis`, `ConeSelectionIndexer`, `ConeSelectionDirectory`, `OrdinalBitmapBlock`, and `OrdinalAddressPage` domain logic as production, but does not measure Git tree-object fanout or `git fast-import` wall-clock latency for Layout-8 composite postings. Second, the storage overhead in Table 6 (`~80–144 bytes/edge` amortized for Layout-8 composite postings) is a derived estimate from `ConeSelectionCborWire.ts` rather than a benchmark over a million-edge Git repository; `#1437` must benchmark Layout-8 pack size, read amplification, and bounded migration costs on a real Git repository. Third, the spike kept `maxPhysicalRecords` as an executor parameter and ran the 240-run threshold matrix under a generous default ceiling (`100,000` records); `#1437` must both define the operator configuration and telemetry surface for `PhysicalReadGuard` and prove paired-graph noninterference directly across physical exhaustion thresholds (`G*-1`, `G*`, `G*+1`).

### Maintainer ruling and mandatory acceptance obligations for #1437 and #1468

On 2026-12-13, the maintainer **approved Model C** (authorization-aligned Layout-8 composite `(direction, subject, label)` live edge postings, canonical `edgeKey` resume cursors, and Dual-Meter accounting) as the binding design direction closing [#1436](https://github.com/git-stunts/git-warp/issues/1436). Production positive-depth traversal (`src/domain/services/read/authorizeWarpRead.ts`) and restricted structural folds (`src/domain/services/read/ConeReadExecutor.ts`) remain fail-closed until their respective implementations in [#1437](https://github.com/git-stunts/git-warp/issues/1437) and [#1468](https://github.com/git-stunts/git-warp/issues/1468) independently satisfy all six mandatory acceptance obligations:

1. **Atomic logical record and byte charging:** Check and commit observer-visible logical `records` and canonical `bytes` atomically before yielding any reading, so a byte-budget boundary never mutates `records` without `bytes`.
2. **Exact internal physical accounting:** Maintain `guard.total === store.recordReads` across every read path with zero suppression or discounting of physical storage reads.
3. **Paired-graph physical exhaustion threshold sweeps (`G*-1`, `G*`, `G*+1`):** Sweep physical guard ceilings immediately below, at, and above completion across paired graphs differing solely in unauthorized records, proving that hidden physical budgets cannot become visible outcome side channels.
4. **Identical observable terminal behavior under hidden variation:** Verify identical callbacks, emitted readings, page boundaries, continuation cursors, logical receipts, and terminal outcomes across paired graphs.
5. **Pinned-basis and cumulative resumed-page accounting:** Enforce `CapturedConeBasis` pinning and cumulative `ReadAccounting` invariance across multi-page resumes (`PageSize = 1` vs `PageSize = 2`).
6. **Real-Git verification of Layout-8 storage, read amplification, and bounded migration costs:** Measure Layout-8 composite posting storage overhead, physical read amplification, and bounded migration cost directly on `GitConeRecordStoreAdapter`.

> **Implementation note (2026-12-21, [#1437](https://github.com/git-stunts/git-warp/issues/1437)):** The postings that this document calls "Layout-8" shipped as **layout 9**, because [#1347](https://github.com/git-stunts/git-warp/issues/1347) took layout 8 for the bounded selection directories. Each list is an ordered radix-4 trie in edge key order, not a content-defined leaf chain. A list keeps the entry of a removed edge and marks it dead, because the record store never deletes a record. A second list per direction and subject holds every label. See [Edge posting lists](../topics/retained-manifests.md#edge-posting-lists) and the [recorded ruling](https://github.com/git-stunts/git-warp/issues/1437#issuecomment-7936698935).
>
> **Status update (2026-12-22, [#1437](https://github.com/git-stunts/git-warp/issues/1437)):** Positive-depth traversal is restored for every mode of Table 7, with the Dual-Meter pager over those lists. The refusals that this report names are gone: `src/domain/services/read/authorizeWarpRead.ts` is deleted, and `ConeReadExecutor.ts` no longer refuses a label-restricted grant. The Model A matrix of the spike test now requires every row to match its baseline. Restricted structural folds ([#1468](https://github.com/git-stunts/git-warp/issues/1468)) are not part of that work. See [Optic reads](../topics/optic-reads.md#observer-relative-noninterference).

## Appendices

The appendices below provide a glossary of canonical terms used throughout this spike, cited references, and production metadata for editorial tracking.

### Glossary

The terms in Table 8 define the exact noninterference, accounting, and retained-index vocabulary used throughout this spike.

| Term | Meaning |
| --- | --- |
| Authorized view | The exact set of live edges and nodes reachable from `origin` within the intersection of the requested and granted `TraversalAperture` (`EffectiveAperture`). |
| Canonical cursor | A resume position `(expandingIndex, direction, afterEdgeKey)` keyed solely by logical BFS order and canonical edge key, independent of physical directory leaves or `GraphOrdinal` positions. |
| Derivation cost confluence | The property that folding the same causal patch set in any order produces the same retained record set and content-defined leaf boundaries. |
| Dual-Meter accounting | Separating exact internal physical storage accounting (`PhysicalReadGuard`, enforcing operator DoS bounds) from the observer-visible logical `ReadBudget` (`records` and canonical `bytes` derived strictly from the authorized visible trace). |
| Observation cost confluence | The property that any two graph states presenting the same authorized view incur identical observer-visible read costs across initial and resumed pages. |
| Phantom continuation | A spurious `PageSizeContinuedCoverage` token issued when a pager stops at `pageSize` upon encountering a hidden edge before checking whether that edge is authorized, causing a resumed page to emit zero readings. |
| Writer-global ordinal | A dot `(writerId, counter)` whose counter increments across every operation emitted by `writerId`, coupling the physical dot-page and bitmap-block placement of visible edges to interleaved hidden writes by the same writer. |

_Table 8. Glossary of terms used in this design spike._

Using these canonical terms keeps the `#1437` and `#1468` specifications aligned with `docs/topics/optic-reads.md` and `docs/plans/optic-only-public-api.md`.

### References

The references below anchor the policy contracts, GitHub tracking issues, and Layout-7 source constants cited in this report.

[^1]: J. Ross, "Observer-relative noninterference and Optic reads," *git-warp documentation*, `docs/topics/optic-reads.md` and `docs/plans/optic-only-public-api.md`, 2026. Supports the binding public-trace invariance requirement across initial and resumed reads.

[^2]: J. Ross, "Design traversal that preserves observer-relative noninterference (#1436), Restore restricted traversal (#1437), and Restore restricted structural folds (#1468)," *git-stunts/git-warp GitHub Issues*, 2026. Defines the spike acceptance criteria and downstream restoration gates.

[^3]: J. Ross, "Cone record trie layout 7 and selection plane (`OrdinalGeometry`, `SelectionGeometry`, `SelectionLeafBoundary`, `ConeSelectionIndexer`, `ConeSelectionCborWire`)," *git-stunts/git-warp source*, baseline commit `9563ccb61`, 2026. Grounds the 256-dot page span, 1,024-ordinal block span, 128-byte fixed block bitsets, and 4-bit content-defined directory leaf splits.

All source references above were verified against commit `9563ccb61` before publication.

### Colophon

This spike report was written on 2026-12-13 by Antigravity (Gemini) for James Ross against `git-stunts/git-warp` commit `9563ccb61` (`@git-stunts/git-warp@20.0.0`). Every measured figure in Tables 1, 4, and 5 was captured from Docker execution of `test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts` and verified alongside `npm run typecheck`, `npm run typecheck:policy`, `npm run lint`, `npm run lint:md`, and `npm run lint:docs-topology`. Model C and its six mandatory `#1437`/`#1468` acceptance obligations were accepted by maintainer ruling on `#1436`.
