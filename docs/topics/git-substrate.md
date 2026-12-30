---
title: Git substrate
summary: Explains how git-warp stores writer chains, WARP refs, and derived checkpoints inside Git for deterministic replay.
type: explanation
visibility: public
created: 2026-03-28T11:04:05-07:00
---

# Git substrate

Use this page when you need to understand what lives in Git and why replay is deterministic.

## Package boundary

The graph composition roots described by older releases are runtime internals in v19, not deprecated package exports. Application code starts with `openWarp()`; storage, formal machinery, and operator inspection use the explicit `storage`, `advanced`, and `diagnostics` subpaths. Keep substrate tooling behind those supported boundaries instead of importing `src/domain` modules.

## WARP refs

WARP data stays under `refs/warp/...`, outside normal source-tree refs:

```text
refs/warp/<graphName>/
├── writers/
│   ├── alice
│   └── bob
├── checkpoints/
│   └── head
├── coverage/
│   └── head
├── substrate-version
├── allocation/
│   └── <writerId>
├── strands/<strand-id>/
│   ├── descriptor
│   ├── writers/<writerId>
│   └── braids/<support-strand-id>/<writerId>
├── intents/
│   └── {admitted,queued}/<writerId>
├── audit/
│   └── <writerId>
└── trust/
    └── records
```

`allocation/<writerId>` points to a small blob recording the highest dot counter that writer has used, as far as the chain head it names shows. It lets a writer mint above counters an older chain reset without rereading the whole chain on every write. It is clone-local and rebuilt from the writer chain when absent.

Seek cursors and retained materializations live in git-cas cache sets under `refs/cas/caches/`, not under `refs/warp/`. While a `Warp` write is in flight, it holds two clone-local refs outside `refs/warp/`: `refs/warp-local/<graphName>/write-attempts/<id>` and `refs/warp-local/<graphName>/observations/construction/<id>`. It also adds one permanent custody ref under `refs/cas/reservation-custody/`.

Each graph also has one permanent clone-local ref, `refs/warp-local/<graphName>/write-outcomes`. It is the outcome ledger: a tree that holds the final outcome of each finalized write attempt of this clone, so that `reconcile` gives the same final receipt on every ask. It is evidence about this clone's custody ledger, not graph data. Do not delete it, copy it into another clone, or fetch it from one, except as part of a copy of every ref, such as a mirror clone, which carries the custody ledger with it: deleting it loses every kept final outcome, and a copy from another clone names attempts that this clone's custody ledger does not hold. `reconcile` checks each kept outcome against custody and the writer chain before it answers, and refuses an outcome that they contradict. See [Sync WARP refs](sync.md) for which of these refs travel between clones.

Normal source code remains under refs such as `refs/heads/main`.

## Patch commits

At the substrate level, a WARP patch is a Git commit on a WARP ref.

```mermaid
flowchart TB
    commit["patch commit"] --> parent["previous writer patch"]
    commit --> tree["patch/content tree"]
    commit --> trailers["graph, writer, Lamport, schema"]
    tree --> patch["patch.cbor"]
    tree --> content["optional content payloads"]
```

Patch commits may carry Git trees for payloads and content. Do not document a blanket empty-tree invariant for current graph state.

## Replay convergence

Each writer appends an independent patch chain. Visible state is derived by replaying the visible patches and reducing them with deterministic CRDT rules:

- nodes and edges use OR-Set semantics;
- properties use last-writer-wins registers;
- Lamport ticks plus writer identity provide deterministic ordering;
- version vectors distinguish causal order from concurrency.

That is why multiple writers can work independently and later converge without source-tree merge conflicts for graph data.

## Checkpoints

Checkpoints persist folded state plus index, frontier, and schema metadata. They accelerate recovery and bounded-read evidence. They are not the source of truth; patch history remains authoritative.

Every writer head in a checkpoint frontier remains reachable through Git commit parents. Above 64 unique heads, the adapter inserts immutable anchors with at most 64 direct parents each; the checkpoint bundle, logical frontier and reader interpretation stay the same. Coverage publication uses the same bounded ancestry. Empty anchor trees are written in the repository's object format rather than using a SHA-1 constant.

Use [Operations](../operations/) for checkpoint and GC workflows.

## Provenance

Provenance APIs explain which patches contributed to an entity or slice. `materializeSlice(nodeId)` can replay a single entity's backward causal cone for diagnostics. It is not the first-use application read path.

## Content storage

Patch trees can carry payloads and content pointers. Larger payloads and encrypted content are handled through CAS-backed adapters. Use [Content and CAS](content-and-cas.md) for content attachments, git-cas, and encryption posture.

## Strands and braids

Strands are persisted speculative lanes built on pinned observations and overlay patch logs. Braid refs record pinned support overlays for strand composition.

Use [Strands](strands.md) for user-facing strand and braid workflows.

## Continuum boundary

git-warp owns local runtime truth over Git-backed history. Continuum owns the shared boundary vocabulary for witnessed history exchange. Use [Continuum boundary](continuum-boundary.md) for that relationship.

## Garbage collection

The git-warp runtime writes Git objects only through plumbing commands. These never start `git gc --auto`, and the runtime does not run garbage collection itself. Above 50 packs, git-warp runs `git repack --geometric=2 -d` in the background after a write, which rewrites packs but removes no object; see [Operations: Automatic geometric repack](../operations/README.md#automatic-geometric-repack). Measured with git-cas 7.2.0 and Git 2.39.5, a retained write adds about 55 loose objects (about 220 KiB on a filesystem with 4 KiB blocks) and one permanent ref under `refs/cas/reservation-custody/`.

15 to 21 of those objects are unreachable when the write returns: the three reservation-ledger generations that later transitions replace (4 to 6 objects each, more as the index gets deeper), the 2 scaffolding commits that `git fast-import` needs, and the write's attempt-journal blob. Objects that later writes replace, such as the cone head trees, bring the total to about 26 per write. Each ledger transition writes a new parentless generation. Its index gets one level deeper for every sixteenfold increase in records, so the count grows slowly with history.

Each `git fast-import` program that git-warp runs to build a tree writes its scaffolding commit with a random message, so the commit is always a new object that names the tree. GC keeps an object that is newer than its prune date, and every object that object reaches. So a GC with a prune date in the past, such as the default two weeks, keeps the tree even when fast-import reused an old copy of the tree from a pack ([#1127](https://github.com/git-stunts/git-warp/issues/1127)). This protection has two limits. It applies only to a GC that selects what to delete after the fast-import process ends, and only while the commit is newer than the prune date: `git gc --prune=now` can remove the tree while no ref reaches it. These commits are the scaffolding commits counted above. Do not run GC while git-warp writes; see [Operations: Garbage collection](../operations/README.md#garbage-collection).

Reads in this release retain nothing. When [#1052](https://github.com/git-stunts/git-warp/issues/1052) Slice 3b lands, a read will retain only when its query asks for a Coordinate, at a projected cost of about 30 objects and one ref.

Operators collect the garbage with a scheduled `git gc --cruft`, which needs Git 2.37 or later. On Git 2.37 to 2.40, also set `gc.cruftPacks=true`. Otherwise any other full GC writes the cruft pack's garbage back as loose objects with reset ages, and the repository can be over `gc.auto` until the next `git gc --cruft`. See [Operations: Garbage collection](../operations/README.md#garbage-collection).

## See also

- [Getting started](getting-started.md)
- [Optic reads](optic-reads.md)
- [Content and CAS](content-and-cas.md)
- [Operations](../operations/)
- [Troubleshooting](troubleshooting.md)
