---
title: Retained graph manifests and ordinals
summary: Explains how retained graph manifests, ordinal geometry, and record-trie cone bases represent a graph at a writer frontier.
type: explanation
visibility: public
created: 2026-11-08T04:17:15-08:00
---

# Retained graph manifests and ordinals

> **Status:** Internal in the unreleased v21.0.0 line ([#815](https://github.com/git-stunts/git-warp/issues/815), [#816](https://github.com/git-stunts/git-warp/issues/816)). No public API exposes these types yet. This page is the contract for their consumers, such as the Roaring selection plane ([#816](https://github.com/git-stunts/git-warp/issues/816)) and recursive graph references ([#819](https://github.com/git-stunts/git-warp/issues/819)).
>
> No production code reads a manifest yet. The three readers, `RetainedGraphManifestReader`, `OrdinalAddressResolver` and `IdentifierDictionary`, are test-support verifiers in `test/helpers/retained/` ([#1517](https://github.com/git-stunts/git-warp/issues/1517)). The tests use them to check the address pages that the cone fold writes. The node selection read does not need them, because it resolves its members through the address pages directly ([#1527](https://github.com/git-stunts/git-warp/issues/1527)).

A retained graph manifest is the cone basis seen as the one retained representation of a graph at a writer frontier. It adds no second persisted format. The selection plane is one more record family of the same record trie (since layout 8, see [Selection blocks](#selection-blocks)), not a second root. The edge posting lists (since layout 9) are one more family of that trie (see [Edge posting lists](#edge-posting-lists)). Layout 10 adds the [presence blocks](#presence-blocks) to the selection family. Layout 11 ([#1678](https://github.com/git-stunts/git-warp/issues/1678)) adds no family: it says that each record holds the clears that a concurrent write overruled.

```text
RetainedGraphManifest
  schema 1
  layout      record-trie layout marker of the store
  geometry    ordinal geometry v1
  basis       record-trie root + writer frontier
  commitment  BLAKE3 over schema, layout, geometry and frontier
```

_Listing 1. The parts of a retained graph manifest. Every part derives from the cone basis, so the manifest adds no stored format of its own._

In Git storage, each cone basis tree holds the `layout` marker blob, the `frontier` blob, the canonical CBOR `witness` blob (`ConeBasisWitness`, [#1501](https://github.com/git-stunts/git-warp/issues/1501)), the optional `owned-references` mark blob (`#1310`), and, once any patch is folded, the `records` trie. Opening a pre-`#1501` basis tree that omits `witness` fails closed with `DerivedBasisRebuildRequiredError` (`E_DERIVED_BASIS_REBUILD_REQUIRED`) so recovery rebuilds the basis from writer chains; a non-blob or corrupt `witness` entry fails closed with `E_CONE_RECORD_CORRUPT`, and a `witness` blob that exceeds the shared CBOR decode bound fails closed with `E_CONE_RECORD_OVER_BOUND`.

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

The selection plane ([#816](https://github.com/git-stunts/git-warp/issues/816)) keeps sets of ordinals in the `selection` record family of the record trie. The fold keeps every index current, and every fold order gives each block the same members. Every fold order writes the same bytes, except in one case of exception 2 that "Fold order" below gives. Each index has its own blocks. Each index has its own directory, except that the property and content indexes share one directory for each OR-Set. Table 3 shows the indexes.

| Index | Its members | Since |
| --- | --- | --- |
| `live` | For each OR-Set, the live ordinals | S1 |
| `out/<node>` | The representatives of every edge that starts at the node | S2 |
| `in/<node>` | The representatives of every edge that ends at the node | S2 |
| `label/<label>` | The representatives of every edge that has that label | S2 |
| `property/<key>` | The nodes and edges that show the property key, on the dots that [Presence blocks](#presence-blocks) gives | S3 |
| `content` | The nodes and edges that show byte content, on the same dots | S3 |

_Table 3. Selection indexes. The `out`, `in` and `label` indexes hold representatives, not every add-dot, so a re-add by the same writer does not touch them._

The three edge indexes replace the adjacency pages, and node records no longer carry degrees. An edge's representatives are the least add-dot of each writer that added it ([#1288](https://github.com/git-stunts/git-warp/issues/1288)). The counters of a writer's own chain rise, so in a normal history this is the writer's first add of the edge: the representative joins the edge's three indexes when the fold meets that add, and the writer's later re-adds of the same edge change no representative. A smaller add-dot of the same writer can arrive later only under exception 1 (a reused counter) or exception 2 (another writer's patch carried the dot). Then the smaller dot replaces the larger one: it joins the three indexes, and the larger dot leaves each index except where another edge that the dot tagged ([#1022](https://github.com/git-stunts/git-warp/issues/1022)) still has it as a representative. Re-adds that change no representative and every remove change only the `live` index. A representative can be dead while its edge lives through a later add, so a read decides liveness from the edge's record, not from the `live` index. The edge labels are the only label concept. There is no node-label index, and no index of property values in v21.0.0.

**Geometry.** Selection geometry v1, "chunk 65536, block 1024", cuts each 2^32 ordinal segment of ordinal geometry v1 into chunks of 65,536 local ordinals, the unit the directory lists, and stores each chunk in up to 64 blocks of 1,024 ordinals, one record each. A 256-counter dot page lies inside exactly one block. Table 4 gives the facts of the geometry.

| Fact | Value |
| --- | --- |
| Chunk | `floor(local / 65536)` inside the ordinal's segment |
| Block | `floor((local mod 65536) / 1024)` inside the chunk; the block offset is `local mod 1024` |
| Block record | One per index, OR-Set, writer, segment, chunk and block. An `out`, `in` or `label` index holds only the edge OR-Set. Its members are stored as one canonical bitset of exactly 128 bytes: bit `i mod 8` of byte `floor(i / 8)`, least significant bit first, is block offset `i`. Every block record has the same size, and one set of members always gives the same bytes. The stored form is not a Roaring serialization |
| Live dot | An add tagged an element with the dot, and no remove of that element named it. A dot that two adds tagged is live while one of them is; resolution then refuses it with `E_RETAINED_ADDRESS_DUPLICATE` |
| Block exists | A `live` block exists when its block has at least one dot with an owner. Its members are the live dots and can be none, because the record trie never removes a record. An edge index block exists once it has a member. It keeps a member unless a replaced representative was its last one; then it keeps an empty record. A presence block exists once an element that holds the register has an add-dot in it, shown or not. An absent block is an empty set |
| Directory | One pair of radix-4 trees per index and OR-Set; the presence indexes of an OR-Set share one pair. The hash tree stores one entry for each chunk that has a block, with a 64-bit mask for its live blocks. The ordinal tree lists the same chunks in writer, segment, and chunk order for bounded paging. |

_Table 4. Selection geometry v1. Every block record has the same size, and the directory tells a reader which blocks to open._

**Fold order.** Owners only grow, and the live set is a function of the folded patches. The representatives are a function of the edge records too: the least add-dot of each writer. So the members of every block and the masks of every directory entry do not depend on fold order. In a history where every add-dot belongs to the writer of its patch, a writer's chain folds in order and its counters rise, so no representative is ever replaced, and every fold order writes the same bytes. A reused counter (exception 1) replaces a representative, but within one chain, whose order is fixed, so every fold order still writes the same bytes. Under exception 2, a smaller dot of writer *Y* can arrive after a larger one in some fold orders and before it in others. When the two dots lie in one block, every order still writes the same bytes. When they lie in different blocks, the orders that met the larger dot first keep its block as an empty record, and, when the dots lie in different chunks, its directory entry with an empty mask. Other fold orders never write these. The members and every read still agree (`ConeSelectionLeastDot.test.ts`). The records root then depends on fold order, which schema 1 does not commit to (see [Schema-1 commitment](#schema-1-commitment)). [#1132](https://github.com/git-stunts/git-warp/issues/1132) tracks the refusal of such adds at fold time, which removes this case. A remove folded before its add makes no `live` block; when the add comes, the block appears, empty, exactly as after add then remove. To replace a representative, the fold reads the dot's page and the records of the other edges that the dot tagged, because the dot stays a member where another edge keeps it. When the page does not claim the dot for the edge, or another edge that the claim names has no record, the fold refuses with `E_CONE_RECORD_CORRUPT`; it does not read them as empty and drop a live edge from the index. The fold refuses in the same way when the block of the replaced representative has no record. This check does not read the directory, so it also refuses when the directory of the index is lost with the block ([#1317](https://github.com/git-stunts/git-warp/issues/1317)).

**What a fold writes.** A patch writes the selection blocks whose members change. When a block gains its first member or loses its last, the fold updates the corresponding mask in the hash tree. A chunk's first block adds its entry to both trees. A new entry that overfills its bucket splits at the first differing route digit. The fold stages the affected routes and the records created by that split.

**Directory capacity.** Layout 8 uses radix 4 and at most 32 entries per bucket. A branch compresses a common prefix and records the chunk count of each child slot. Zero denotes an empty slot. The hash route starts with 128 radix-4 digits of BLAKE3-256 and ends with the canonical chunk identity. Two chunks with the same full hash can still separate by that suffix. A complete route without another digit is a corrupt-state refusal. The ordinal route uses the identity alone to preserve writer, segment, and chunk order. Both routes have finite maximum depth. The encoder and decoder apply the shared 5 MiB and 1,000,000-item record limits as well as node-specific bounds.

A writer's first add of an edge writes its `live` block and one block of each of the three edge indexes, `out/<from>`, `in/<to>`, and `label/<label>`. A changed mask updates its hash route. A new chunk entry also updates its ordinal route. A writer's later re-add of the same edge writes only its `live` block. An edge add leaves its endpoint node records alone.

Each node and label has its own directory. A writer already listed in one directory can be new to another. The writer also inserts a new entry when its counter first lands in a different chunk. The fold session flushes at 4,096 staged records, including block and directory records.

In the pinned layout-8 ledger, the diagnostic `hub-newcomer-legal` write used 10,082 encoded bytes against 3,314 on layout 7. For `hub-successive-newcomers`, mean bytes grew from 4,705.3 to 7,241.6 and the maximum fell from 26,361 to 14,120. These diagnostic workloads account for larger directory changes separately from representative write acceptance. [Measured ledger](https://github.com/git-stunts/git-warp/pull/1366#issuecomment-7442524409)

Layout 9 changes no directory record, and adds the edge posting records to the same writes. At `7a498b148` against `main` at `821199547`, the `hub-newcomer-legal` write grew from 14,186 to 14,900 bytes (+5.03%). For `hub-successive-newcomers`, mean bytes grew from 10,955.4 to 12,366.3 (+12.88%) and the maximum from 17,126 to 18,761. [Layout-9 ledger](https://github.com/git-stunts/git-warp/pull/1535#issuecomment-7940559183)

**Page limits.** The selection records have fixed-size blocks and checked directory records, as Table 5 shows.

| Unit | Bound |
| --- | --- |
| Block bitset | Exactly 128 bytes, 1,024 members at most |
| Block index | 0 to 63 |
| Directory bucket | 1 to 32 distinct chunks, in strictly ascending order and within the node's route prefix and OR-Set. Ordinal buckets carry a zero mask. |
| Directory branch | A compressed radix-4 prefix with two to four occupied child slots. Each occupied slot names a child record and states its chunk count. |
| Directory mask | Exactly 8 bytes, least significant byte first |

_Table 5. Page limits of the selection records. The codec rejects any stored record outside them._

The codec decodes a block bitset by length and bit position only; no WASM code reads stored selection records. `npm run test:selection-memory` folds two generated histories under a 384 MiB container limit. Then it opens the store again and pages through node and edge selections that few and most elements match. It reports the peak staged records, the peak RSS and the elements of each selection. A selection read intersects the stored blocks themselves and builds no bitmap in WASM memory, so the `roaring-wasm` conditions of the #816 decision record (D10) apply to nothing today.

**Neighbourhood reads.** `ConeReader.neighbourhoodRecords` reads a node's live incident edges through the plane, in two passes: one for `out/<node>`, one for `in/<node>`. Each pass reads the index's directory over the edge OR-Set (both roots, then the hash tree's descendants), then the blocks that the masks mark, in one batch. It reads each member's dot page (#815) and resolves the member to every edge its dot tagged: one edge, or two or more for a legacy dot that tagged several ([#1022](https://github.com/git-stunts/git-warp/issues/1022)). It keeps the edges that start (for `out`) or end (for `in`) at the node, then opens the record of each kept edge, once, and keeps the live ones. A member none of whose edges starts or ends at the node refuses with `E_CONE_RECORD_CORRUPT` before liveness is decided, and so does a member that no add tagged or an edge whose record is absent. A label read checks the label the same way. No Roaring or WASM code is involved. Each pass gives its edges in ordinal order of their first representative, so the result does not depend on fold order. The neighbourhood's `selectionKeys` name every directory record, block, dot page and edge record the read opened, including a requested hash or ordinal root that was absent; the neighbourhood reuses those edge records and does not read them again.

The read opens the record of every edge the index names, removed edges included. The member rule that #1288 replaced (every add-dot of an edge a member) instead intersected each block with the `live` block over the same ordinals. Spike #1288 measured both on the `edge-upsert` workload, reading every index it touched. Adjacency reads open about the same records and bytes either way (`out`: 11,751 records and 30.30 MB against 11,618 and 30.56 MB). A label read opens one edge record per named edge: 3,813 records and 1.49 MB for the 4 label reads, against 162 records and 577 KB with the intersection. An edge-liveness bitmap over the representatives would keep the intersection's read cost, but its writes stopped `edge-upsert` at +12.80%.

**Charging certificates.** Each table states what pays a write cost of S2, how often, and which test falsifies the bound. E is the number of entries in a directory. Layout 7 ([#1292](https://github.com/git-stunts/git-warp/issues/1292)) replaced S2's dense pages of 256 entries with content-defined leaves and a root, and layout 8 ([#1347](https://github.com/git-stunts/git-warp/issues/1347)) replaced that flat root with a recursively bounded radix-4 directory of fixed-capacity buckets (`B = 32`) and internal branches. A segment holds a whole number of chunks (2^32 ordinals, 65,536 chunks of 65,536), so a segment transition is always also a chunk boundary.

Table 6 gives the first-touch join: a new directory entry ([ruling Q-1](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948), [ruling A](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391830001)).

| Property | S2 |
| --- | --- |
| Charging identity | `(writer, index, segment, chunk)`: one directory entry. |
| Trigger | The first member of that writer, in that segment and chunk, in that index: a newcomer's first write, a listed writer's first edge into a populated node or label, or the writer's first entry in a new chunk: for `live`, the first dot with an owner, even one that a remove already named; for an edge index, the first representative. A re-add of an edge the writer already added is not a member of an edge index, so it opens identities only in `live`. |
| Multiplicity | At most once per identity. One edge add can open identities in up to four directories: `live`, `out/<from>`, `in/<to>` and `label/<label>`. |
| Persistence | Directory entries and records are never removed, so the entry stays, also when a replaced representative empties a block. Removal, re-addition, a session flush after each record, a reopen through the codec and a rebuild in another fold order do not charge an identity again. The cone store has no compaction. |
| Maximum cost | One insertion changes the route in each of the two trees. A full bucket splits at the first differing digit and redistributes its entries with the new chunk. The fixed bucket capacity and maximum route depth bound the work without using the directory's total cardinality. |
| Reset conditions | Only a new identity: the writer's counters reach a new chunk or segment. Counter gaps cannot add identities: a chunk in which the writer has no member of the index has no entry. |
| Aggregate bound | For E inserted identities in an index, the insertion cost is at most E times the maximum bounded insertion cost. Later mask changes add hash-route work. Use the production ledger to measure encoded bytes and actual split costs for a workload. |
| Witness | `ConeHubNewcomer.fixture.test.ts`: a newcomer joining a hub with 512 and 4,096 listed writers, the listed writer's first edge into populated indexes, the case that removal, re-add, flush, reopen and rebuild do not charge it again, and the new block and new chunk cases. `ConeSelectionIndexer.test.ts` checks that the stored directory equals a reference directory built from scratch. |

_Table 6. Charging certificate of the first-touch join. Each identity pays for insertion once, even if one of its masks later becomes empty._

Table 7 gives the edge re-add ([ruling Q-2](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948), [#1288](https://github.com/git-stunts/git-warp/issues/1288)).

| Property | S2 |
| --- | --- |
| Charging identity | `(writer, edge)`: the writer's least add-dot of the edge, its representative. Exception 1: a pre-#1013 chain that reused a counter can add the edge again under a smaller counter. That add replaces the representative and charges `(writer, edge)` again: three block writes, and directory changes as for a first touch. A patch that carries another writer's smaller dot (exception 2) charges the same way. New writers produce neither. |
| Trigger | The first add of an edge by a writer that has not added it before, also when another writer added it (a first touch per writer and edge). A re-add by a writer that already added the edge triggers nothing in the edge indexes; like the baseline, it writes one `live` block. |
| Multiplicity | At most once per writer and edge, except for the replacements of exceptions 1 and 2. |
| Persistence | A representative changes only when a smaller add-dot of the same writer arrives (exceptions 1 and 2), and records are never removed. Removal, re-addition, a reopen through the codec and a rebuild in another fold order do not charge it again. |
| Maximum cost | One block record in each of `out/<from>`, `in/<to>` and `label/<label>`, beside the `live` block every add writes. A block is at most 128 bytes of members plus its key fields, about 250 bytes encoded. If the representative opens a new block, a directory mask changes in place (one hash-tree bucket per directory); if it opens a new chunk, the first-touch join applies. |
| Reset conditions | Only a new identity: another writer's first add of the edge. |
| Aggregate bound | At most 3 W blocks per edge, where W is the number of writers that add it. A workload where writers re-add edges that other writers made pays this on each first touch: in the 4-writer round robin of `edge-upsert`, most re-adds are first touches. |
| Witness | `ConeHubNewcomer.fixture.test.ts` (a re-add by the same writer stages only its `live` block, in the same chunk and in a new block or chunk; another writer's first touch stages the three blocks once), `ConeAdjacencySelection.test.ts`, `ConeSelectionRepresentatives.test.ts`, `ConeSelectionLeastDot.test.ts` (replacements under exceptions 1 and 2), and the `hub-existing-writer` and `edge-upsert` ledger rows. |

_Table 7. Charging certificate of the edge re-add. Only a writer's first add of an edge pays the three index blocks; its later re-adds pay only the `live` block, as the baseline did._

Both certificates name an identity that pays once and a test that would fail if it paid again.

**Cost accounting.** The [#816 ruling of 2026-12-03](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7384541200) judges the plane by the net cost of the whole write, against a matched baseline, on each representative workload. A workload stops a slice when its mean write grows by more than 10%. The cost of the selection records alone is a diagnostic. The original rule compared the selection bytes with the bytes outside the plane. That boundary stopped being useful in S2: the edge indexes made the plane larger, but they also removed the adjacency pages and the endpoint node rewrites outside the plane. On F1 the plane grew from 437.6 to 1,590.7 bytes per write, and the bytes outside it fell from 6,082.9 to 4,646.3, so the whole write fell by 4.35%. The old ratio counted the moved cost against the plane and did not count the saving. `npm run test:selection-cost -- <baseline-ref>` builds one COPY image from `HEAD`, measures each workload on `HEAD`'s `src/`, then on the baseline's `src/` with the same measurement code. It then prints the cost displacement ledger: the added plane cost, the eliminated non-plane cost and the net cost per write of each workload, the p95, p99 and maximum write beside the mean, and the bytes per write of each record category.

It also prints the directory records each write rewrote (dense pages in S2, leaves and roots in layout 7, buckets and branches in layout 8), the directory bytes, the index block bytes, the window total and the write latency, each as a separate figure. A table of its own gives the root costs apart from the leaf costs: leaf bytes, root bytes, and per write the root records written, the time to serialize them and to hash their keys, and the root records and bytes read. It exits 1 when a representative workload stops. The representative workloads are F1 (one writer, 30,000 patches, last 2,000 writes measured), `history-8w` (the eight-writer S1 history, 2,000 patches) and `margins` (the cone showcase shape, 2,000 saves after the load) and `edge-upsert`. `edge-upsert` loads 1,000 nodes and 3,000 edges from 4 writers. Then it measures 2,000 one-action saves with shares that were fixed before its first measurement ([ruling Q-2](https://github.com/git-stunts/git-warp/issues/816#issuecomment-7391437948)): 40% add a live edge again with a new dot, 30% add a new edge, 20% set a node property, 5% add a node with a property and an edge, and 5% remove an edge. The ledger also prints its mean write per operation. The hub workloads in Table 8 do not gate the rule.

| Workload | Shape | Role |
| --- | --- | --- |
| `hub-newcomer-legal` | 4,095 writers listed, then a newcomer that sorts first, so the clone holds the 4,096-writer limit. Before #1292 this was the worst legal insertion. Since #1292 its newcomer is not a boundary; a boundary newcomer costs more (`hub-successive-newcomers`). | Diagnostic under the hub ruling |
| `hub-first-writer` | 4,096 writers listed, so the newcomer is the 4,097th. Local writes refuse it; only sync can bring it. | Diagnostic under the hub ruling |
| `hub-existing-writer` | After the `hub-first-writer` newcomer, two listed writers alternate 200 writes of the edge `m → hub`. The first write creates that edge; the other 199 add it again, and each of them mints a new dot. | Stress witness for edge re-adds; under ruling Q-2, a diagnostic only when `edge-upsert` passes the stop rule |
| `hub-successive-newcomers` | 4,096 writers join one at a time, each sorting first. The window total is the cumulative cost. | Diagnostic under the hub ruling |

_Table 8. Hub workloads of the ledger. They measure the worst cases of the directory and of re-adds, and none of them stops a slice by itself._

At `ccd705546`, against the merge base `e41c7f38e`, every representative workload passes: F1 −4.35%, `history-8w` −25.45%, `margins` +5.01% and `edge-upsert` +8.25%. Before #1288, `edge-upsert` stopped at +10.68%. Because `edge-upsert` passes, `hub-existing-writer` is a diagnostic; it costs +0.15% net, so a same-writer re-add into a hub costs what the baseline paid.

Layout 7 ([#1292](https://github.com/git-stunts/git-warp/issues/1292)) was measured at `0f97ab9d6` against the merge base `f7f4ef873`. Every representative workload passes: F1 +0.45%, `history-8w` +0.17%, `margins` +0.45% and `edge-upsert` +0.36%. The selection bytes per write (blocks and directory) grow by 1.8% on F1, from 1,590.7 to 1,619.0. The directory bytes alone grow by 9.7% to 12.0% (F1 289.7 to 318.0, `margins` 188.0 to 210.6), because a leaf also stores its end and its root flag. The hub diagnostics fall by about 99%: `hub-newcomer-legal` from 545,650 to 3,314 bytes, `hub-first-writer` from 545,782 to 3,314, and the mean of `hub-successive-newcomers` from 273,660.4 to 4,705.3. Its largest write falls from 545,650 to 26,361. A fold that changes a hub directory reads its root, about 8 KB with 4,096 generated writer ids. The leaf target of 16 was chosen by measurement over 64 (6 boundary bits). The two give the same representative rows. On `hub-successive-newcomers` a target of 64 writes 11,387.7 bytes per join against 4,705.3, and its largest write is 44,912 bytes against 26,361. It reads 3,399.7 root bytes per join against 11,973.6.

**Historical read cost (#1292 F-2).** Table 8a records the earlier S2 and layout-7 full-neighbourhood measurements, from `node test/performance/selection-read-cost.ts 512 4097`.

| Entries in `in/hub` | S2 pages | Layout 7, target 16 | Layout 7, target 64 |
| ---: | --- | --- | --- |
| 512 | 3 records, 22,727 bytes | 35 records, 27,395 bytes (+20.5%) | 13 records, 24,247 bytes (+6.7%) |
| 4,097 | 17 records, 181,405 bytes | 244 records, 215,071 bytes (+18.6%) | 64 records, 189,317 bytes (+4.4%) |

_Table 8a. Directory read cost of one full directory. The bytes grow because each leaf repeats its key fields and end, and the root repeats each boundary._

Layout 7 used the target of 16 because its write ledger gated the choice. Layout 8's [full reads](https://github.com/git-stunts/git-warp/pull/1366#issuecomment-7442473290), [paged reads](https://github.com/git-stunts/git-warp/pull/1366#issuecomment-7442782007), and [write ledger](https://github.com/git-stunts/git-warp/pull/1366#issuecomment-7442524409) compare against that layout. These in-memory read probes count requested or returned records and encoded payload bytes. They do not measure physical Git I/O.

Layout 9 keeps the directory of layout 8. Its [write ledger](https://github.com/git-stunts/git-warp/pull/1535#issuecomment-7940559183) shows the same directory records, directory bytes and index block bytes on every workload. The bytes it adds are the posting records of [Edge posting lists](#edge-posting-lists).

**Refusals.** The selection records and their reads refuse with the codes in Table 9.

| Code | When |
| --- | --- |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | A stored block bitset is not exactly 128 bytes, or a stored directory mask is not exactly 8 bytes |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | A mask marks a block whose record is missing, a block lacks a required directory entry when the fold changes its mask, a fold replaces a representative whose block has no record, or a directory has only one root, an absent listed child, or an invalid node. See [Consistency checks](#consistency-checks). |
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | A read encounters a missing required directory node, a mask whose block is missing or empty, a member with no add owner, a member that does not belong to the selected adjacency or label, or an index member whose named edge record is absent. A missing add owner retains `E_RETAINED_ADDRESS_MISSING` as its cause. |
| `E_CONE_RECORD_INVALID` (`ConeRecordError`) | A block offset lies outside the block or its index lies outside the chunk. |
| `E_CONE_DIRECTORY_CAPACITY` (`ConeDirectoryCapacityObstruction`, returned rather than thrown) | A fold would publish a directory record that exceeds a shared codec bound. It keeps the previous root and frontier. |
| `E_RETAINED_GEOMETRY_UNSUPPORTED` | A block or directory record to encode is of a selection geometry other than v1 |

_Table 9. Refusals of the selection plane. Each one is typed, so a caller branches on the code and never on the message._

A selection plane that refuses is corrupt or of an unknown geometry; a normal fold never produces these refusals.

### Presence blocks

Layout 10 ([#1293](https://github.com/git-stunts/git-warp/issues/1293), S3 of [#816](https://github.com/git-stunts/git-warp/issues/816)) adds one index for each property key and one index for byte content. `Optic(view).nodesWith()` reads the node blocks, see [Select nodes by what they have](optic-reads.md#select-nodes-by-what-they-have). `Optic(view).edgesWith()` reads the edge blocks and the `label` blocks, see [Select edges by what they have](optic-reads.md#select-edges-by-what-they-have). They hold which elements show a key, never a property value.

**Members.** An element holds a register from its first write, and shows it while the register is not cleared and not older than the element's removal or re-add. Table 9c gives the members for the `_content` register, which feeds two indexes.

| `_content` register | `property/_content` | `content` |
| --- | --- | --- |
| A nonempty string without a NUL | Member | Member |
| `null`, an empty string, a string with a NUL, or another type | Member | Not a member |
| Absent, cleared or stale | Not a member | Not a member |

_Table 9c. The two indexes of the `_content` register. Size and MIME registers alone never make byte content, and the fold reads no attachment blob._

- A node is a member on every add-dot, also a removed one, whether or not the node is alive. A read intersects the block with the `live` block. So a node removal writes no edge block, and a register that is newer than the removal needs no second write when the node comes back.
- An edge is a member on its representatives, only while the edge itself is alive. A read must not intersect these with the `live` block, because a representative can be dead while its edge lives. The read checks both endpoints before it opens the edge record.
- A legacy dot that two elements tagged ([#1022](https://github.com/git-stunts/git-warp/issues/1022)) stays a member while one of them shows the key. A selection read decides each of them from its record. It rules out an edge with another label by its key.

**Which blocks exist.** An element that holds a register gives that index a block at each of its add-dots, also when the register is cleared. The registers and the add-dots only grow, so the blocks that exist do not depend on fold order. A set and a clear that wins over it write the same keys, the same bytes and the same records root in both fold orders. The block that shows nothing stays as an empty record.

**One directory.** The presence indexes of one OR-Set share one directory. A mask bit says that at least one of them has a block at the position. It is set with the first such block and never cleared. A read of one key probes one block for each set bit, and a probe can miss where only another key has a block.

**What a fold writes.** A patch writes a presence block when its members change or when the block gets its first record. It writes a directory record only for the first presence block at a position. A write that sets a shown key to another value writes neither. Table 9d gives the certificate of the directory join.

| Property | S3 |
| --- | --- |
| Charging identity | `(writer, OR-Set, segment, chunk)` for an entry in both trees, and `(writer, OR-Set, segment, chunk, block)` for a mask bit. No property key is part of it. |
| Trigger | The first register of any key on an element with an add-dot at that position, or the first add-dot at that position of an element that holds a register. |
| Multiplicity | Once per identity. The new blocks of one patch go into one update, so a patch with K new keys writes D directory records and K blocks for each block position. D does not depend on K, and it is 0 for K = 0. |
| Persistence | A mark, an entry and a record are never removed. A clear, a removal, a re-add, a flush, a reopen and a rebuild do not charge an identity again. |
| Reset conditions | Only a new position. |
| Witness | `ConePresenceDirectoryBound.test.ts`: 0, 1, 8 and 64 keys against 512 listed writers that fill the same keys, repeat touches, a new block, a new chunk and a bucket split. `test/performance/presence-write-bound.ts` measures the same fold with 4,095 listed writers. |

_Table 9d. Charging certificate of the shared presence directory. A property key costs one block, never a directory insertion of its own._

**Measured cost.** A newcomer adds one node with K property keys. The 4,095 listed writers fill the same keys on their own nodes first, so the clone holds the local limit of 4,096 writers; a 4,097th writer can come only through sync. Table 9e gives what the newcomer writes.

| K | Directory records | Directory bytes | Presence blocks | Block bytes | Other selection records |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 | 0 | 9 |
| 1 | 8 | 2,047 | 1 | 255 | 9 |
| 8 | 8 | 2,047 | 8 | 2,040 | 9 |
| 64 | 8 | 2,047 | 64 | 16,374 | 9 |

_Table 9e. The shared presence directory at 4,095 listed writers. The directory cost is the same for every K above 0, and each key adds one block._

Table 9f gives the mean write against `779f4504a`, the last commit before S3.

| Workload | Before S3 | Layout 10 | Net |
| --- | ---: | ---: | ---: |
| `f1` | 6,794.4 | 7,329.1 | +7.87% |
| `history-8w` | 3,914.7 | 4,257.6 | +8.76% |
| `margins` | 5,872.3 | 6,245.7 | +6.36% |
| `edge-upsert` | 4,400.8 | 4,449.5 | +1.11% |

_Table 9f. Write cost of the presence indexes, with F1 at 5,000 patches. The property blocks are almost the whole difference. No representative workload reaches the stop rule of +10%._

A read of one key opens the directory, probes one block for each marked position, and then reads the `live` blocks (nodes only), the address pages of the members, the endpoint records (edges only) and the record of each visible owner once. It resolves up to 64 members in one step, and each step reads the address pages of its members, so two steps can read one page. Table 9g gives the record counts for 300 nodes in one block (`ConeNodeSelectionPager.test.ts`). The store of that test refuses every record of a node that does not match.

| Key | Directory records | Block hits | Block misses | `live` blocks | Address pages | Owner records |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Absent | 2 | 0 | 1 | 0 | 0 | 0 |
| Cleared on every owner | 2 | 1 | 0 | 0 | 0 | 0 |
| On 4 nodes, one of them removed | 2 | 1 | 0 | 1 | 2 | 3 |
| On every node, one of them removed | 2 | 1 | 0 | 1 | 6 | 299 |

_Table 9g. Read cost of a presence selection. The work before the owner records follows the marked positions, not the number of nodes._

**Refusals.** The fold checks only the presence blocks that its patch moves. The proof comes from the node and edge records that the fold reads for the elements that the patch names, as they were before the patch. An element that had a register and an add-dot proves that the shared directory of its OR-Set exists, that the directory marks the position of the add-dot, and that each block of its registers exists there. The fold reads no other record for this proof. The fold refuses with `E_CONE_RECORD_CORRUPT` in these cases:

- A moved block that one of those records proves has no record, also when the shared directory is lost with it.
- The patch makes the first record of a block, both roots of the shared directory are absent, and one of those records proves that the directory exists. So the first `score` of an element that already shows `title`, or a new add-dot of it in another block, does not replace a lost directory with a new one.
- The patch makes the first record of a block, and the shared directory has no mark at the position of a moved block that is stored or that one of those records proves.
- The fold clears a member that its dot page does not claim, or another owner of a cleared shared dot has no record.

A mark without a block of the same key is legal and not a refusal.

**Limit.** The fold does not find a loss that those records cannot prove, or that is outside the blocks that the patch moves:

- No element of the patch had a register and an add-dot at the damaged place. The fold takes the lost block, mark or directory for a first write. For example, `a` shows `title`, the shared directory is lost, and a patch gives `bare`, a node without a register, its first `score`. The fold writes a new directory that marks only the block of `bare`. If `a` is in another block, a read of `title` then omits `a` and reports no error.
- The patch makes no first record. The fold then does not open the directory, so it does not see a lost directory or mark.
- The patch moves no block at the damaged place, for example when it only gives a shown key another value, or when it adds `a` again in one block and the mark of another block is lost.

A check of the whole presence plane against the element records belongs to repair, not to the fold. git-warp has no such check today. The recovery is the one for `E_CONE_RECORD_CORRUPT` in the [operations guide](../operations/README.md#when-execute-rejects): a rebuild of the lane head from the writer chains makes the plane again.

A selection refuses with `E_CONE_RECORD_CORRUPT` when a block, a directory record or an address page that it opens is damaged, when only one root of the directory is there, and when no record supports a member. A node selection also refuses when a member has no `live` block. An edge selection also refuses when the directory of its label marks a block that is absent or empty. It does not open an edge that lost a node, or an edge with another label that shares an add with a member. So it cannot check the bits of the first, and of the second it checks only the label. A lost Git object also refuses: with `E_MISSING_OBJECT`, or with `E_CONE_STORE_UNAVAILABLE` when it is the tree of the records root.

**Limit of the read.** A read trusts the content of each record that it can open. A record that was itself written wrongly can therefore give a short answer with complete coverage. Examples are a missing block or directory, a lost `live` or presence bit, and a cleared bit in a directory mask. The read cannot tell these from a key that no node has. An edge selection also takes a missing node record as a node that is not alive, and a missing property or content block as a key that no edge has there. Only a commitment over the records can show such damage to a read ([#1044](https://github.com/git-stunts/git-warp/issues/1044)). The repair check for it is [#1660](https://github.com/git-stunts/git-warp/issues/1660).

### Consistency checks

The fold checks a block against its directory entry only when it next writes that block and the write moves the directory: the block gets its record, or gains its first or loses its last live member. A normal fold or a crash cannot make them disagree: publication happens only after the session commits, and every fold keeps each mask equal to the blocks with a live member. Only a corrupted store, such as a records root grafted from elsewhere or a store defect, can. S1 does not detect these three shapes of such a store:

- a mask bit for a block whose record is absent, when the fold updates another block in the same chunk;
- a block with live members whose mask bit is clear;
- a block with live members whose chunk the directory does not list.

Layout 8 requires the hash and ordinal roots to be present together and agree on how many chunks they index. A read checks each opened child against the count in its parent and refuses a missing or incomplete child. A fresh read sees an empty directory when both roots are absent. Bounded paging also looks up each visited ordinal chunk in the hash tree and refuses if that entry is missing. The checks use records the page already opens and apply again on resume.

A fold also sees an empty directory when both roots are absent, so the directory alone cannot tell a chunk's first block from a store that lost a block and its directory. The fold refuses the case that it can prove: a fold that replaces a representative needs the record of that representative's block, whatever the directory holds ([#1317](https://github.com/git-stunts/git-warp/issues/1317)). A fold that only adds members to such a block still takes it for a first write.

The neighbourhood reader refuses a marked block that is absent or has no members. It also refuses a member without a matching add or edge record, or a member whose edges are outside the requested adjacency or label. A mask that omits a block still needs a separate consistency check, because readers open only the blocks they encounter through the mask.

## Edge posting lists

Layout 9 ([#1437](https://github.com/git-stunts/git-warp/issues/1437)) lists every edge in four posting lists of the record trie. They are the storage that positive-depth traversal reads (see [Optic reads](optic-reads.md#observer-relative-noninterference)). A traversal opens the list of every label, or one list for each label of its request, and reads the live edges in edge key order from the key of the last edge it emitted.

| List | Holds |
| --- | --- |
| `out`, node, label | The edges from the node that have the label |
| `out`, node | Every edge from the node |
| `in`, node, label | The edges to the node that have the label |
| `in`, node | Every edge to the node |

_Table 9a. The four posting lists that hold one edge. The subject node of a list is the `from` node for `out` and the `to` node for `in`._

**Scope.** A list holds only edges of its own direction, subject and label. Its record keys derive from those three values. So a read of one list opens no record of another list, and the records it opens do not change when edges with another label, another direction or another subject change.

**Order.** A list is a path-compressed radix-4 trie in the family directory `p`, with at most 32 entries per bucket, the capacity of the selection directories. The route of an edge is the rest of its edge key after the subject (the other node, then the label in an every-label list), nine radix-4 digits for each UTF-16 code unit, then nine zero digits. No route is a prefix of another route. A walk in digit order gives the edges in edge key order, the order of the `afterEdgeKey` cursor.

**Entries.** A list names an edge from its first add dot. Each entry is the edge key and one flag: live or dead. A remove marks the entry dead, and a later add marks it live again. An entry is never taken out, because the record store replaces records and never deletes them. Add dots only grow, so the entries of a list are a function of the folded patches, and every fold order writes the same bytes. A fork stores, for each child slot, the number of entries and the number of live entries below it. A reader can skip a slot with no live edge without opening it.

**What a fold writes.** A patch rewrites a posting record only when it lists an edge for the first time or changes whether the edge is alive. A property write, an add of a live edge and a remove of a dead edge write no posting record. A change rewrites the route from the root of each of the four lists to the bucket of the edge: one record for a list of at most 32 edges.

**Write cost.** The selection-cost ledger measured the lists at `7a498b148` against `main` at `821199547` (`scripts/RunSelectionCostLedger.sh`, [ledger](https://github.com/git-stunts/git-warp/pull/1535#issuecomment-7940559183)). Table 9b gives the net bytes of the mean write.

| Workload | Role | `main` | Layout 9 | Net | Posting bytes per write |
| --- | --- | --- | --- | --- | --- |
| F1 | Representative | 6,772.3 | 7,243.5 | +6.96% | 471.2 |
| `history-8w` | Representative | 3,681.6 | 3,914.7 | +6.33% | 233.2 |
| `margins` | Representative | 5,365.4 | 5,872.3 | +9.45% | 506.9 |
| `edge-upsert` | Representative | 4,229.8 | 4,400.8 | +4.04% | 171.0 |
| `hub-newcomer-legal` | Diagnostic | 14,186.0 | 14,900.0 | +5.03% | 714.0 |
| `hub-first-writer` | Diagnostic | 14,735.0 | 15,449.0 | +4.85% | 714.0 |
| `hub-existing-writer` | Diagnostic | 4,896.9 | 4,900.3 | +0.07% | 3.4 |
| `hub-successive-newcomers` | Diagnostic | 10,955.4 | 12,366.3 | +12.88% | 1,410.9 |

_Table 9b. Write cost of the edge posting lists. The posting records are the whole difference: the directory bytes and the index block bytes do not change._

The four representative workloads pass the stop rule of +10% net bytes per write. Not every workload is within 10%: `hub-successive-newcomers` grows by 12.88%. It is a diagnostic workload, which does not stop a slice (Table 8). `margins` is deterministic and has 0.55 points of headroom. The later changes of [#1437](https://github.com/git-stunts/git-warp/issues/1437) are measured against the same baseline, `821199547`, and not against this layout, so the series cannot pass 10% in steps that each pass.

On real Git (`EdgePostingWriteCost.integration.test.ts`, a hub of 40 edges), a write that changes a list starts the same number of Git processes as a write that changes none: 193, on this layout and on `main`. The posting records use the record reads and the one record write of the fold. A first add reads 4 posting records and writes 8 where the new edge leaves the prefix of two forked lists; a liveness flip reads 6 and writes 6. A first add makes 9 record read calls where `main` makes 5, a remove 12 where `main` makes 6, and a re-add of a removed edge 10 where `main` makes 4. The fold checks each posting record against the decode bound before it stages it, so it encodes each record twice, as it does for a selection directory record.

**Refusals.** The fold refuses with `E_CONE_RECORD_CORRUPT` when a list disagrees with the edge record about a listed edge, when a fork names a child that is absent, or when a child holds other counts than its fork gives it. A posting record that the decode bound would refuse stops the fold with `E_CONE_DIRECTORY_CAPACITY`, as a selection-directory record does.

**Whole-basis witness.** The `witness` blob ([#1501](https://github.com/git-stunts/git-warp/issues/1501)) does not cover the posting family. The witness summarizes clocks, dot watermarks and unresolved claims. A posting record adds no dot and no claim: it is a function of the edge records, which the witness already covers.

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
| `E_CONE_RECORD_CORRUPT` (`ConeRecordError`) | The object that a basis ref names is not a tree, the basis tree's `records` entry is not a tree, its `frontier`, `owned-references`, or `witness` entry is not a blob, the records root or a trie directory below it is not a tree, or a stored record, page, or `witness` blob does not decode or does not match its trie path. Opening the manifest refuses basis-tree corruption; record corruption refuses at the first read. The `cone/retained` ring is read through the same check, so one such entry refuses `retained(lane)` as a whole |
| `E_CONE_RECORD_OVER_BOUND` (`ConeRecordError`) | A `witness` blob exceeds the shared CBOR byte or structure decode bound on encode or decode |
| `E_DERIVED_BASIS_REBUILD_REQUIRED` (`DerivedBasisRebuildRequiredError`) | A current-layout basis tree lacks the active admission epoch or lacks the required `witness` blob (`#1501`), so recovery must rebuild it from writer chains |
| `E_CONE_RECORD_INVALID` (`ConeRecordError`) | The identifier of an `edge` lookup is not an encoded edge key |
| `E_CONE_LAYOUT_UNSUPPORTED` (`ConeRecordError`) | Opening a basis refuses an unsupported record-trie layout. An unsupported live head refuses reads and writes that advance from that head. Such a write creates neither a writer-chain commit nor an attempt ref. A retained entry with an unsupported layout refuses `retained(lane)` when the enumeration opens it. Use [Upgrade and recovery](#upgrade-and-recovery) for the affected basis before retrying the operation |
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

- A **layout-11** cone head that has the admission epoch and a `witness` blob opens as a schema-1 manifest. Layout 11 ([#1678](https://github.com/git-stunts/git-warp/issues/1678)) guarantees the overruled clears of each register. Layout 10 added the [presence blocks](#presence-blocks) to the [edge posting lists](#edge-posting-lists) of layout 9 and the bounded radix-4 directories of layout 8.
- A layout-11 head or retained entry without the admission epoch, or without the `witness` blob ([#1501](https://github.com/git-stunts/git-warp/issues/1501)), refuses with `E_DERIVED_BASIS_REBUILD_REQUIRED`. No read or write rebuilds it by itself. The same [offline-copy procedure](../operations/README.md#a-cone-write-refuses-with-e_cone_layout_unsupported) archives such a lane head, and the next lane fold publishes a head with a `witness` blob. The layout marker and the frontier do not change, so the commitment does not change. Retained and strand bases of that kind are pinned, not rebuilt, and still refuse.
- A head or retained entry of an older layout refuses with `E_CONE_LAYOUT_UNSUPPORTED`. This includes a complete layout-10 head, which can lack overruled clears ([#1678](https://github.com/git-stunts/git-warp/issues/1678)), a complete layout-9 head, which also has no presence blocks ([#1293](https://github.com/git-stunts/git-warp/issues/1293)), and a complete layout-8 head, which also has no edge posting lists ([#1437](https://github.com/git-stunts/git-warp/issues/1437)). To rehearse recovery of such a lane head, follow the [offline-copy procedure](../operations/README.md#a-cone-write-refuses-with-e_cone_layout_unsupported). It archives the old head, pins copies of retained and strand refs, and uses a fresh lane fold over the writer chains. Old retained and strand bases still refuse in layout 11.
- The layout marker is part of the schema-1 commitment. A pin made under layout 7, layout 8, layout 9 or layout 10 refuses against the layout-11 manifest with `E_RETAINED_MANIFEST_MISMATCH`. Keep its evidence and make a new pin to the same ordinal after verifying the rebuild.
- Within the same layout, rebuilding the same frontier keeps the commitment, so existing supported pins still resolve.
- Schema 2 will add #1044 slice 1's canonical basis commitment to the preimage. Schema-1 pins then fail with `E_RETAINED_MANIFEST_MISMATCH`. Pin them again; ordinals do not change, so no data is lost.
- Schema 1 cannot detect a records root that is not the fold of its frontier, for example a stale graft or a store defect. A pin resolves under that root without refusal. Structural corruption still refuses (`E_CONE_RECORD_CORRUPT`, `E_MISSING_OBJECT`). Detection arrives with schema 2, which commits to #1044 slice 1's basis commitment over record digests.
- Retention of manifests through git-cas pages, bundles and `publications.commit` belongs to #1044 slice 2. Until then, the basis head and the `cone/retained` ref keep a manifest reachable. A retained checkpoint and the live head of one basis are the same manifest.

No upgrade or recovery changes a writer chain or an ordinal; at most a pin must be made again.
