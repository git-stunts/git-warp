---
title: Retained graph manifests and ordinals
summary: Explains how retained graph manifests, ordinal geometry, and record-trie cone bases represent a graph at a writer frontier.
type: explanation
visibility: public
created: 2026-11-08T04:17:15-08:00
---

# Retained graph manifests and ordinals

> **Status:** Internal in the unreleased v21.0.0 line ([#815](https://github.com/git-stunts/git-warp/issues/815), [#816](https://github.com/git-stunts/git-warp/issues/816)). No public API exposes these types yet. This page is the contract for their consumers, such as the Roaring selection plane ([#816](https://github.com/git-stunts/git-warp/issues/816)) and recursive graph references ([#819](https://github.com/git-stunts/git-warp/issues/819)).

A retained graph manifest is the cone basis seen as the one retained representation of a graph at a writer frontier. It adds no second persisted format. The selection plane is one more record family of the same record trie (layout 7, see [Selection blocks](#selection-blocks)), not a second root.

```text
RetainedGraphManifest
  schema 1
  layout      record-trie layout marker of the store
  geometry    ordinal geometry v1
  basis       record-trie root + writer frontier
  commitment  BLAKE3 over schema, layout, geometry and frontier
```

_Listing 1. The parts of a retained graph manifest. Every part derives from the cone basis, so the manifest adds no stored format of its own._

The sections below give the ordinal contract, the geometry, the selection plane and the refusals that a consumer of a manifest relies on.

## Ordinals and pins

A graph-local ordinal is one dot `(kind, writer, counter)` of the node or edge OR-Set. It is a key into one address page: the dot page of that writer and kind. It is not an element identity.

**Guarantee.** These hold for any two manifests *M* and *M′* of one lane, where *M′*'s frontier includes *M*'s frontier (*M′* = *M* is allowed), and the two exceptions below do not apply:

1. At one writer frontier, every basis gives an ordinal the same resolution, whatever fold or arrival order built it.
2. If the ordinal resolves under *M* to element *e*, it resolves to *e* under *M′*. This includes the case where *e* was removed later (see "One element, several ordinals").
3. If the ordinal refuses under *M* with `E_RETAINED_ADDRESS_MISSING`, it can resolve under *M′*, once its writer's chain reaches that counter. A refusal is not permanent. A success is.

A selection plane can key to ordinals on this basis.

**Exception 1: a reused counter (the [#1022](https://github.com/git-stunts/git-warp/issues/1022) duplicate-dot class).** A writer chain written before [#1013](https://github.com/git-stunts/git-warp/issues/1013) could reset its counter, so a later patch of the same writer can add a second element under a dot already used. Under the first manifest, the ordinal resolves to the first element. Under every successor that folds the second add, it refuses with `E_RETAINED_ADDRESS_DUPLICATE`, and `IdentifierDictionary` returns that ordinal for both identifiers. New writers cannot produce this. Lane writers mint above the allocation floor ([#1021](https://github.com/git-stunts/git-warp/issues/1021), `openDotMint`). Strand chains mint above the high-water of their own patches and queued intents (`dotMintAfterPatches`).

**Exception 2: another writer's dot.** The fold does not check that an add's dot belongs to the writer of the patch that carries it. If a folded patch of writer *X* adds an element under a dot of writer *Y*:

- *Y*'s ordinal can resolve to an element *Y*'s chain never added;
- it can refuse with `E_RETAINED_ADDRESS_DUPLICATE` when *Y* also added an element under that dot;
- it can change from resolved to `E_RETAINED_ADDRESS_DUPLICATE` at a successor in which *Y* mints that counter;
- when *Y* is not folded, `IdentifierDictionary` can return *Y*'s ordinal, and the same manifest refuses it with `E_RETAINED_WRITER_NOT_FOLDED`.

Only a crafted or corrupt commit carries such a dot. Every patch builder in this library mints only its own chain's dots (`DotMint`). Sync joins remote patches in memory and writes no commits. A forked lane's writer ref starts at the parent writer's commit, and the cone feed refuses that history with `E_SYNC_PATCH_HISTORY`. The cone feed checks each commit's writer, but not the dot writers inside its ops, so it folds a crafted commit unchanged. This contract does not refuse such adds at fold time; [#1132](https://github.com/git-stunts/git-warp/issues/1132) tracks that refusal.

Each exception gives a typed refusal or a resolution that does not change for that frontier. No exception makes a resolution depend on fold order.

A pin (`ManifestOrdinal`) is an ordinal bound to one manifest commitment. A schema-1 commitment names one lane's writer frontier, and so one logical state. It does not name a records root. Two bases at one frontier have one commitment even when their roots differ, as a live clone and a rebuild do. So a pin resolves under either of them.

- A selection plane keys to ordinals. Its keys stay valid across successor manifests, as stated above.
- A reference that must name one logical state keys to a pin.

### One element, several ordinals

An element can have more than one ordinal, and an ordinal reports which element an add tagged, not whether that element is live. The points below state what this means for a consumer.

- An element has one ordinal for each add that tagged it. A re-add, or a concurrent add by another writer, gives the same element a further ordinal. `IdentifierDictionary.ordinalsOf` returns all of them, live or removed, ordered by writer and then by counter.
- Resolution reports which element an add tagged. It does not report liveness. An ordinal whose element was removed still resolves to that element. To select live elements, a plane must intersect with liveness from the element's record. A resolution alone is not enough.
- `addresses()` on a page lists every ordinal that has an owner, removed or not. It skips only claims whose dot was named by a remove and never by an add.
- `E_RETAINED_ADDRESS_DUPLICATE` means that more than one element was added under one dot. This can be legitimate old history (exception 1), a foreign dot (exception 2), or corruption. It is not proof of corruption.

So a consumer that needs live elements reads liveness from the element records, and a consumer that needs every tag of an element asks `IdentifierDictionary.ordinalsOf`.

## Geometry v1

Ordinal geometry v1 cuts each writer's counter sequence into 2^32-ordinal segments and 256-counter address pages. Table 1 gives its facts.

| Fact | Value |
| --- | --- |
| Segment | `floor(counter / 2^32)`; the local ordinal is `counter mod 2^32`, a 32-bit integer |
| Segment 0 | Holds 2^32 − 1 ordinals: counters start at 1, so local 0 of segment 0 is never used |
| Segment index | At most `floor(MAX_SAFE_INTEGER / 2^32)` = 2,097,151 |
| Fan-out | Segments exist per writer and per kind. A whole-graph selection is the union over every writer × kind × segment |
| Density | Node and edge ordinals share one writer's counter sequence (one counter per operation), so each kind's segment has gaps |
| Address page | `floor(counter / 256)`: the cone dot page of that writer and kind |

_Table 1. Ordinal geometry v1. Every limit is per writer and kind, so adding writers adds segments instead of widening one._

A writer that exhausts a segment continues in the next segment. No global limit gets wider.

## Page limits

Each read of the ordinal contract opens a bounded number of records, and each record decodes under the shared CBOR ceilings. Table 2 gives the bounds.

| Unit | Bound |
| --- | --- |
| Address page | One cone dot page: one writer, one kind, at most 256 counters |
| Page bytes, items and depth | Each page is decoded on its own under the shared CBOR ceilings: 5 MiB, depth 32, 1,000,000 items and container entries. The dot-page wire depth is at most 4. The ceilings apply at decode: the Git store reads a page blob in full first. A bounded read belongs to #1044 slice 2 |
| Resolution | One record per ordinal. In the Git store that is the records root tree, one tree per trie directory on the record's path (the family directory included), and one blob |
| Identifier lookup | One element record |
| Opening a manifest | The basis bundle only; no record |
| Manifest width | The writer frontier, one blob under the same CBOR ceiling |

_Table 2. Page limits of the ordinal contract. A resolution opens one record, and opening a manifest opens none._

No read of an ordinal grows with the size of the graph.

## Selection blocks

The selection plane ([#816](https://github.com/git-stunts/git-warp/issues/816)) keeps sets of ordinals in the `selection` record family of the record trie. The fold keeps every index current, and every fold order gives each block the same members. Every fold order writes the same bytes, except in one case of exception 2 that "Fold order" below gives. Each index has its own blocks and its own directory, as Table 3 shows.

| Index | Its members | Since |
| --- | --- | --- |
| `live` | For each OR-Set, the live ordinals | S1 |
| `out/<node>` | The representatives of every edge that starts at the node | S2 |
| `in/<node>` | The representatives of every edge that ends at the node | S2 |
| `label/<label>` | The representatives of every edge that has that label | S2 |

_Table 3. Selection indexes. The three edge indexes hold representatives, not every add-dot, so a re-add by the same writer does not touch them._

The three edge indexes replace the adjacency pages, and node records no longer carry degrees. An edge's representatives are the least add-dot of each writer that added it ([#1288](https://github.com/git-stunts/git-warp/issues/1288)). The counters of a writer's own chain rise, so in a normal history this is the writer's first add of the edge: the representative joins the edge's three indexes when the fold meets that add, and the writer's later re-adds of the same edge change no representative. A smaller add-dot of the same writer can arrive later only under exception 1 (a reused counter) or exception 2 (another writer's patch carried the dot). Then the smaller dot replaces the larger one: it joins the three indexes, and the larger dot leaves each index except where another edge that the dot tagged ([#1022](https://github.com/git-stunts/git-warp/issues/1022)) still has it as a representative. Re-adds that change no representative and every remove change only the `live` index. A representative can be dead while its edge lives through a later add, so a read decides liveness from the edge's record, not from the `live` index. The edge labels are the only label concept. There is no node-label index, and no index of property values in v21.0.0.

**Geometry.** Selection geometry v1, "chunk 65536, block 1024", cuts each 2^32 ordinal segment of ordinal geometry v1 into chunks of 65,536 local ordinals, the unit the directory lists, and stores each chunk in up to 64 blocks of 1,024 ordinals, one record each. A 256-counter dot page lies inside exactly one block. Table 4 gives the facts of the geometry.

| Fact | Value |
| --- | --- |
| Chunk | `floor(local / 65536)` inside the ordinal's segment |
| Block | `floor((local mod 65536) / 1024)` inside the chunk; the block offset is `local mod 1024` |
| Block record | One per index, OR-Set, writer, segment, chunk and block. An edge index holds only the edge OR-Set. Its members are stored as one canonical bitset of exactly 128 bytes: bit `i mod 8` of byte `floor(i / 8)`, least significant bit first, is block offset `i`. Every block record has the same size, and one set of members always gives the same bytes. The stored form is not a Roaring serialization |
| Live dot | An add tagged an element with the dot, and no remove of that element named it. A dot that two adds tagged is live while one of them is; resolution then refuses it with `E_RETAINED_ADDRESS_DUPLICATE` |
| Block exists | A `live` block exists when its block has at least one dot with an owner. Its members are the live dots and can be none, because the record trie never removes a record. An edge index block exists once it has a member. It keeps a member unless a replaced representative was its last one; then it keeps an empty record. An absent block is an empty set |
| Directory | One per index and OR-Set: the chunks that have a block of that index, sorted by writer, segment and chunk. Each entry carries a 64-bit mask of the chunk's blocks that have a member (for `live`, a live member), so a reader opens only those blocks. The entries are cut into content-defined leaves ([#1292](https://github.com/git-stunts/git-warp/issues/1292), [#1281](https://github.com/git-stunts/git-warp/issues/1281) C2): a chunk is a boundary when the first 4 bits of the BLAKE3 route of `selection-leaf-boundary`, its kind, writer, segment and chunk index are zero, so about 1 chunk in 16 is one. A leaf holds the entries after the previous boundary up to and including its boundary, and is keyed by that boundary chunk. The tail holds the entries after the last boundary and is keyed by the index and OR-Set alone. A directory with a boundary also has a root that lists the boundaries in ascending order. The tail records whether a root exists. A reader opens the root and the tail together, then each leaf that the root lists. A root without a tail, a tail that names an absent root, an absent leaf that the root lists, or a leaf that holds an entry of another leaf refuses with `E_CONE_RECORD_CORRUPT`, because the directory lost a record |

_Table 4. Selection geometry v1. Every block record has the same size, and the directory tells a reader which blocks to open._

**Fold order.** Owners only grow, and the live set is a function of the folded patches. The representatives are a function of the edge records too: the least add-dot of each writer. So the members of every block and the masks of every directory entry do not depend on fold order. In a history where every add-dot belongs to the writer of its patch, a writer's chain folds in order and its counters rise, so no representative is ever replaced, and every fold order writes the same bytes. A reused counter (exception 1) replaces a representative, but within one chain, whose order is fixed, so every fold order still writes the same bytes. Under exception 2, a smaller dot of writer *Y* can arrive after a larger one in some fold orders and before it in others. When the two dots lie in one block, every order still writes the same bytes. When they lie in different blocks, the orders that met the larger dot first keep its block as an empty record, and, when the dots lie in different chunks, its directory entry with an empty mask. Other fold orders never write these. The members and every read still agree (`ConeSelectionLeastDot.test.ts`). The records root then depends on fold order, which schema 1 does not commit to (see [Schema-1 commitment](#schema-1-commitment)). [#1132](https://github.com/git-stunts/git-warp/issues/1132) tracks the refusal of such adds at fold time, which removes this case. A remove folded before its add makes no `live` block; when the add comes, the block appears, empty, exactly as after add then remove. To replace a representative, the fold reads the dot's page and the records of the other edges that the dot tagged, because the dot stays a member where another edge keeps it. When the page does not claim the dot for the edge, or another edge that the claim names has no record, the fold refuses with `E_CONE_RECORD_CORRUPT`; it does not read them as empty and drop a live edge from the index.

**What a fold writes.** A patch rewrites only the blocks whose dot pages it changes: one 128-byte bitset and its framing for each. A patch that changes no dot page, for example one that only sets properties, writes no selection record. The directory changes in two cases. When a chunk gets its first dot with an owner, the new entry is inserted into the leaf it lands in, and only that leaf is rewritten. When the new entry is itself a boundary, it also ends a new leaf, so the fold writes two leaves and the root with the new boundary. When a block gains its first live member or loses its last, the entry's mask changes and only that entry's leaf is rewritten. No other leaf moves, whatever the number of entries. Before #1292 the directory was dense pages of 256 entries by rank. A new entry then rewrote every page from its position to the end: with 4,096 writers listed, the first dot of a new writer that sorts first rewrote all 17 pages, 181,354 bytes with generated writer ids. The fold reads the root and the tail of each directory it changes, and then the leaves its changes land in.

**Leaf-amplification bound (#1292).** Per directory and per fold, a mask change rewrites 1 leaf. A new entry rewrites at most 2 leaves and the root. The bound does not depend on the number of entries. A leaf has no size cap: records are never removed, so a forced cut would leave leaves that only some fold orders write. Leaf sizes therefore follow the boundary rule. A leaf holds 16 entries on average, and the leaf that a random entry lands in holds about 31. A run of 16 × k non-boundary chunks has probability about e^−k. These figures assume that writer ids and dot counters are not chosen against the boundary hash. A writer that picks its chunks can avoid every boundary (see "Directory capacity" below). The root is costed apart from the leaves. It lists every boundary, so it grows with the directory: about E / 16 boundaries, each about 33 bytes with generated 28-character writer ids and about 70 bytes with 64-character ids. About 1 new entry in 16 rewrites the root, and each fold that changes the directory reads it. With 4,096 generated writer ids, the root of a hub directory measures about 8 KB.

**Directory capacity (#1292 F-1, maintainer ruling A).** Each directory record is one stored record, so it must decode under the bound that every cone record is read under: 5 MiB (`MAX_CBOR_DECODE_BYTES`) and 1,000,000 data items (`CborCodec`). Before a fold stages a directory root or leaf, the store checks its encoding against that bound (`recordOverBound`). A record past it stops the fold with `E_CONE_DIRECTORY_CAPACITY` (`ConeDirectoryCapacityObstruction`). Nothing is staged or published: the previous root and frontier stay, the patch stays in its writer chain, and retained bases do not change. No entry is dropped, and the frontier does not pass the patch. A retry folds the same history to the same record, and so does a rebuild of the cone basis, so neither clears the refusal. The lane cone stays at its last basis until a directory of more than one level ([#1344](https://github.com/git-stunts/git-warp/issues/1344)) removes the limit. Table 5a gives the measured capacity.

| Record | Capacity | Binding check |
| --- | --- | --- |
| Root, 64-character writer ids | 73,842 ends, about 1.18 million entries at 16 per leaf | 5 MiB |
| Root, shorter writer ids | Proportionally more ends, up to about 250,000 ends (4 data items each) | 1,000,000 items for ids of about 14 characters or fewer |
| Leaf, 2-character writer id | 166,664 entries (6 data items each) | 1,000,000 items |
| Leaf, 64-character writer ids | about 65,500 entries | 5 MiB |

_Table 5a. Capacity of one directory record (`ConeDirectoryCapacity.test.ts` checks the first and third rows at the exact bound and one past it, with the write check and the decoder, and folds a root and a tail leaf past them)._

Directory capacity is not graph cardinality. A directory entry is one chunk of 65,536 counters of one writer in one index, not one element. With counters that rise one by one, as the local dot mint issues them, 1.18 million entries in one index need about 77 billion dots in it, for example 4,096 writers with 288 full chunks each. Ordinary supported workloads do not reach that. A writer chain that carries dot counters with gaps can: the fold and the op checks require only a positive safe integer counter, so one op can open a new chunk. A peer that picks its chunks can fill a root with about 74,000 ops, each a boundary, or one tail with about 65,500 ops, none a boundary. Without picking, about 1.18 million ops fill a root. Sync admits such a chain, and from that patch on the lane cone refuses. #1344 records this evidence.

A writer's first add of an edge writes, beside its `live` block, one block of each of the three edge indexes, `out/<from>`, `in/<to>` and `label/<label>`, and the leaf of each index directory whose entry is new or whose mask changes. A writer's re-add of an edge it already added writes only its `live` block. No edge add writes a node record: an edge add no longer rewrites its endpoints. A remove writes no edge index record. The directory worst case of an index is the same as for `live`. When 4,096 writers have each added one edge into one hub node under one label, the first edge of a new writer that sorts first rewrites one leaf in each of three directories: `live`, `in/<hub>` and `label/<label>`. It also writes the tail of its own `out/<node>` directory: 4 directory records in all. That write is 3,314 bytes, of which 1,908 bytes are directory leaves (`npm run test:selection-cost`, workload `hub-first-writer`). Before #1292 it rewrote 52 pages, 545,782 bytes. Local writes refuse that 4,097th writer (`WriterFrontierLimit`); only sync can bring it. The newcomer with 4,095 writers listed (workload `hub-newcomer-legal`) writes the same 3,314 bytes, against 545,650. Neither newcomer is a boundary, so neither is the worst case. A newcomer that is a boundary also writes the new leaf and the root of each hub directory: over the 4,096 newcomers of `hub-successive-newcomers` the largest write is 26,361 bytes and 12 directory records, three roots of about 8 KB included. That is the worst legal insertion at capacity that the ledger measures. The mean is 4,705.3 bytes, against 273,660.4 before.

Unlike `live`, there is one edge index directory for each node and each label. So a writer that is already listed is still new to the directory of each node or label it has not used before. Its first edge from a populated node X, into a populated node Y, or under a populated label L inserts its entry into `out/X`, `in/Y` or `label/L`. Each of those directories rewrites the leaf the entry lands in, and also the new leaf and the root when the entry is a boundary. With 512 listed writers, the first edge of a listed writer that sorts first, from a populated node into a populated hub under a populated label, rewrites 1 leaf of each of the three directories. The fold rewrites as many leaves with 4,096 listed writers (`ConeHubNewcomer.fixture.test.ts`). A directory entry is a chunk, so the same insertion happens again when the writer's counters reach a new chunk; the certificates below give the bound ([ruling A](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391830001)). The fold session never holds more than 4,096 staged records, block and directory records included: it writes them through as soon as it holds that many, also between two records of one patch.

**Page limits.** The selection records have fixed-size blocks and checked directory records, as Table 5 shows.

| Unit | Bound |
| --- | --- |
| Block bitset | Exactly 128 bytes, 1,024 members at most |
| Block index | 0 to 63 |
| Directory leaf | Entries in strictly ascending order, all of the leaf's OR-Set. A leaf with an end lists that boundary chunk last and no boundary before it, and exists only under a root. The tail lists no boundary chunk. The tail of a directory without a root lists at least one entry; the tail under a root can list none. The leaf count has no cap; the size follows the boundary rule (16 entries on average) |
| Directory root | At least one end, each a boundary chunk of the root's OR-Set, in strictly ascending order |
| Directory mask | Exactly 8 bytes, least significant byte first |

_Table 5. Page limits of the selection records. The codec rejects any stored record outside them._

The codec decodes a block bitset by length and bit position only; no WASM code reads stored selection records. `npm run test:selection-memory` folds two generated histories under a 384 MiB container limit and reports the peak staged records and the peak RSS. The `roaring-wasm` conditions of the #816 decision record (D10) apply to the bitmaps that later slices build in memory, not to stored blocks.

**Neighbourhood reads.** `ConeReader.neighbourhoodRecords` reads a node's live incident edges through the plane, in two passes: one for `out/<node>`, one for `in/<node>`. Each pass reads the index's directory over the edge OR-Set (its root and tail, then the leaves the root lists), then the blocks that the masks mark, in one batch. It reads each member's dot page (#815) and resolves the member to every edge its dot tagged: one edge, or two or more for a legacy dot that tagged several ([#1022](https://github.com/git-stunts/git-warp/issues/1022)). It keeps the edges that start (for `out`) or end (for `in`) at the node, then opens the record of each kept edge, once, and keeps the live ones. A member none of whose edges starts or ends at the node refuses with `E_CONE_RECORD_CORRUPT` before liveness is decided, and so does a member that no add tagged or an edge whose record is absent. A label read checks the label the same way. No Roaring or WASM code is involved. Each pass gives its edges in ordinal order of their first representative, so the result does not depend on fold order. The neighbourhood's `selectionKeys` name every directory record, block, dot page and edge record the read opened, the absent root or tail of a directory included; the neighbourhood reuses those edge records and does not read them again.

The read opens the record of every edge the index names, removed edges included. The member rule that #1288 replaced (every add-dot of an edge a member) instead intersected each block with the `live` block over the same ordinals. Spike #1288 measured both on the `edge-upsert` workload, reading every index it touched. Adjacency reads open about the same records and bytes either way (`out`: 11,751 records and 30.30 MB against 11,618 and 30.56 MB). A label read opens one edge record per named edge: 3,813 records and 1.49 MB for the 4 label reads, against 162 records and 577 KB with the intersection. An edge-liveness bitmap over the representatives would keep the intersection's read cost, but its writes stopped `edge-upsert` at +12.80%.

**Charging certificates.** Each table states what pays a write cost of S2, how often, and which test falsifies the bound. E is the number of entries in a directory. R is the size of a directory root, about 33 bytes per boundary, so about 2 × E bytes. Layout 7 ([#1292](https://github.com/git-stunts/git-warp/issues/1292)) changed the maximum and aggregate costs below; S2 rewrote dense pages of 256 entries from the new entry to the end. A segment holds a whole number of chunks (2^32 ordinals, 65,536 chunks of 65,536), so a segment transition is always also a chunk boundary.

Table 6 gives the first-touch join: a new directory entry ([ruling Q-1](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948), [ruling A](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391830001)).

| Property | S2 |
| --- | --- |
| Charging identity | `(writer, index, segment, chunk)`: one directory entry. |
| Trigger | The first member of that writer, in that segment and chunk, in that index: a newcomer's first write, a listed writer's first edge into a populated node or label, or the writer's first entry in a new chunk: for `live`, the first dot with an owner, even one that a remove already named; for an edge index, the first representative. A re-add of an edge the writer already added is not a member of an edge index, so it opens identities only in `live`. |
| Multiplicity | At most once per identity. One edge add can open identities in up to four directories: `live`, `out/<from>`, `in/<to>` and `label/<label>`. |
| Persistence | Directory entries and records are never removed, so the entry stays, also when a replaced representative empties a block. Removal, re-addition, a session flush after each record, a reopen through the codec and a rebuild in another fold order do not charge an identity again. The cone store has no compaction. |
| Maximum cost | The leaf the new entry lands in. When the entry is a boundary, also the new leaf that it ends and the root: at most 2 leaves and 1 root, whatever E is. A newcomer at E = 4,095 whose entry is not a boundary rewrites 1 leaf of each hub directory (`hub-newcomer-legal`, 1,908 directory bytes for the whole write). A newcomer whose entry is a boundary also writes the new leaf and the root: up to 26,361 bytes for the whole write (`hub-successive-newcomers`). A leaf has no size cap: its entry count follows the boundary rule. The root grows with E. |
| Reset conditions | Only a new identity: the writer's counters reach a new chunk or segment. Counter gaps cannot add identities: a chunk in which the writer has no member of the index has no entry. |
| Aggregate bound | Per index, in terms of identities: if the index ends with E identities, its insertions rewrite at most E + E / 16 leaves (each insertion its leaf, and each boundary also its new leaf) and about E / 16 roots. For a writer with highest counter K, the identities it can open in one index are at most floor(K / 65,536) + 1: counters start at 1, so counters 1 to K lie in that many chunks. The leaf term is constant per join. The root term is not: the root written at the b-th boundary lists b ends, so the roots of one index sum to about (E / 16)² / 2 ends, about 1.1 MB at E = 4,096. The `hub-successive-newcomers` ledger workload measures 4.30 directory records and 3,291.1 directory bytes per join over three hub directories and the `out` directory, of which 728.1 bytes are roots. S2 measured 26.5 pages and 272,246.2 bytes. |
| Witness | `ConeHubNewcomer.fixture.test.ts`: the newcomer that is not a boundary and the one that is, with 512 and 4,096 listed writers, the listed writer's first edge into populated indexes, the case that removal, re-add, flush, reopen and rebuild do not charge it again, and the new block and new chunk cases. `ConeSelectionIndexer.test.ts` checks that the stored directory equals a reference directory built from scratch. |

_Table 6. Charging certificate of the first-touch join. Each identity pays at most once. The leaf cost per join does not depend on the directory's entries. The root cost grows with them, so the aggregate root bytes grow with the square of the boundaries. Those roots rewrite about E² / 512 items, against about E² / 2 entries for the S2 pages._

Table 7 gives the edge re-add ([ruling Q-2](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948), [#1288](https://github.com/git-stunts/git-warp/issues/1288)).

| Property | S2 |
| --- | --- |
| Charging identity | `(writer, edge)`: the writer's least add-dot of the edge, its representative. Exception 1: a pre-#1013 chain that reused a counter can add the edge again under a smaller counter. That add replaces the representative and charges `(writer, edge)` again: three block writes, and directory changes as for a first touch. A patch that carries another writer's smaller dot (exception 2) charges the same way. New writers produce neither. |
| Trigger | The first add of an edge by a writer that has not added it before, also when another writer added it (a first touch per writer and edge). A re-add by a writer that already added the edge triggers nothing in the edge indexes; like the baseline, it writes one `live` block. |
| Multiplicity | At most once per writer and edge, except for the replacements of exceptions 1 and 2. |
| Persistence | A representative changes only when a smaller add-dot of the same writer arrives (exceptions 1 and 2), and records are never removed. Removal, re-addition, a reopen through the codec and a rebuild in another fold order do not charge it again. |
| Maximum cost | One block record in each of `out/<from>`, `in/<to>` and `label/<label>`, beside the `live` block every add writes. A block is at most 128 bytes of members plus its key fields, about 250 bytes encoded. If the representative opens a new block, a directory mask changes in place (one leaf per directory); if it opens a new chunk, the first-touch join applies. |
| Reset conditions | Only a new identity: another writer's first add of the edge. |
| Aggregate bound | At most 3 W blocks per edge, where W is the number of writers that add it. A workload where writers re-add edges that other writers made pays this on each first touch: in the 4-writer round robin of `edge-upsert`, most re-adds are first touches. |
| Witness | `ConeHubNewcomer.fixture.test.ts` (a re-add by the same writer stages only its `live` block, in the same chunk and in a new block or chunk; another writer's first touch stages the three blocks once), `ConeAdjacencySelection.test.ts`, `ConeSelectionRepresentatives.test.ts`, `ConeSelectionLeastDot.test.ts` (replacements under exceptions 1 and 2), and the `hub-existing-writer` and `edge-upsert` ledger rows. |

_Table 7. Charging certificate of the edge re-add. Only a writer's first add of an edge pays the three index blocks; its later re-adds pay only the `live` block, as the baseline did._

Both certificates name an identity that pays once and a test that would fail if it paid again.

**Cost accounting.** The [#816 ruling of 2026-12-03](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7384541200) judges the plane by the net cost of the whole write, against a matched baseline, on each representative workload. A workload stops a slice when its mean write grows by more than 10%. The cost of the selection records alone is a diagnostic. The original rule compared the selection bytes with the bytes outside the plane. That boundary stopped being useful in S2: the edge indexes made the plane larger, but they also removed the adjacency pages and the endpoint node rewrites outside the plane. On F1 the plane grew from 437.6 to 1,590.7 bytes per write, and the bytes outside it fell from 6,082.9 to 4,646.3, so the whole write fell by 4.35%. The old ratio counted the moved cost against the plane and did not count the saving. `npm run test:selection-cost -- <baseline-ref>` builds one COPY image from `HEAD`, measures each workload on `HEAD`'s `src/`, then on the baseline's `src/` with the same measurement code. It then prints the cost displacement ledger: the added plane cost, the eliminated non-plane cost and the net cost per write of each workload, the p95, p99 and maximum write beside the mean, and the bytes per write of each record category.

It also prints the directory records each write rewrote (pages before #1292, leaves and roots since), the directory bytes, the index block bytes, the window total and the write latency, each as a separate figure. A table of its own gives the root costs apart from the leaf costs: leaf bytes, root bytes, and per write the root records written, the time to serialize them and to hash their keys, and the root records and bytes read. It exits 1 when a representative workload stops. The representative workloads are F1 (one writer, 30,000 patches, last 2,000 writes measured), `history-8w` (the eight-writer S1 history, 2,000 patches) and `margins` (the cone showcase shape, 2,000 saves after the load) and `edge-upsert`. `edge-upsert` loads 1,000 nodes and 3,000 edges from 4 writers. Then it measures 2,000 one-action saves with shares that were fixed before its first measurement ([ruling Q-2](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948)): 40% add a live edge again with a new dot, 30% add a new edge, 20% set a node property, 5% add a node with a property and an edge, and 5% remove an edge. The ledger also prints its mean write per operation. The hub workloads in Table 8 do not gate the rule.

| Workload | Shape | Role |
| --- | --- | --- |
| `hub-newcomer-legal` | 4,095 writers listed, then a newcomer that sorts first, so the clone holds the 4,096-writer limit. Before #1292 this was the worst legal insertion. Since #1292 its newcomer is not a boundary; a boundary newcomer costs more (`hub-successive-newcomers`). | Diagnostic under the hub ruling |
| `hub-first-writer` | 4,096 writers listed, so the newcomer is the 4,097th. Local writes refuse it; only sync can bring it. | Diagnostic under the hub ruling |
| `hub-existing-writer` | After the `hub-first-writer` newcomer, two listed writers alternate 200 writes of the edge `m → hub`. The first write creates that edge; the other 199 add it again, and each of them mints a new dot. | Stress witness for edge re-adds; under ruling Q-2, a diagnostic only when `edge-upsert` passes the stop rule |
| `hub-successive-newcomers` | 4,096 writers join one at a time, each sorting first. The window total is the cumulative cost. | Diagnostic under the hub ruling |

_Table 8. Hub workloads of the ledger. They measure the worst cases of the directory and of re-adds, and none of them stops a slice by itself._

At `ccd705546`, against the merge base `e41c7f38e`, every representative workload passes: F1 −4.35%, `history-8w` −25.45%, `margins` +5.01% and `edge-upsert` +8.25%. Before #1288, `edge-upsert` stopped at +10.68%. Because `edge-upsert` passes, `hub-existing-writer` is a diagnostic; it costs +0.15% net, so a same-writer re-add into a hub costs what the baseline paid.

Layout 7 ([#1292](https://github.com/git-stunts/git-warp/issues/1292)) was measured at `0f97ab9d6` against the merge base `f7f4ef873`. Every representative workload passes: F1 +0.45%, `history-8w` +0.17%, `margins` +0.45% and `edge-upsert` +0.36%. The selection bytes per write (blocks and directory) grow by 1.8% on F1, from 1,590.7 to 1,619.0. The directory bytes alone grow by 9.7% to 12.0% (F1 289.7 to 318.0, `margins` 188.0 to 210.6), because a leaf also stores its end and its root flag. The hub diagnostics fall by about 99%: `hub-newcomer-legal` from 545,650 to 3,314 bytes, `hub-first-writer` from 545,782 to 3,314, and the mean of `hub-successive-newcomers` from 273,660.4 to 4,705.3. Its largest write falls from 545,650 to 26,361. A fold that changes a hub directory reads its root, about 8 KB with 4,096 generated writer ids. The leaf target of 16 was chosen by measurement over 64 (6 boundary bits). The two give the same representative rows. On `hub-successive-newcomers` a target of 64 writes 11,387.7 bytes per join against 4,705.3, and its largest write is 44,912 bytes against 26,361. It reads 3,399.7 root bytes per join against 11,973.6.

**Read cost (#1292 F-2).** A full read of one directory opens more, smaller records than S2 did. Table 8a gives the directory records and bytes that a neighbourhood read of the hub opens, from `node test/performance/selection-read-cost.ts 512 4097`, run on the candidate `src/` and on the baseline `src/` (`f7f4ef873`) in one image.

| Entries in `in/hub` | S2 pages | Layout 7, target 16 | Layout 7, target 64 |
| ---: | --- | --- | --- |
| 512 | 3 records, 22,727 bytes | 35 records, 27,395 bytes (+20.5%) | 13 records, 24,247 bytes (+6.7%) |
| 4,097 | 17 records, 181,405 bytes | 244 records, 215,071 bytes (+18.6%) | 64 records, 189,317 bytes (+4.4%) |

_Table 8a. Directory read cost of one full directory. The bytes grow because each leaf repeats its key fields and end, and the root repeats each boundary._

The target of 64 reads about a quarter of the records of the target of 16, and fewer bytes, but writes 2.4 times the bytes per join on `hub-successive-newcomers`. The target of 16 is kept, because the write side is the cost that the ledger gates.

**Refusals.** The selection records and their reads refuse with the codes in Table 9.

| Code | When |
| --- | --- |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | A stored block bitset is not exactly 128 bytes, or a stored directory mask is not exactly 8 bytes |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | The directory marks a block live whose record is absent, or a block exists whose chunk the directory does not list, found when the fold next writes that block and the write moves the directory; or a directory with a root lost its root, its tail or a leaf that the root lists, or a leaf holds an entry of another leaf, found when the fold next changes that OR-Set's directory (#1292). See [Consistency checks](#consistency-checks) for what S1 does not detect |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | A neighbourhood or label read finds an edge index directory with a root that lost its root, its tail or a listed leaf, or a leaf that holds an entry of another leaf; a block that a mask marks whose record is absent or has no members; a member that no add tagged (the `E_RETAINED_ADDRESS_MISSING` refusal is kept as the error's `cause`); a member none of whose edges starts or ends at the node of `out/<node>` or `in/<node>`, or has the label of `label/<label>`, checked before liveness; or an edge that an index names whose record is absent |
| `E_CONE_RECORD_INVALID` (`ConeRecordError`) | A block's offsets do not ascend inside the block, or name counter 0, or its index is outside the chunk; a directory mask names a block outside the chunk; a directory leaf or root breaks a bound of Table 5: entries or ends out of order or of another OR-Set, a boundary chunk inside a leaf or in the tail, a leaf end that is not its last entry or not a boundary, a leaf with an end that is not under a root, a tail of a directory without a root that lists no entry, or a root with no end |
| `E_CONE_DIRECTORY_CAPACITY` (`ConeDirectoryCapacityObstruction`, returned, not thrown) | A fold would publish a directory root or leaf whose encoding breaks the decode bound (5 MiB or 1,000,000 data items). Nothing is published; a receipt reports `cone_directory_capacity` with the hint `await_multilevel_directory`. See "Directory capacity" above |
| `E_RETAINED_GEOMETRY_UNSUPPORTED` | A block or directory record to encode is of a selection geometry other than v1 |

_Table 9. Refusals of the selection plane. Each one is typed, so a caller branches on the code and never on the message._

A selection plane that refuses is corrupt or of an unknown geometry; a normal fold never produces these refusals.

### Consistency checks

The fold checks a block against its directory entry only when it next writes that block and the write moves the directory: the block gets its record, or gains its first or loses its last live member. A normal fold or a crash cannot make them disagree: publication happens only after the session commits, and every fold keeps each mask equal to the blocks with a live member. Only a corrupted store, such as a records root grafted from elsewhere or a store defect, can. S1 does not detect these three shapes of such a store:

- a mask bit for a block whose record is absent, when the fold rewrites the leaf for a change to another block;
- a block with live members whose mask bit is clear;
- a block with live members whose chunk the directory does not list.

The directory records (#1292) catch a lost record only in a directory that has a root. A read or fold refuses a root without a tail, a tail that names an absent root, an absent leaf that the root lists, and a leaf that holds an entry of another leaf. Neither a read nor a fold detects these shapes:

- a directory without a root that lost its tail: it reads as empty;
- a directory that lost its root and its tail together: it reads as empty, and its listed leaves are never opened;
- a stale root that lacks an end that a stored leaf has: that leaf is never opened, so its entries are missing from the read. A fold writes the root and the new leaf together, so only a corrupted store makes this shape.

The S2 neighbourhood read refuses an edge index block that its mask marks when that block is absent or has no members. It also refuses an index member whose edge record is absent: every representative is an add-dot of a folded edge, so that record exists. It refuses a member that none of its edges places in the index (the node or label is wrong), a member that no add tagged, and a directory with a root that lost its root, its tail or a listed leaf. The reader of #816 S4 must refuse the same shapes for the indexes it reads. A mask that leaves out a block cannot be found by a reader that opens only the masked blocks, so S4 or a later slice must own a separate consistency check for that shape.

## Refusals

Every refusal is a typed `WarpError`. The codes this contract owns are `RetainedGraphError` codes. The rows marked with another class come from the layers below. Table 10 lists them.

| Code | When |
| --- | --- |
| `E_RETAINED_WRITER_NOT_FOLDED` | The ordinal's writer chain is not in the manifest's frontier. Nothing is read |
| `E_RETAINED_ADDRESS_MISSING` | No element was added under the ordinal. This includes a counter past the writer's folded prefix: the frontier has no counter high-water, so such a counter pins and then reads one empty page |
| `E_RETAINED_ADDRESS_DUPLICATE` | More than one element was added under one dot |
| `E_RETAINED_ADDRESS_KIND_MISMATCH` | The ordinal and its page or record are of different kinds |
| `E_RETAINED_MANIFEST_MISMATCH` | A pin was resolved against another manifest. Nothing is read |
| `E_RETAINED_ORDINAL_OUT_OF_RANGE` | A counter, segment or local ordinal lies outside the geometry |
| `E_RETAINED_ORDINAL_INVALID` | An ordinal kind, or the kind of an `IdentifierDictionary` lookup, is not `node` or `edge` (the lookup reads nothing); a segment or pin lacks a valid part; or an ordinal lies outside the page asked |
| `E_RETAINED_GEOMETRY_UNSUPPORTED` | The ordinal geometry is not v1, or the selection geometry of a block or directory record to encode is not v1: the only ones the record trie stores |
| `E_RETAINED_GEOMETRY_INVALID` | A geometry has an invalid shape |
| `E_RETAINED_PAGE_INVALID` | An address page is not a cone dot page |
| `E_RETAINED_MANIFEST_INVALID` | A manifest or commitment lacks a valid part |
| `E_MISSING_OBJECT` (`PersistenceError`) | The record-trie root or a record is absent from the repository |
| `E_CRDT_INVALID_MINT_ID` (`CrdtError`) | The ordinal's writer id is not a mint id, for example an empty string |
| `E_INVALID_WRITER_ID` (`WarpError`) | The ordinal's writer id is not a valid writer chain name, for example one with a `/` |
| `E_CRDT_INVALID_COUNTER` (`CrdtError`) | The ordinal's counter is not a positive safe integer |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | The basis tree's `records` entry is not a tree, the records root or a trie directory below it is not a tree, or a stored record or page does not decode or does not match its trie path. Opening the manifest refuses the first case; the others refuse at the first read. The `cone/retained` ring is read through the same check, so one such entry refuses `retained(lane)` as a whole |
| `E_CONE_RECORD_INVALID` (`ConeRecordError`) | The identifier of an `edge` lookup is not an encoded edge key |
| `E_CONE_LAYOUT_UNSUPPORTED` (`ConeRecordError`) | The basis head or a retained entry uses another record-trie layout, layouts 4 to 6 included. Every read and every write of that lane throws this error; a write stores nothing: no writer-chain commit and no attempt ref. The application must submit the write again after the recovery in [Upgrade and recovery](#upgrade-and-recovery) |
| `E_CBOR_DECODE_BOUNDS` (`MessageCodecError`) | The basis frontier blob does not decode |
| `E_CONE_STORE_UNAVAILABLE` (`ConeStoreUnavailableError`) | The store could not be reached. This is not corruption, so the caller may retry |

_Table 10. Refusals of the ordinal contract and the layers below it. Only `E_CONE_STORE_UNAVAILABLE` invites a retry; the others name a wrong input, a missing chain or a damaged store._

A caller handles every refusal by its code and its class.

## Schema-1 commitment

The commitment is BLAKE3 over these fields, in order. Each field is written as its UTF-8 byte length in decimal, a colon, and its UTF-8 bytes:

1. `git-warp retained graph manifest`
2. `schema 1`
3. the record-trie layout marker
4. `ordinal geometry v1: segment 4294967296, page 256`
5. `frontier N`, where N is the number of writers
6. for each writer, in writer-id order: the writer id, the patch sha, and the Lamport clock in decimal

The record-trie root is not committed. In a CRDT the frontier fixes the logical state, and ordinals derive only from writer chains. The root is a physical artifact, and schema 1 does not prove it independent of fold order. Layout 6 removed the adjacency pages, which kept arrival order, but an exception-2 patch can still leave an empty block record that only some fold orders write (see "Fold order" in [Selection blocks](#selection-blocks)); #1044 slice 1 owns the canonical basis commitment. So a live clone and a rebuild at the same frontier share one commitment, and a pin survives recovery.

The manifest commitment is not the basis commitment that [#1044](https://github.com/git-stunts/git-warp/issues/1044) slice 1 owns. That one is a digest over record digests.

## Upgrade and recovery

Manifests and bases are derived, clone-local state, so every upgrade or recovery is a rebuild from the writer chains. The points below give the cases.

- A **layout-7** cone head opens as a schema-1 manifest. A layout-7 head is what this release writes.
- A head or retained entry of an older layout (1 to 6) refuses with `E_CONE_LAYOUT_UNSUPPORTED`. Layout 4 has no selection blocks (#816), so a selection over it would read every chunk as empty. Layout 5 has adjacency pages and node degrees but no edge indexes, so a neighbourhood read over it would find no edges. Layout 6 stores each directory in dense pages of 256 entries, which layout 7 replaces with content-defined leaves under a root ([#1292](https://github.com/git-stunts/git-warp/issues/1292)), so a read over it would find no directory. Nothing rebuilds such a head automatically. A write to the lane throws the refusal and stores nothing, so the application must submit it again after the recovery. Delete the clone-local cone refs of the lane: `refs/warp/<graph>/cone/head`, the strand refs under `refs/warp/<graph>/cone/strands/`, and `refs/warp/<graph>/cone/retained`, whose older entries also refuse. git-warp then folds the lane again from the writer chains, as [operations](../operations/README.md) describes for a damaged cone head. Writer chains are not changed. No published release wrote layout 4, 5 or 6: the latest release, v20.0.0, has no cone record store, so only repositories that ran unreleased v21 code have such heads (ruling M3 on #816 allows this refusal only before v21.0.0).
- A revert does not undo layout 7. Code from before layout 7 refuses a layout-7 head with `E_CONE_LAYOUT_UNSUPPORTED`, so after a revert the operator deletes the same cone refs again, and the lane folds again under the reverted code. The writer chains are not changed in either direction.
- The layout marker is part of the schema-1 commitment, so a manifest of a layout-7 basis has another commitment than a manifest of an older layout at the same frontier. A pin made under an older layout refuses with `E_RETAINED_MANIFEST_MISMATCH`. Pin it again; ordinals do not change.
- Manifests and bases are derived, clone-local state. To recover, rebuild from the writer chains. The commitment at the same frontier is unchanged, so pins still resolve.
- Schema 2 will add #1044 slice 1's canonical basis commitment to the preimage. Schema-1 pins then fail with `E_RETAINED_MANIFEST_MISMATCH`. Pin them again; ordinals do not change, so no data is lost.
- Schema 1 cannot detect a records root that is not the fold of its frontier, for example a stale graft or a store defect. A pin resolves under that root without refusal. Structural corruption still refuses (`E_CONE_RECORD_CORRUPT`, `E_MISSING_OBJECT`). Detection arrives with schema 2, which commits to #1044 slice 1's basis commitment over record digests.
- Retention of manifests through git-cas pages, bundles and `publications.commit` belongs to #1044 slice 2. Until then, the basis head and the `cone/retained` ref keep a manifest reachable. A retained checkpoint and the live head of one basis are the same manifest.

No upgrade or recovery changes a writer chain or an ordinal; at most a pin must be made again.
