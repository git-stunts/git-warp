---
title: git-warp architecture
summary: Explains how git-warp is structured internally across its hexagonal domain, ports, and Git-backed infrastructure adapters.
type: explanation
visibility: public
created: 2026-01-07T19:47:00-08:00
---

# git-warp architecture

This document explains how `git-warp` is structured internally.

If you are learning the product for the first time, start with:

- [README.md](README.md)
- [Getting started](docs/topics/getting-started.md)
- [Optic reads](docs/topics/optic-reads.md)

## Release posture

`v20.0.0` retains the Runtime, Lane, Intent, Observer, Observation, Reading and Receipt application grammar. Supported node/edge byte attachments use Runtime-owned staging, ordered writes, metadata observations and cancellable streams. Their bounded retained-history projection is not a new indexed storage format or recursive graph ownership.

Node membership remains observed-remove; qualifying removals immediately advance a node-wide LWW property clear. Adds cannot restore older cleared values, even when concurrent membership survives. Readers and writers must upgrade together: old clients are not fenced and can replay the same history differently. Preserve historical interpreter identity and regenerate derived bases/checkpoints. Current state is `full-v7`, materialization descriptors use schema 8, lifecycle shards and receipts use schema 3 (schema 2 roots are still read), and public receipts identify `observed-remove/node-lww-clear`.

Membership compaction retires no evidence. Property GC can reclaim dominated payloads while retaining clear witnesses, without promising constant total metadata memory or erasing Git history. Automatic GC remains disabled by default. Omitted checkpoint policy still defaults to `{ every: 64 }`; `null` opts out. The Entity surface and admission inventory remain unofficial, unstable previews.

