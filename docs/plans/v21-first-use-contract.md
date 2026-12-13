---
title: v21.0.0 first-use experience contract
subtitle: Application-first public surface, executable acceptance examples and substrate gap matrix
summary: Defines the binding v21.0.0 newcomer experience, five-noun root API, before/after write coordinates, three-state publication contract, plurality inspection, replica identity, retention policy, and exact substrate gaps blocking release #1253.
type: decision
audience: git-warp maintainers, API implementers and release reviewers
visibility: public
status: draft
version: 1.0.0-draft
authors: [James Ross, ChatGPT 6.3 Astra, Gemini 4 Carbon]
created: 2026-12-12T07:30:00-08:00
related: [git-stunts/git-warp#1048, git-stunts/git-warp#1052, git-stunts/git-warp#1053, git-stunts/git-warp#1055, git-stunts/git-warp#1253]
---

# v21.0.0 first-use experience contract

> [!IMPORTANT]
> Status: **Proposed release-gate specification (Phase 1); not a shipped API.** Every TypeScript and JavaScript listing in this contract describes the target `v21.0.0` application surface checked against baseline `main` at `2bb4c63ad` (`@git-stunts/git-warp@20.0.0`). No substrate implementation changes are included in this specification.

## Table of contents

- [Executive summary](#executive-summary)
- [1. Outcome, positioning and 30-second pitch](#1-outcome-positioning-and-30-second-pitch)
- [2. Package entry points and five-noun root budget](#2-package-entry-points-and-five-noun-root-budget)
- [3. Local authority, persistent replica identity, IDs and lifecycle](#3-local-authority-persistent-replica-identity-ids-and-lifecycle)
- [4. Canonical declarative Intent values and write lowering](#4-canonical-declarative-intent-values-and-write-lowering)
- [5. Write transitions, three-state publication and reconciliation](#5-write-transitions-three-state-publication-and-reconciliation)
- [6. Bounded reads, projections, live prefix scans and plurality](#6-bounded-reads-projections-live-prefix-scans-and-plurality)
- [7. Retention capacity, 100,000-commit exhaustion policy and pinning](#7-retention-capacity-100000-commit-exhaustion-policy-and-pinning)
- [8. Release scope boundaries and exact substrate gap matrix](#8-release-scope-boundaries-and-exact-substrate-gap-matrix)
- [9. Proposed Taskalisk backlog and edge changes](#9-proposed-taskalisk-backlog-and-edge-changes)
- [10. Appendices](#10-appendices)

## Executive summary

This contract locks down the application-facing first-use experience for `@git-stunts/git-warp` `v21.0.0` before the public surface freezes, making a packed-tarball first-use acceptance suite a proposed release blocker on [#1253](https://github.com/git-stunts/git-warp/issues/1253). Two truths hold at once: newcomers install `git-warp` as a version-controlled graph database inside their Git repository, while the underlying engine delivers a bounded, provenance-preserving runtime for shared causal history. The contract leads with the first truth and discloses policy, custody, and schema machinery progressively without sacrificing one ounce of bounded-cone rigor.

```mermaid
flowchart LR
  Root["@git-stunts/git-warp (5-noun root)"] --> Local["Warp.openLocal('tasks')"]
  Root --> Policy["Warp.open({ storage, graph, access })"]
  PolicyPkg["@git-stunts/git-warp/policy"] --> Policy
  Local --> Write["warp.as(actor).commit / tryCommit"]
  Policy --> Write
  Local --> Read["warp.node / nodes / at / fork"]
  Policy --> View["warp.forObserver(id, { purpose, budget })"]
  View --> Read
  Write --> Custody["Before/after coordinates + 3-state publication"]
  Read --> Cone["Bounded cone reads + Plurality inspection"]
```

_Figure 0.1. Progressive disclosure from the five-noun root API into explicit policy boundaries, dual-coordinate writes, and bounded cone reads._

| Decision | Binding `v21.0.0` ruling | Primary evidence or anchor |
| --- | --- | --- |
| Root vocabulary | Five runtime nouns (`Warp`, `Intent`, `GitStorage`, `WarpError`, `WarpObstructionError`) plus type-only exports | [Section 2](#2-package-entry-points-and-five-noun-root-budget) |
| Local entry point | `Warp.openLocal(graph, options?)` grants local process authority explicitly; `Warp.open` keeps mandatory `WarpAccessPort` | [Section 3](#3-local-authority-persistent-replica-identity-ids-and-lifecycle) |
| Replica & IDs | Persistent clone-local replica IDs with Git-safe ref encoding (no `~`), plus instance `warp.id(prefix?)` via `RandomPort` | [Section 3](#3-local-authority-persistent-replica-identity-ids-and-lifecycle) |
| Write intents | Canonical versioned `IntentDescriptor` (`git-warp.intent/v1`) with structural cross-package validation and explicit `Intent.unset()` | [Section 4](#4-canonical-declarative-intent-values-and-write-lowering) |
| Write coordinates | Retained writes expose `saved.before` (justifying observation) and `saved.after` (race-free resulting cut); no ambiguous `.coordinate` on writes | [Section 5](#5-write-transitions-three-state-publication-and-reconciliation) |
| Publication outcomes | Three-state `PublicationStatus = 'published' \| 'unpublished' \| 'unknown'` across `.commit()`, `.tryCommit()`, and `.reconcile()` | [Section 5](#5-write-transitions-three-state-publication-and-reconciliation) |
| Read parity & plurality | `.get()` strictly unwraps `.read()` (`null` only for established absence); `hasPlurality` and `.plurality()` reuse `RegisterPlurality` and `LifecyclePlurality` | [Section 6](#6-bounded-reads-projections-live-prefix-scans-and-plurality) |
| Retention policy | Bounded unpinned retention ring (4,096 transitions / 256 MiB) with explicit `warp.pin()` and a 100,000-commit witness | [Section 7](#7-retention-capacity-100000-commit-exhaustion-policy-and-pinning) |
| Release scope | Core first-use contract required in `v21.0.0`; `.diff()` and `.explain()` deferred to `v21.1.0`; custom collapse laws and exclusive conflicts deferred to `v22.0.0` | [Section 8](#8-release-scope-boundaries-and-exact-substrate-gap-matrix) |

_Table 0.1. Summary of approved rulings governing the `v21.0.0` first-use contract._

Every claimed capability in this specification requires an executable acceptance witness under [`docs/plans/v21-first-use/`](./v21-first-use/README.md) passing against the packed npm tarball before `v21.0.0` ships.

## 1. Outcome, positioning and 30-second pitch

A developer with Node.js 22 and Git — and without Rust, Wesley, custom access adapters, configuration files, existing commits, or global Git identity — must be able to install `@git-stunts/git-warp`, store connected tasks, read the present, revisit the past, inspect dependencies, and verify that Git refs hold the graph while `HEAD`, `.git/index`, and the working tree remain untouched.

### 1.1. Target README entry point

The root `README.md` for `v21.0.0` opens directly with the product promise, install command, and one runnable 30-second script sourced from the tested consumer acceptance file [`00-consumer-smoke/hello.mjs`](./v21-first-use/examples/00-consumer-smoke/hello.mjs).

```bash
npm install @git-stunts/git-warp
```

_Listing 1.1. Single-command installation with zero Rust toolchain, Wesley CLI, or code-generation prerequisites._

```js
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
import { Warp, Intent } from '@git-stunts/git-warp';

const warp = await Warp.openLocal('tasks');

// The planner creates two tasks and a dependency.
const planned = await warp.as('planner').commit([
  Intent.putNode('task:api', { title: 'Design API', status: 'todo' }),
  Intent.putNode('task:docs', { title: 'Write docs', status: 'todo' }),
  Intent.link('task:docs', 'depends-on', 'task:api'),
]);

// A different writer picks up the work.
await warp.as('james').commit(
  Intent.patchNode('task:api', { status: 'active' }),
);

// Read the present.
const now = await warp.node('task:api').get();
console.log(now.props.status); // active

// Read the past at the cut produced by the planner's commit.
const then = await warp.at(planned.after).node('task:api').get();
console.log(then.props.status); // todo

// Find everything waiting on the API.
const dependents = await warp.node('task:api')
  .edges({ direction: 'in', label: 'depends-on' })
  .get();

console.log(dependents.items.map((e) => e.from)); // ['task:docs']

await warp.close();
```

_Listing 1.2. Target 30-second `hello.mjs` journey showing multi-writer commits, present reads, historical reads at `planned.after`, incoming edge queries, and explicit Node 22 cleanup._

```bash
git for-each-ref --format='%(refname)' refs/warp/tasks/
```

_Listing 1.3. Inspecting where graph history lives inside the Git repository._

```text
refs/warp/tasks/writers/james--7f3c92ab4e10d8c3a901b2f45c678901
refs/warp/tasks/writers/planner--7f3c92ab4e10d8c3a901b2f45c678901
```

_Listing 1.4. Representative `git for-each-ref` output showing Git-safe replica-qualified writer refs outside branch history (`HEAD`, index, and working tree are unchanged by graph operations)._

Time travel, clean ref storage, and multi-writer authorship appear in the first thirty seconds without introducing category-theory prose or custom policy subclasses.

### 1.2. Non-negotiable first-use promises

The first-use CI gate enforces every boundary claim stated in the README so documentation and runtime truth cannot drift.

| Promise | Observable requirement in packed-tarball CI |
| --- | --- |
| Zero toolchain cliffs | Passes in a container with no Rust compiler, no `wesley-cli`, and no code-generation step |
| Zero local boilerplate | `00` through `06` require no user-defined `WarpAccessPort` and no config file |
| Fresh repository safety | Passes in an empty `git init` repository with unborn `HEAD`, `GIT_CONFIG_GLOBAL=/dev/null`, and no prior `package.json` |
| Worktree hygiene | Graph writes and reads make zero changes to `HEAD`, `.git/index`, or checked-out files |
| Bounded execution | Whole-state materialization trap armed throughout; zero whole-graph fallback |
| Node 22 support | `00-consumer-smoke/hello.mjs` and `.mjs` specs run unmodified on every advertised Node 22 release without experimental flags |

_Table 1.1. Hard consumer promises enforced by the Phase 3 packed-artifact acceptance gate._

Any regression in these six guarantees blocks release [#1253](https://github.com/git-stunts/git-warp/issues/1253).

## 2. Package entry points and five-noun root budget

The root package surface is curated for application developers around a five-noun design budget, while authorization, diagnostics, low-level optics, and test harnesses move to dedicated subpaths.

### 2.1. Export map and audience split

Current `main` (`2bb4c63ad`) exports 80 symbols flat from `index.ts` (including 13 leaf receipt/coverage classes and legacy `Runtime`/`Lane` types). In `v21.0.0`, the implementation retains strict internal SSTS classes while exposing five primary runtime nouns at root.

| Entry point | Primary audience | Runtime value exports |
| --- | --- | --- |
| `@git-stunts/git-warp` | Application developers | `Warp`, `Intent`, `GitStorage`, `WarpError`, `WarpObstructionError` (plus curated TypeScript `type` exports) |
| `@git-stunts/git-warp/policy` | Multi-tenant and sandboxed-agent hosts | `WarpAccessPort`, `WarpAddress`, `WarpReadGrant`, `WarpTraversalReadGrant`, `WarpWriteGrant`, `WarpAccessDenied`, `ObserverIdentity`, `Purpose`, `ReadBudget`, `PageSize`, `TraversalAperture`, `TraversalDirection`, `EdgeLabelFilter` |
| `@git-stunts/git-warp/diagnostics` | Operators and audit tooling | Receipt inspection classes (`OpticReceipt` variants, `RetainedWriteReceipt`, `UnretainedWriteReceipt`, `UnpublishedWriteReceipt`, `IndeterminateWriteReceipt`), `LoggerPort`, `EntityAdmission` diagnostics |
| `@git-stunts/git-warp/advanced` | Low-level coordinate and optic experts | `Coordinate`, formal optic/basis composition, structural folds |
| `@git-stunts/git-warp/testing` | Application and runtime test suites | `overrideWarpComposition`, deterministic clock/entropy adapters, test harnesses ([#1264](https://github.com/git-stunts/git-warp/issues/1264)) |

_Table 2.1. Target `v21.0.0` package entry-point budget across five subpaths._

Five is a design budget rather than dogma: a sixth root runtime noun (such as `Coordinate` if `Coordinate.parse()` proves routinely needed at application boundaries) may be added only with explicit maintainer sign-off and corresponding packed-smoke surface coverage.

### 2.2. Root type-only exports

Application TypeScript consumers should never need `/diagnostics` or `/policy` merely to annotate variables returned by root methods. Root `@git-stunts/git-warp` re-exports TypeScript `type` aliases for `NodeSnapshot`, `EdgeRecord`, `Page`, `ReadOutcome`, `CompletedRead`, `ObstructedRead`, `WriteOutcome`, `RetainedWrite`, `UnretainedWrite`, `UnpublishedWrite`, `IndeterminateWrite`, `PublicationStatus`, `Coordinate`, `Strand`, `Plurality`, `RegisterPlurality`, `LifecyclePlurality`, `ConcurrentValue`, `IntentDescriptor`, `ReplicaIdentity`, `WarpLocalOptions`, and `WarpOpenOptions`.

Keeping root runtime exports compact lets an application developer become productive knowing five nouns while retaining full static typing.

## 3. Local authority, persistent replica identity, IDs and lifecycle

Local ergonomics must never weaken zero-trust security boundaries, corrupt writer chains across offline clones, or violate deterministic entropy rules.

### 3.1. `Warp.openLocal()` versus `Warp.open()`

Opening a repository separates single-principal local scripts from multi-tenant services by method name so a server author cannot omit an access policy by accident.

| Method | Authority posture | Signature |
| --- | --- | --- |
| `Warp.openLocal(graph, options?)` | Explicitly grants local OS-process authority through an internal local `WarpAccessPort` with bounded default budgets | `Warp.openLocal(graph: string, options?: { at?: string \| GitStorage; readBudget?: ReadBudgetLimits; writeBudget?: WarpWriteBudget; retention?: { maxTransitions?: number; maxBytes?: number }; logger?: LoggerPort })` |
| `Warp.open(options)` | Zero implicit authority; caller MUST inject a `WarpAccessPort` that decides every write and every read | `Warp.open(options: { storage: GitStorage; graph: string; access: WarpAccessPort; logger?: LoggerPort })` |

_Table 3.1. Explicit separation between local process trust and injected policy boundaries._

`Warp.openLocal('tasks')` discovers the enclosing Git repository when `options.at` is omitted (`GitStorage.root()`), initializes graph metadata lazily without touching `HEAD`, `.git/index`, or working-tree files, and succeeds even when `HEAD` is unborn and global Git `user.name`/`user.email` are unset (internal patch commits supply deterministic non-personal committer identity when Git config has none).

### 3.2. Persistent replica identity and Git-safe ref encoding

Calling `warp.as('james')` on two offline machines must never append divergent commits to the same Git ref `refs/warp/<graph>/writers/james`. The runtime separates human/agent actor labels from physical replica writer chains and authenticated principals.

| Concept | Example | Role and trust boundary |
| --- | --- | --- |
| `actor` | `'james'` | Caller-supplied authorship label recorded in patch metadata; never proof of authentication across a trust boundary |
| `replica` | `'7f3c92ab4e10d8c3a901b2f45c678901'` | 128-bit lowercase hex clone identifier minted once via injected `RandomPort` ([#1114](https://github.com/git-stunts/git-warp/issues/1114)) |
| `writer` | `'james--7f3c92ab4e10d8c3a901b2f45c678901'` | Canonical Git-safe ref segment at `refs/warp/<graph>/writers/<writer>` |
| Authenticated principal | Verified credential in `WarpAccessPort` | Resolved by the host's access boundary; independent of `actor` |
| `observer` | `ObserverIdentity` | Standpoint governing read authorization, purpose, and budget |

_Table 3.2. Separation of actor labels, persistent replica chains, authentication, and observer standpoints._

Replica persistence and ref-format rules are binding:

1. **Git-safe encoding:** Writer ref segments use only ASCII `[a-z0-9._-]` with reversible hex escaping for non-safe actor characters (`_xHH_`) and `--` separating encoded actor and replica. The character `~` is strictly forbidden because `git-check-ref-format` prohibits `~` anywhere in a ref name, alongside `^`, `:`, `?`, `*`, `[`, `\`, `..`, `@{`, leading/trailing `.` or `/`, and `.lock` suffixes. Every encoded writer segment must pass `git check-ref-format --branch` validation.
2. **Worktree and bare repository isolation:** The replica file is stored under the per-worktree Git directory (`$GIT_DIR/warp/replica-id`), never under `$GIT_COMMON_DIR`, so two linked worktrees sharing one repository automatically hold distinct `replica` IDs and never contend on the same writer ref. Bare repositories store `$GIT_DIR/warp/replica-id` in their own `GIT_DIR`.
3. **Copied repository (`cp -r`) fence:** Beside `replica-id`, the clone records the last locally published commit OID per `(graph, writer)`. Before appending a new commit, the writer checks the current `refs/warp/<graph>/writers/<writer>` tip against its local journal record. If a copied directory synced with its twin and received a divergent remote tip on the same writer ref, the local runtime detects the divergence before writing and rotates to a fresh `replica` ID (or returns an explicit unpublished `'replica-diverged'` refusal under strict policy) instead of force-updating or corrupting the writer chain.
4. **Explicit Git synchronization refspecs:** Default `git push` and `git fetch` transfer branch refs only. Distributed sync exchanges writer chains explicitly using tested refspecs such as `git fetch origin '+refs/warp/tasks/writers/*:refs/warp/tasks/writers/*'` (or remote-tracking refs folded into the local graph). No application-managed distributed lock is required; Git's own per-ref lockfiles still serialize local ref updates.

### 3.3. Instance-scoped `warp.id()` and opaque string IDs

Node IDs remain opaque strings at the storage layer; colon prefixes such as `'task:api'` or `'pr:42'` are a query-supported convention rather than a rigid substrate hierarchy. When an application needs a fresh unique ID before constructing an atomic batch that links edges to the new node, it calls `warp.id(prefix?)` on the `Warp` instance:

```ts
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
const taskId = warp.id('task');
await warp.as('james').commit([
  Intent.putNode(taskId, { title: 'Ship v21' }),
  Intent.link(taskId, 'assigned-to', 'user:james'),
]);
```

_Listing 3.1. Pre-minting a node ID through `warp.id('task')` so both `putNode` and `link` reference it deterministically inside one atomic batch._

Making `id()` an instance method on `Warp` (instead of a static `Warp.id()`) routes entropy through `Warp`'s injected `RandomPort` ([#1114](https://github.com/git-stunts/git-warp/issues/1114)), keeping tests and replay harnesses deterministic and complying with the domain determinism gate.

### 3.4. Resource lifecycle and Node 22 compatibility

`await warp.close()` is idempotent: it stops admitting new writes and reads, cancels active streamed observations, waits for in-flight write settlement and custody cleanup to finish, and releases local file handles without modifying published Git refs or retained coordinates. Calling any read or write after `close()` fails cleanly (`E_WARP_CLOSED` / `ObstructedRead`) and writes zero refs. `Warp` also implements `[Symbol.asyncDispose]()` delegating to `close()` for Node 24+ and compiled TypeScript callers, while all Node 22 `.mjs` examples and README snippets use explicit `await warp.close()` (Node 22 lacks unflagged native `await using`, and Node 22.18 type-stripping performs no syntax transforms).

Explicit local authority, replica-safe refs, injected-entropy IDs, and deterministic close semantics keep local scripts effortless without compromising distributed correctness.

## 4. Canonical declarative Intent values and write lowering

Declarative `Intent` values are the single representation of proposed change across handwritten JavaScript, generated Wesley SDKs, CLI commands, and autonomous agents.

### 4.1. Cross-boundary canonical representation

Every supported write frontend MUST produce the same validated canonical representation and enter the same admission pipeline. Interoperability MUST NOT depend on JavaScript class identity or `instanceof` across package copies or runtime versions:

```ts
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
export type IntentDescriptor =
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'node.create'; readonly id: string; readonly props?: Readonly<Record<string, PropValue>> }
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'node.put'; readonly id: string; readonly props: Readonly<Record<string, PropValue>> }
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'node.patch'; readonly id: string; readonly props: Readonly<Record<string, PropValue | UnsetMarker>> }
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'node.remove'; readonly id: string }
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'edge.link'; readonly from: string; readonly label: string; readonly to: string }
  | { readonly schema: 'git-warp.intent/v1'; readonly kind: 'edge.unlink'; readonly from: string; readonly label: string; readonly to: string };
```

_Listing 4.1. Canonical versioned `IntentDescriptor` union validated structurally at the write boundary via `Intent.from(input)`._

`Intent.*` factories return frozen `Intent` objects whose `.toDescriptor()` / `.toJSON()` emits the canonical `IntentDescriptor`, and `commit()` / `tryCommit()` accept either `Intent` instances or structurally valid plain `IntentDescriptor` objects so generated Wesley packages and separate versions of `@git-stunts/git-warp` interoperate safely.

### 4.2. Intent factory semantics and explicit property deletion

Each factory defines exact observed-basis admission and CRDT lowering rules, including an explicit `Intent.unset()` marker so property deletion never overloads `null` or `undefined`.

| Factory | Observed-basis precondition | Lowering & concurrent settlement semantics |
| --- | --- | --- |
| `Intent.createNode(id, props?)` | Requires established absence of `id` in the writer's observed admission basis; refuses with `node-already-exists` if alive locally | Emits `NodeAdd` + `PropertySet` for each key. Offline clones that both observe absence before sync both admit lawfully and converge with plurality on sync; never claims global linearizable uniqueness |
| `Intent.putNode(id, props)` | None; creates `id` if absent or replaces the writer's observed property set if alive | Emits `NodeAdd`, `PropertySet` for keys in `props`, and `PropertyClear` for keys present on `id` in the writer's observed basis that are omitted from `props`; concurrent unseen keys written offline by another replica survive under register settlement |
| `Intent.patchNode(id, props)` | Requires `id` alive in the writer's observed admission basis; refuses with `node-absent` if absent | Emits `PropertySet` for each `PropValue` and `PropertyClear` for each key mapped to `Intent.unset()` |
| `Intent.removeNode(id)` | Requires `id` observed alive (or no-op/refusal per removal law) | Emits `NodeRemove` under `v20`/`v21` `observed-remove/node-lww-clear` |
| `Intent.link(from, label, to)` | Endpoints named as opaque string IDs; directed edge `from -label-> to` | Emits `EdgeAdd` |
| `Intent.unlink(from, label, to)` | Edge observed present | Emits `EdgeRemove` with observed edge add-dots |

_Table 4.1. Complete semantic matrix for `v21.0.0` declarative `Intent` factories._

### 4.3. Batch atomicity versus field-level settlement

A single `commit([intent1, intent2, ...])` guarantees three batch-level properties and explicitly disclaims a fourth in `v21.0.0`:

1. **Atomic admission:** All intents in the batch are validated and lowered against one captured `before` basis, or none are admitted.
2. **Atomic publication:** All lowered operations publish in one Git patch commit on the writer's ref, or none publish.
3. **Atomic visibility:** Readers either see the entire patch commit at or after `saved.after`, or none of it.
4. **Per-register concurrent settlement (NOT cross-field invariant preservation):** Concurrent writes from two offline writers to separate top-level keys (for example `{ amount: 100, currency: 'USD' }` and `{ amount: 15000, currency: 'JPY' }`) settle per register under `LWWRegister`, which can yield `{ amount: 15000, currency: 'USD' }`. Applications with indivisible multi-field invariants in `v21.0.0` MUST store the invariant as a single structured register value (for example `{ money: { amount: 100, currency: 'USD' } }`). Custom cross-field domain settlement laws are deferred to `v22.0.0`.

Clear factory preconditions, structural descriptors, and honest settlement boundaries eliminate hidden write surprises before implementation begins.

## 5. Write transitions, three-state publication and reconciliation

A write is a transition between two causal cuts whose durable publication outcome is three-valued rather than boolean.

### 5.1. Dual write coordinates (`before` and `after`)

On `main` at `2bb4c63ad`, `RetainedWriteReceipt.coordinate` (`src/domain/api/RetainedWriteReceipt.ts`) binds the **pre-write justifying observation** that `#1053` replay depends on. Changing its meaning would break `#1053`; leaving it named `.coordinate` would cause `warp.at(planned.coordinate)` to read *before* `planned` committed. Therefore, retained application write receipts drop `.coordinate` and expose both transition endpoints explicitly:

```ts
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
const saved = await warp.as('james').commit(
  Intent.patchNode('task:api', { status: 'done' }),
);

const previous = await warp.at(saved.before).node('task:api').get();
const current = await warp.at(saved.after).node('task:api').get();
```

_Listing 5.1. Reading both sides of a write transition via `saved.before` (justifying observation basis) and `saved.after` (exact resulting causal cut)._

`saved.after` MUST be constructed deterministically from `saved.before`'s frontier plus this write's published commit (`afterFrontier = withWriterTip(beforeFrontier, writer, publishedCommit)`) and retained as a pinned/ring-managed cone basis during settlement. Re-sampling live Git refs after publication is forbidden because another concurrent writer or `git fetch` could advance the graph between publication and sampling. Read receipts continue to expose a single `.coordinate` when retained.

### 5.2. Three-state publication, `.commit()` vs `.tryCommit()`, and reconciliation

Publication is a three-state fact (`type PublicationStatus = 'published' | 'unpublished' | 'unknown'`), aligning directly with `src/domain/api/IndeterminateWriteReceipt.ts` (`publication: WritePublication | null`) and `src/domain/services/write/ConeWriteSettlement.ts`:

| Outcome `status` | `publicationStatus` | Safe for blind retry? | `.tryCommit()` return | `.commit()` behavior |
| --- | --- | --- | --- | --- |
| `'retained'` | `'published'` | No (already applied) | `RetainedWrite` (`before`, `after`, `publication`, `receipt`) | Returns `RetainedWrite` |
| `'unretained'` | `'published'` | No (already published; retention failed) | `UnretainedWrite` (`publication`, `retentionReason`, `receipt`) | Throws `WarpObstructionError` with `publicationStatus: 'published'` and full `receipt` |
| `'indeterminate'` (verified chain commit) | `'published'` | No (already published; settlement unknown) | `IndeterminateWrite` (`attempt`, `publication`, `requirement`, `receipt`) | Throws `WarpObstructionError` with `publicationStatus: 'published'` and full `receipt` |
| `'indeterminate'` (unverified publication) | `'unknown'` | No (must reconcile first) | `IndeterminateWrite` (`attempt`, `publication: null`, `requirement`, `receipt`) | Throws `WarpObstructionError` with `publicationStatus: 'unknown'` and full `receipt` |
| `'unpublished'` | `'unpublished'` | Only when error cause permits (for example transient store unavailability, not policy denial) | `UnpublishedWrite` (`cause`, `repairHints`, `receipt`) | Throws `WarpObstructionError` with `publicationStatus: 'unpublished'` and full `receipt` |

_Table 5.1. Exact mapping between write outcome variants, three-state `PublicationStatus`, retry safety, `.tryCommit()`, and `.commit()`._

Reconciliation lives directly on the ergonomic writer handle so callers resolve indeterminate writes without dropping down to internal APIs:

```ts
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
const writer = warp.as('james');
const outcome = await writer.tryCommit(
  Intent.patchNode('task:api', { status: 'active' }),
);

if (outcome.status === 'indeterminate') {
  const resolved = await writer.reconcile(outcome);
  console.log(resolved?.status, resolved?.publicationStatus);
}
```

_Listing 5.2. Non-throwing write execution and reconciliation through `writer.tryCommit()` and `writer.reconcile()`._

Separating `before`/`after` coordinates and three-state publication status makes both time travel and crash recovery unambiguous.

## 6. Bounded reads, projections, live prefix scans and plurality

Ergonomic reads and evidence-bearing reads execute the exact same bounded cone path, preserve the distinction between absence and obstruction, and reuse `git-warp`'s existing `Plurality` model.

### 6.1. Strict semantic parity between `.get()` and `.read()`

`.get()` executes `.read()` and unwraps the result. It MUST NEVER return `null` when the runtime cannot establish absence.

| Condition | `.read()` outcome | `.get()` behavior |
| --- | --- | --- |
| Node or property found | `{ ok: true, status: 'completed', value: NodeSnapshot, receipt }` | Returns `NodeSnapshot` (carrying `.receipt`) |
| Established absence | `{ ok: true, status: 'completed', value: null, receipt }` | Returns `null` |
| Access denied | `{ ok: false, status: 'refused', receipt }` | Throws `WarpObstructionError` carrying `.receipt` |
| Budget exhausted | `{ ok: false, status: 'budget-exhausted', receipt }` | Throws `WarpObstructionError` carrying `.receipt` |
| Missing bounded basis | `{ ok: false, status: 'missing-basis', receipt }` | Throws `WarpObstructionError` carrying `.receipt` |
| Evicted or unavailable coordinate | `{ ok: false, status: 'unavailable-coordinate', receipt }` | Throws `WarpObstructionError` carrying `.receipt` |
| Operational or corruption failure | `{ ok: false, status: 'failed', receipt }` | Throws `WarpObstructionError` carrying `.receipt` |

_Table 6.1. Exact parity law between `.read()` and `.get()`. Every successful snapshot exposes `.receipt` so callers never execute a read twice for provenance._

### 6.2. Complete bounded node snapshots, projection and live prefix scans

A single logical node can contain arbitrarily many properties or large payloads, so `warp.node(id).get()` promises **a complete `NodeSnapshot` within the applicable `ReadBudget`, or an explicit `'budget-exhausted'` obstruction** — avoiding N+1 per-property calls on ordinary nodes without falsely claiming unbounded physical work is free.

1. **Full node snapshot:** `await warp.node('task:api').get()` returns `{ id, props, hasPlurality, receipt }` (or `null` when absent).
2. **Explicit projection:** `await warp.node('task:api').select('title', 'status').get()` reads only the named properties and charges byte budget only for selected registers.
3. **Live prefix scans:** `await warp.nodes({ prefix: 'task:', limit: 20, after? }).get()` scans live node IDs matching `prefix` through the Roaring/trie selection plane ([#816](https://github.com/git-stunts/git-warp/issues/816)) and hydrates current properties for the returned page within `ReadBudget`, returning `Page<NodeSnapshot>` (`{ items, next, receipt }`). `limit` caps returned items while `ReadBudget` (`records`, `bytes`, `work`) independently caps physical scan cost; callers can also stream pages via `for await (const node of warp.nodes({ prefix: 'task:' }))`.
4. **Neighborhood and restricted traversal:** `warp.node(id).edges({ direction: 'in' | 'out' | 'both', label?, limit?, after? })` returns `Page<EdgeRecord>`, and positive-depth traversal follows [#1437](https://github.com/git-stunts/git-warp/issues/1437) once noninterference verification closes.
5. **Zero-codegen schema validation:** `warp.node(id).decode(decoder).get()` accepts any `{ parse(input): T }` or Standard Schema validator, narrowing `props` to `T` and returning a typed `'validation-failed'` obstruction (or throwing `WarpObstructionError` on `.get()`) when stored data does not match.

### 6.3. Plurality inspection using existing domain vocabulary

`git-warp` already models concurrent races in `src/domain/services/cone/ConeConcurrency.ts`, `src/domain/api/RegisterPlurality.ts`, and `src/domain/api/LifecyclePlurality.ts`. This contract adopts that vocabulary verbatim — **no `contenders`, `hasConflicts`, or `hasConcurrentWrites` aliases exist on the public API**:

- `NodeSnapshot.hasPlurality: boolean` is derived in $O(1)$ from `ConeConcurrencyHint` (`hint.racedKeys.length > 0 || hint.lifecycleRaced`) without decoding deferred concurrency sets when no race occurred.
- `await warp.node(id).prop(key).plurality().get()` returns `RegisterPlurality | null` (`{ kind: 'register', subject, key, winner, siblings, overflow, causality }`).
- `await warp.node(id).plurality().get()` returns `Page<RegisterPlurality | LifecyclePlurality>` (`{ items, next, receipt }`), covering both property races and concurrent remove-versus-edit lifecycle races.
- **Orthogonal completeness signals:** Pagination exhaustion (`page.next === null`) is strictly separate from counted evidence eviction (`race.overflow > 0`) and causal certainty (`race.causality === 'observed' | 'underdetermined'`). A final page (`next: null`) with `overflow: 3` honestly tells the caller that pagination ended while three additional concurrent siblings were evicted past the retention cap.

Reusing `Plurality`, `RegisterPlurality`, and `LifecyclePlurality` collects the full dividend of the existing concurrency substrate without inventing duplicate terminology.

## 7. Retention capacity, 100,000-commit exhaustion policy and pinning

Automatic retention of `before` and `after` write coordinates must remain $O(1)$-bounded in Git ref count and storage across long-lived repositories, with an explicit failure contract when historical evidence ages out.

### 7.1. Unpinned retention ring and 100,000th-commit behavior

Local and policy-opened handles share one bounded retention architecture aligned with observation custody ([#1067](https://github.com/git-stunts/git-warp/issues/1067)) and write-outcome retention ([#1074](https://github.com/git-stunts/git-warp/issues/1074)):

1. **Default unpinned ring budget:** Each clone retains at most **4,096 unpinned write transitions** or **256 MiB of retained custody and historical cone-root slices** per graph, whichever ceiling arrives first. Older unpinned coordinates evict in strict FIFO finalization order.
2. **What happens on the 100,000th commit:** Because the unpinned retention ring sweeps oldest entries FIFO and geometric repack ([#1041](https://github.com/git-stunts/git-warp/issues/1041)) bounds packfile count, commit #100,000 completes normally, writes a constant number of Git refs, and returns fresh retained `saved.before` and `saved.after` coordinates for transition #100,000.
3. **Reading an evicted coordinate:** Calling `warp.at(evictedCoord).node(id).read()` MUST return `{ ok: false, status: 'unavailable-coordinate', receipt }` (with actionable policy-safe guidance), and `.get()` MUST throw `WarpObstructionError`. The runtime MUST NEVER return `null` (falsely claiming absence) and MUST NEVER fall back to unbounded full-history replay.
4. **Hard pin-quota exhaustion:** Explicit pins count against a separate configurable pin ceiling (default 256 named pins / 256 MiB pinned payload). If caller policy configures zero unpinned ring capacity or fills a hard retention ceiling where custody cannot allocate a slot, publication still succeeds and returns `UnretainedWrite` (`publicationStatus: 'published'`, `retentionReason: 'retention-capacity-exhausted'`).

### 7.2. Explicit pinning (`warp.pin` and `warp.unpin`)

Callers that need a historical coordinate to survive beyond the 4,096-transition unpinned ring pin it explicitly by name:

```ts
// Target v21.0.0 contract (not yet shipped on main at 2bb4c63ad).
await warp.pin(planned.after, { name: 'before-migration' });
// Survives FIFO eviction and `git gc --prune=now` until explicitly released:
await warp.unpin('before-migration');
```

_Listing 7.1. Explicit coordinate pinning and release backed by dedicated Git retention anchors under `refs/warp/<graph>/pins/<name>`._

Before `#1253` closes, an automated 100,000-commit witness (extending [#1320](https://github.com/git-stunts/git-warp/issues/1320)) MUST measure ref count, disk bytes, commit latency, FIFO eviction of unpinned coordinates, `'unavailable-coordinate'` refusal on evicted cuts, and survival of pinned coordinates across `git gc --prune=now`.

## 8. Release scope boundaries and exact substrate gap matrix

Freezing the `v21.0.0` release line requires separating mandatory first-use capabilities from `v21.1.0` and `v22.0.0` roadmap features and mapping every mandatory item directly onto `main` at `2bb4c63ad`.

### 8.1. Scope split across `v21.0`, `v21.1` and `v22.0`

No fictional placeholder union members may be added in `v21.0` for deferred `v22.0` features. In `v21.0`, `ReadOutcome<T>` is `CompletedRead<T> | ObstructedRead` with stable `status` categories; adding a top-level `UnresolvedConflict` outcome variant is reserved for the `v22.0` major release so exhaustive TypeScript switches on `v21.x` never break in minor updates.

| Capability | Target release | Decision & rationale |
| --- | --- | --- |
| `Warp.openLocal()` and `Warp.open()` split | `v21.0.0` | Required; eliminates 25-line local IAM boilerplate while keeping server trust explicit |
| Five-noun root & `/policy` subpath | `v21.0.0` | Required; cuts root barrel from 80 symbols to five core runtime nouns |
| Canonical versioned `Intent` values & `warp.id()` | `v21.0.0` | Required; unified write frontend across JS/TS, CLI, and isolated Wesley SDKs |
| Complete bounded `NodeSnapshot` reads & `.select()` | `v21.0.0` | Required; eliminates N+1 per-property reads while enforcing `ReadBudget` |
| Live prefix scans (`warp.nodes({ prefix, limit })`) | `v21.0.0` | Required; bounded selection over `#816` returning current properties |
| Historical reads (`warp.at(coord)`) + `before`/`after` write coordinates + `pin`/`unpin` | `v21.0.0` | Required; core 30-second pitch and race-free write transition contract |
| Three-state `PublicationStatus` + `.commit()` / `.tryCommit()` / `.reconcile()` | `v21.0.0` | Required; prevents double-write retries on unretained/indeterminate outcomes |
| Plurality inspection (`hasPlurality`, `.plurality()`) | `v21.0.0` | Required; surfaces existing `RegisterPlurality` and `LifecyclePlurality` with `overflow` & `causality` |
| Persistent replica identity (Git-safe refs, worktree/bare/copy safe) | `v21.0.0` | Required; prevents multi-clone writer-chain equivocation |
| Packed-artifact First-Use CI gate (`00` + `01`–`09`, Wesley isolated) | `v21.0.0` | Required release blocker on `#1253` |
| Bounded `warp.diff(before, after)` | `v21.1.0` | Deferred; requires trie-diffing across two retained `#817` cone roots without blocking `v21.0.0` |
| Property provenance `.prop(k).explain()` | `v21.1.0` | Deferred; builds on `#1334` predecessor DAG links after `v21.0.0` ships |
| Custom domain settlement laws & exclusive unresolved conflicts | `v22.0.0` | Deferred; belongs to the `v22.0.0` witnessed-merge milestone |

_Table 8.1. Binding release-scope partition across `v21.0.0`, `v21.1.0`, and `v22.0.0`._

### 8.2. Exact substrate gap matrix against `main` (`2bb4c63ad`)

Every row below was verified directly against tracked source files at `2bb4c63ad` and open `#1052` PRs `#1439`–`#1443`.

| # | Contract capability | Current state on `main` (`2bb4c63ad`) | Gap classification | Proposed owner |
| --- | --- | --- | --- | --- |
| G1 | Five-noun root barrel & `/policy` subpath | `index.ts` exports 80 symbols including `Runtime`, `Lane`, and 13 leaf receipt/coverage classes; `package.json`, `jsr.json`, `tsconfig.publish.json`, and `scripts/smoke-packed-artifact.sh` have no `/policy` subpath | Public surface & packaging refactor | New Issue D |
| G2 | `Warp.openLocal()`, `close()` / `Symbol.asyncDispose`, unborn `HEAD` & missing Git identity | `src/application/Warp.ts` requires `WarpAddress` + `WarpAccessPort`; no shipped local access port; no `[Symbol.asyncDispose]()` | Application facade + Git adapter verification | New Issue C |
| G3 | Persistent replica identity (`{ actor, replica, writer }`), worktree/bare/copy fencing | `Warp.as(writer)` passes caller string straight to `refs/warp/<graph>/writers/<writer>`; two offline clones using `'james'` collide | New storage & identity capability (`RandomPort`, `$GIT_DIR/warp/replica-id`, copy fence) | New Issue B |
| G4 | Instance `warp.id(prefix?)` via injected `RandomPort` | `RandomPort` exists (`#1114` tracks remaining ambient mints); `Warp` exposes no `id()` method | Small application/domain addition | New Issue A |
| G5 | Canonical versioned `IntentDescriptor`, structural validation & `createNode`/`putNode`/`patchNode`/`Intent.unset()`/`link`/`unlink` | `src/domain/api/Intent.ts` has `node.add`, `node.remove`, `property.set`, `entity.add`, `edge.add`, `edge.remove`; no `property.clear`/`Intent.unset()`, no observed-key replacement (`putNode`), no admission absence check (`createNode`), no cross-package plain-descriptor admission | Core write-lowering & patch-op extension | New Issue A |
| G6 | Dual write coordinates (`saved.before`, `saved.after`), race-free post-write cut & `pin`/`unpin` | `src/domain/api/RetainedWriteReceipt.ts` and `src/domain/services/write/ConeWriteSettlement.ts` bind `.coordinate` only to pre-write justifying observation; writes do not retain a race-free post-write cone root; `#1053` assumes single `.coordinate` | Major custody & cone-settlement extension (amends `#1053`) | Amended `#1053` |
| G7 | Three-state `PublicationStatus` + `.commit()` / `.tryCommit()` / `.reconcile()` + `WarpObstructionError` | `RetainedWriteReceipt`, `UnretainedWriteReceipt`, `UnpublishedWriteReceipt`, and `IndeterminateWriteReceipt` exist; `AuthoredWarp` exposes `execute`/`reconcile` without unified `publicationStatus` or throwing `.commit()` | Application & domain receipt surface alignment | New Issue C |
| G8 | Complete bounded `NodeSnapshot` reads (`.get()` / `.read()`, `.select()`) & `.decode()` | `src/domain/services/read/ConeExactReader.ts` already loads full `ConeNodeRecord` in 1 lookup but discards `props` when `key === null` (`OpticReading.ts` forces `value: null`); `OpticQuery.read()` returns `AsyncIterable` `OpticObservation` | Read executor & ergonomic API refactor | New Issue D |
| G9 | Live prefix node scan (`warp.nodes({ prefix, limit, after })`) | PR `#1439` (`feat/1052-paged-inventory`) scans creation-time `EntityAdmission` across all namespaces without current properties; needs `#816` Roaring/trie live node selection + batch hydration | New bounded index query over `#816` | New Issue D |
| G10 | Plurality inspection (`hasPlurality`, `.prop(k).plurality()`, `.node(id).plurality()`) | `ConeConcurrency.ts`, `ConeConcurrencyHint`, `RegisterPlurality.ts`, and `LifecyclePlurality.ts` already exist on `main`; not yet exposed as dedicated bounded queries or `NodeSnapshot.hasPlurality` | Thin bounded query exposure over `ConeConcurrency` | New Issue D |
| G11 | 100,000-commit retention-ring turnover witness & packed-artifact First-Use CI gate (`00`–`09`) | `#1320` tracks 100k write measurement without retention-ring eviction/pin witness; `scripts/smoke-packed-artifact.sh` tests legacy `v19` subpaths and `repair --action materialization` | Witness suite & CI release gate blocking `#1253` | New Issues E & F |

_Table 8.2. Exact substrate gap matrix mapping each `v21.0.0` contract capability to tracked code on `main` (`2bb4c63ad`)._

Separating thin facade alignment (G1, G2, G4, G7, G10) from true storage, custody, and index work (G3, G5, G6, G8, G9, G11) prevents Phase 2 implementation slices from silently colliding or hiding scope.

### 8.3. Living documentation deletion and rewrite manifest

Living documentation under `README.md`, `ARCHITECTURE.md`, `docs/topics/`, and `docs/migrations/` describes only behavior shipped on `main` (`DOCUMENTATION_STANDARDS.md`) and is enforced by `docs/topics/catalog.yaml` and `.continuum/release.yml`, so these changes land in Phase 2 and Phase 3 alongside runtime implementation under [#1055](https://github.com/git-stunts/git-warp/issues/1055) rather than in the Phase 1 specification PR.

| Disposition | Files affected | Target change |
| --- | --- | --- |
| Deleted in PR `#1448` | `docs/plans/v20.0.0/*` through `docs/plans/v22.0.0/*`, `docs/plans/streaming-indexed-recursive-warp.md`, `docs/plans/worldline-dot-mints.md`, `docs/plans/docker-tracked-context.md`, `docs/plans/public-surface-guard.md`, `docs/topics/observers.md`, `docs/topics/querying.md`, `docs/topics/entity-admission-inventory.md`, `docs/topics/unmaterialized-intents.md`, `docs/topics/v19-1-performance-architecture-witness.md`, `docs/operations/session-event-conformance.md` | Removed 18 dead or superseded plan, topic, and retired conformance pages directly from the tree along with their `catalog.yaml` entries |
| Delete in Issue D (when `v19` CI scripts retire) | `docs/topics/api/README.md`, `docs/topics/vocabulary.generated.md` | Currently asserted on disk by `scripts/RunV19AcceptanceGates.ts` (`Gate 5f`), `scripts/V19VocabularyArtifacts.ts` (`Gate 5b`), and unit tests; delete alongside those `v19` gate scripts |
| Rewrite under `#1055` | `README.md`, `docs/topics/getting-started.md`, `docs/topics/optic-reads.md`, `docs/topics/strands.md`, `docs/topics/sync.md`, `docs/topics/cli.md`, `docs/topics/troubleshooting.md`, `docs/topics/reference.md`, `docs/migrations/v21/README.md`, `ARCHITECTURE.md`, `ROADMAP.md` | Cut `README.md` to ~150 lines sourced from `00-consumer-smoke/hello.mjs`, add a `policy-and-access.md` topic page for `@git-stunts/git-warp/policy`, move contributor Docker/`prepare` internals to `CONTRIBUTING.md` and frontier capacity math to `docs/operations/README.md`, update `docs/migrations/v21/README.md` from `execute()`/`Lane.observe()` to `.commit()`/`before`/`after`/replica refs, replace the `Runtime`/`Lane` diagram in `ARCHITECTURE.md`, and regenerate `ROADMAP.md` |

_Table 8.3. Phase 2 and Phase 3 living documentation deletion and rewrite manifest tracked under `#1055`._

Explicitly retiring stale `v18` and `v19` learning pages prevents `v21.0.0` from shipping contradictory documentation alongside the new five-noun surface.

## 9. Proposed Taskalisk backlog and edge changes

Under Taskalisk's *Propose, then apply* rule, no GitHub issues or `.blocked_by` edges are created or modified by this specification PR; the table below records the exact proposed graph changes for maintainer review before applying them.

| Proposal | Kind / Milestone | Proposed `.blocked_by` | Unlocks / Role |
| --- | --- | --- | --- |
| Amend `git-stunts/git-warp#1053` | Existing `feature` (`v21.0.0`) | Keep `[#1049, #1052, #1067, #1072]` | Dual `before`/`after` write coordinates, race-free post-write cut, and `pin`/`unpin` |
| Amend `git-stunts/git-warp#1055` | Existing `task` (`v21.0.0`) | Add New Issue D, New Issue F | Re-scope `README.md` and `docs/topics/getting-started.md` to source directly from tested `00`–`09` examples |
| New Issue A | `feature` (`v21.0.0`) | `[git-stunts/git-warp#1114]` | Canonical `IntentDescriptor` (`git-warp.intent/v1`), `createNode`/`putNode`/`patchNode`/`Intent.unset()`/`link`/`unlink`, and `warp.id()` |
| New Issue B | `feature` (`v21.0.0`) | `[git-stunts/git-warp#1114]` | Persistent replica identity (`{ actor, replica, writer }`), Git-safe encoding, worktree/bare/copy divergence fence |
| New Issue C | `feature` (`v21.0.0`) | `[git-stunts/git-warp#1053, Issue A, Issue B]` | Three-state `PublicationStatus`, `.commit()` / `.tryCommit()` / `.reconcile()`, `WarpObstructionError`, and `Warp.openLocal()` |
| New Issue D | `feature` (`v21.0.0`) | `[git-stunts/git-warp#1052, git-stunts/git-warp#816]` | Five-noun root + `/policy`, bounded `NodeSnapshot` / `.select()` / `.decode()`, live `warp.nodes({ prefix })`, and `hasPlurality` / `.plurality()` |
| New Issue E | `task` (`v21.0.0`) | `[git-stunts/git-warp#1053, git-stunts/git-warp#1320]` | 100,000-commit retention-ring eviction, `'unavailable-coordinate'` refusal, and `pin()` survival witness |
| New Issue F | `task` (`v21.0.0`) | `[Issue C, Issue D, Issue E, git-stunts/git-warp#1437]` | Packed-artifact First-Use CI acceptance gate (`00` consumer smoke + `01`–`08` + isolated `09-wesley.ts`); **blocks `#1253`** |
| Deferred Issue G | `feature` (`v21.1.0`) | `[git-stunts/git-warp#817, git-stunts/git-warp#1053]` | Bounded `warp.diff(before, after)` over retained cone roots |
| Deferred Issue H | `feature` (`v21.1.0`) | `[git-stunts/git-warp#1334, Issue D]` | Bounded `.prop(k).explain()` provenance chain walk |

_Table 9.1. Proposed Taskalisk issues and edge changes awaiting explicit maintainer approval before creation._

Once approved, adding edge `Issue F -> git-stunts/git-warp#1253` makes the packed-artifact First-Use acceptance suite a machine-enforced release gate for `v21.0.0`.

## 10. Appendices

This section defines canonical terminology used across the contract and records how the specification was produced.

### 10.1. Glossary

| Term | Meaning |
| --- | --- |
| **Actor** | Human or agent name supplied to `warp.as(actor)`; recorded as authorship metadata and distinct from physical replica identity and authentication credentials |
| **After coordinate (`saved.after`)** | Opaque `Coordinate` identifying the exact causal cut produced by applying a retained write's published commit onto `saved.before` without re-sampling live refs |
| **Before coordinate (`saved.before`)** | Opaque `Coordinate` identifying the pre-write observation basis that justified admitting a retained write (preserved for `#1053` custody replay) |
| **Braid** | Composition of multiple strands/lanes (`v22.0.0`); distinct from `Plurality`, which occurs whenever ordinary offline writers race |
| **IntentDescriptor** | Canonical versioned plain-object write schema (`git-warp.intent/v1`) validated structurally across package and Wesley boundaries |
| **Obstruction** | Explicit non-data outcome (`refused`, `budget-exhausted`, `missing-basis`, `unavailable-coordinate`, `failed`) returned by `.read()` and thrown as `WarpObstructionError` by `.get()` |
| **Plurality** | Existing `git-warp` evidence model (`RegisterPlurality`, `LifecyclePlurality`) recording concurrent `siblings`, `overflow` count, and `causality` (`'observed' \| 'underdetermined'`) |
| **Replica** | Persistent clone-local 128-bit hex identifier persisted in `$GIT_DIR/warp/replica-id` so independent clones and worktrees write to disjoint Git refs |
| **Strand** | Independent line of speculative history forked from a coordinate (`warp.fork(name, { from })`) that can be previewed and settled onto mainline |

_Table 10.1. Canonical terms for the `v21.0.0` first-use contract._

All terminology aligns with existing runtime nouns and eliminates duplicate labels introduced during exploratory drafts.

### 10.2. Colophon

This contract was authored on 2026-12-12 by James Ross, ChatGPT 6.3 Astra, and Gemini 4 Carbon against baseline `main` commit `2bb4c63ad`, following `~/.agents/DOCUMENTATION_STANDARDS.md`, `~/.agents/MARKDOWN.md`, and `AGENTS.md`, and verified with `wide-md --check`, `npm run lint:md`, `npm run lint:md:code`, `npm run lint:docs-topology`, and `npm run lint:machine-paths`. These pages are agent-drafted and pending human editorial review and maintainer approval of the proposed Taskalisk edits.