Bounded Git history streams, trie write waves and compound git-cas generations preserve patch, trie-page, index-root and materialization identity. Their historical [v19.1.0 performance witness](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/v19-1-performance-architecture-witness.md) remains applicable to that measured release. See [CHANGELOG.md](CHANGELOG.md), [v20 upgrade guidance](docs/migrations/v19/public-api.md#upgrade-v19-to-v20) and [property reclamation](docs/topics/property-reclamation.md) for the current compatibility and memory boundaries. The map below describes implementation, not later-roadmap storage or merge capabilities.

## System map

```text
┌──────────────────────────────────────────────────┐
│ Runtime.open() -> Runtime -> Lane                │
│ Intent · Observer · Observation                  │
│ Reading · Receipt                                │
├──────────────────────────────────────────────────┤
│ Runtime-owned storage composition                │
│ GitStorage.open() behind the Runtime boundary    │
├──────────┬───────────┬────────────┬──────────────┤
│  Query   │  Patch    │ Materialize│    Sync      │
│Controller│Controller │ Controller │  Controller  │
│  Strand  │Checkpoint │ Provenance │ Comparison   │
├──────────┴───────────┴────────────┴──────────────┤
│ Domain services and semantic storage ports       │
│ CorePersistence · RuntimeStorageProviderPort     │
├───────────────────────┬──────────────────────────┤
│ GitTimelineHistory    │ GitCasRepositoryAdapter  │
│ Adapter               │ content/cache/retention  │
├───────────────────────┼──────────────────────────┤
│ @git-stunts/plumbing  │ @git-stunts/git-cas      │
└───────────────────────┴──────────────────────────┘
```

## Architectural principles

### Hexagonal architecture

Domain code (`src/domain/`) never imports infrastructure or Node globals. All I/O goes through ports. Adapters wire ports to Git, the filesystem, Node, Bun, Deno, or the browser.

### Admission architecture (Paper VII)

The system decomposes into three moments:

- **Commitment** — admits plural claims into frontier-relative truth
- **Folding** — re-expresses admitted history (checkpoints, materialization)
- **Revelation** — exposes truth under bounded rights (queries, observers)

`Runtime.open()` gives application code a `Runtime` handle. `runtime.lane(name)` opens one named admitted causal lane without exposing the internal worldline, graph, persistence, or CAS vocabulary.

### Graph-shaped readings

git-warp does not treat a materialized graph as substrate truth. Witnessed causal history is the authority. A graph-shaped value is an observer-relative reading over that history, and it is valid only for the basis, aperture, law, projection, support obligations, rights posture, budget posture, and witness posture it names.

The public direction is:

```text
bounded causal basis
+ optic law
+ observer aperture
+ support obligations
+ capability, budget, and evidence posture
-> witnessed reading artifact
```

Git object IDs, CAS hashes, retained payload hashes, commitment roots, proof references, basis identities, and semantic reading identities must stay separate. A byte hash identifies bytes; it does not answer a semantic question by itself. Keep semantic read identity in the owning runtime object or generated reference, not in ad hoc prose.

Adapters and CLI commands must not hide full-materialization fallback, missing witnesses, missing rights evidence, or budget limits. Missing support is an obstruction, residual posture, redaction, plurality, or rehydration requirement, not a cache miss to paper over.

### Systems-Style TypeScript (SSTS)

The engineering standard for this codebase. Key rules:

- Runtime truth wins over type annotations
- Domain concepts are classes, not interfaces or typedefs
- Validation at boundaries and constructors
- `instanceof` dispatch over tag switching
- No `any`, no `unknown` (outside parsers), no `as` (outside boundaries)
- One file per concept, 500 LOC max
- Tests are the spec

Full standard: [Systems-Style TypeScript](docs/SYSTEMS_STYLE_TYPESCRIPT.md).

## Public API surface

### `Runtime`

The package root exports `Warp` for writes and `Runtime` for the legacy read path. `Runtime.open()` owns production storage composition for reads:

```typescript
import { Runtime } from '@git-stunts/git-warp';

const runtime = await Runtime.open({ at: '.', writer: 'agent-1' });
const team = await runtime.lane('team');

// After the final lane operation:
await runtime.close();
```

Application code writes validated Intents with `warp.as(writer).execute(intent)` on a `Warp` opened with an injected `WarpAccessPort`. It reads node presence and properties with `Optic(warp.forObserver(observer))`, and runs generated Observers with `lane.observe(observer)` until the rest of #1052 lands. v21 removed `Lane` writes, strands and settlement (#1054). Formal coordinate reads and Receipt inspection live on the explicit `/advanced` and `/diagnostics` subpaths.

### Storage composition

`GitStorage` is the package composition root, not a Git-shaped persistence port. Its runtime storage boundary owns two sibling adapters:

- `GitTimelineHistoryAdapter` implements append-only causal history through `@git-stunts/plumbing`.
- `GitCasRepositoryAdapter` owns one repository-scoped git-cas facade and supplies semantic content, patch-journal, checkpoint, index, state, seek, trie, and trust storage services.

The same composition also supplies repository tooling, such as hook-path resolution, through narrow ports backed by the same plumbing instance.

`GitTimelineHistoryAdapter` hands its plumbing instance to git-cas's `GitPersistenceAdapter`. git-cas recognises plumbing failures by class (`instanceof GitProtocolError`, `instanceof GitObjectMissingError`), so the installed graph must resolve one copy of `@git-stunts/plumbing` for git-warp and git-cas. When git-cas's plumbing range excludes git-warp's, npm installs a second copy, and git-cas stops retrying broken sessions and stops typing missing objects. git-warp pins plumbing 4.0.0-rc.2 and git-cas 8.0.0-rc.1, whose range `^4.0.0-rc.1` admits it, and `test/unit/scripts/dependency-hygiene.test.ts` fails if `package-lock.json` resolves more than one plumbing copy.

The domain receives `CorePersistence` and `RuntimeStorageProviderPort`. It does not inspect plumbing fields, dynamically import adapters, or construct CAS services.

## Internal engine

### Controllers (src/domain/services/controllers/)

9 controllers, one per capability namespace. Each accepts a typed dependency bag and owns the orchestration for its domain:

| Controller             | Capability    | Key responsibility                         |
| ---------------------- | ------------- | ------------------------------------------ |
| QueryController        | query         | Node/edge reads, observers, worldlines     |
| PatchController        | patches       | Patch creation, commit, deterministic fold |
| MaterializeController  | materialize   | Full and incremental materialization       |
| SyncController         | sync          | Frontier, sync, serve                      |
| StrandController       | strands       | Strand lifecycle, braid, collapse          |
| CheckpointController   | checkpoint    | Checkpoint create/restore                  |
| ProvenanceController   | provenance    | Provenance index, BTR access               |
| ComparisonController   | comparison    | Coordinate comparison, transfer planning   |
| SubscriptionController | subscriptions | Reactive state change notification         |

### Streams and bounded storage ports

`WarpStream` is the domain stream primitive used by storage and traversal ports when an operation may be unbounded. It is an async-iterable wrapper with composition helpers for stream pipelines; adapters convert host streams, arrays, cursors, or generated records into `WarpStream` at the boundary.

The stream layer keeps large reads from pretending to be ordinary in-memory arrays. Current advanced ports that use this boundary include:

| Port               | Streamed surface                      | Role                                               |
| ------------------ | ------------------------------------- | -------------------------------------------------- |
| `CommitPort`       | `logNodesStream(...)`                 | Git commit-log chunks without loading the full log |
| `PatchJournalPort` | `scanPatchRange(...)`                 | Patch journal entries over a writer/range          |
| `IndexStorePort`   | `writeShards(...)`, `scanShards(...)` | Bitmap/index shards as bounded stream units        |

`CheckpointStorePort` is the checkpoint storage boundary. It does not expose a general stream API today, but it sits beside the streamed stores because it owns folded state persistence rather than live query semantics.

### Domain services (src/domain/services/)

Stateless services that implement domain logic:

- **JoinReducer** — deterministic CRDT fold for laws that admit a semilattice join
- **OpStrategy** — per-op-type mutation/outcome/snapshot logic
- **StrandCoordinator** — strand lifecycle orchestration
- **ConflictAnalyzer** — conflict detection and trace assembly
- **MaterializedViewService** — bitmap index build/rebuild
- **StateHashService** — canonical state hash computation
- **SyncProtocol** — request/response for distributed sync

### Ports (src/ports/)

Abstract contracts between domain and infrastructure:

- **GraphPersistencePort** — runtime composite of CommitPort + BlobPort + TreePort + RefPort
- **WarpKernelPort** — type-only kernel persistence contract for CommitPort + BlobPort + TreePort + RefPort
- **CodecPort** — encode/decode (CBOR)
- **CryptoPort** — hash, hmac, sign, verify
- **ClockPort** — wall clock (injected, not ambient)
- **RandomPort** — entropy for minted ids, nonces, and sampling seeds (injected, not ambient)
- **LoggerPort** — structured logging
- **PatchJournalPort** — streamed patch-entry scans
- **CheckpointStorePort** — folded checkpoint state storage
- **IndexStorePort** — streamed index shard storage

### Infrastructure adapters (src/infrastructure/)

Concrete implementations of ports:

- **GitTimelineHistoryAdapter** — timeline-history Git commands via @git-stunts/plumbing
- **GitCasRepositoryAdapter** — repository-scoped git-cas service composition
- **CborCodec** — CBOR encoding via cbor-x
- **NodeCryptoAdapter / WebCryptoAdapter** — hash/sign via node:crypto or SubtleCrypto
- **CasBlobAdapter** — content-addressable blob storage via @git-stunts/git-cas

In-memory persistence implementations live under `test/helpers/`; they are not production adapters or package exports.

## Git storage model

Graph history lives under WARP refs, not source-tree refs. Each writer maintains an independent patch chain under `refs/warp/<graph>/writers/<writerId>`, so graph history does not appear in the checked-out working directory and does not rewrite `refs/heads/*`.

Patch, checkpoint, coverage, cursor, and audit commits may carry Git trees for patch payloads, checkpoint state, receipts, or content attachments. Isolation comes from the ref namespace and Git plumbing, not from a rule that every graph commit has no payload tree.

Checkpoint and coverage publication retain every writer head through Git ancestry. Frontiers above 64 unique heads use immutable anchor commits with at most 64 direct parents each; the final checkpoint retains the existing bundle, schema and logical frontier and publishes through one ref compare-and-swap. Anchor trees are created in the repository's object format. Failed anchor preparation does not advance the publication ref.

```text
refs/warp/events/writers/alice → commit-sha-1
refs/warp/events/writers/bob   → commit-sha-2
refs/warp/events/checkpoint    → checkpoint-sha
refs/warp/events/coverage      → coverage-sha
```

Reads open a bounded timeline basis over those refs. Diagnostic materialization walks visible writer chains, applies admitted patches through `JoinReducer`, and produces a frozen `WarpState`; application code should prefer readings and receipts before whole-graph replay.

`JoinReducer` is not the admission authority and does not imply that every pair of concurrent histories has a least upper bound. Admission first classifies a well-formed proposal as `derived`, `plural`, `conflict`, or `obstruction`, with a required variant-specific witness. A CRDT join is one possible settlement law for a domain that can prove the semilattice obligations. Other domains may retain plurality, require explicit conflict resolution, or obstruct admission.

Settlement is a later cross-lane operation. A preview is non-authoritative and produces an immutable `SettlementPlan` bound to the exact source and target frontiers, proposal, law, and policy. Execution must revalidate those bindings; any bound-input change invalidates the plan rather than silently applying it to a different history.

### Patch format: previous-version links

A property set or a property clear in a patch can carry the optional field `previous`: the events of the versions that the write's captured basis held ([#1334](https://github.com/git-stunts/git-warp/issues/1334), [#1652](https://github.com/git-stunts/git-warp/issues/1652)). The value is an array of event records (`lamport`, `writerId`, `patchSha`, `opIndex`). An empty array is a first write. A patch without the field recorded no link, and its bytes are the same as before; a reader must then find the earlier versions by replay, and must not read the absence as a first write or as proof of concurrency. The link is also no proof that the write superseded a version: the observed frontier of the patch decides that. A Warp write fills the link from the cone basis that it captured. The property register, the cone record and the tick receipt keep the link, so the versions of one value form a graph that a reader can walk without replay. It includes a clear that a concurrent write overruled ([#1669](https://github.com/git-stunts/git-warp/issues/1669)). [CRDT construction](docs/topics/crdt-construction.md#previous-version-links-on-property-sets) gives the rules and the record format.

### v20 lifecycle compatibility

The v20 lifecycle contract separates observed-remove node membership from node-wide LWW property clearing. A qualifying removal permanently hides registers ordered before its clear EventId, including unobserved concurrent writes; adding the node asserts membership without restoring cleared contents. Readings and observation receipts identify `observed-remove/node-lww-clear`. Upgrade interpreters together and rebuild derived checkpoints from patches; identical Git history does not imply identical readings across this change. Property reclamation retains clear and membership evidence; neither GC nor checkpoint creation retires membership tombstones. Total metadata remains unbounded. Reopened public writers automatically capture a bounded journal observation for node removal and restore their persisted addition counter. Requests outside the bounded profile refuse without whole-graph fallback.
