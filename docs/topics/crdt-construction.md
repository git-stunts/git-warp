---
title: CRDT construction and checkpoint admission
summary: Explains the internal CRDT collection invariants, defensive copying rules, and checkpoint admission guarantees.
type: explanation
visibility: public
created: 2026-10-02T17:26:30-07:00
---

# CRDT construction and checkpoint admission

This page describes the current source's internal CRDT admission contract. It does not add constructors to the supported Runtime package surface. The change tracked by [#189](https://github.com/git-stunts/git-warp/issues/189) validates construction and persistence hydration; membership retirement and garbage collection remain separate operations.

## Membership collections

`ORSet` requires a `Map` from string elements to `Set` collections of canonical encoded dots, plus a `Set` of canonical tombstones. Every dot passes the existing `Dot` admission rules. Non-string elements, non-Set collections and malformed identity keys fail during construction.

Construction copies the outer map, every nested dot set and the tombstone set. Later mutation of caller-owned collections cannot change the constructed value. The admitted ORSet remains mutable during reduction; this contract does not freeze its working storage or change add, remove, join and compaction behavior.

Empty string elements and empty dot collections remain admissible. Floating tombstones remain valid even when their additions have not arrived, in the in-memory `ORSet` and on Git storage (see "Remove operations and empty observed dots"). A later matching add stays removed; constructor validation must not discard that causal evidence.

## Remove operations and empty observed dots

This law is the decision for [#193](https://github.com/git-stunts/git-warp/issues/193). A `NodeRemove` or `EdgeRemove` deletes only the add dots that it lists in `observedDots`. Its observed dots are expected to belong to its named owner. The reducers check this only inside one patch (see below); for a dot that another patch added to a different element, the in-memory and session reducers still differ ([#1120](https://github.com/git-stunts/git-warp/issues/1120)). The law has three rules:

1. A remove must name its owner. A `NodeRemove` without `node`, or an `EdgeRemove` without `from`, `to` and `label`, is malformed. Every reducer path refuses it with `PatchError` (`E_PATCH_MALFORMED`). The persisted-patch decode boundary already refused these shapes, and the patch builder cannot write them, so the rule does not make a readable history unreadable. Sync responses do not pass through that decode boundary. `applySyncResponse` refuses a whole response that contains an ownerless remove and leaves the caller's state unchanged. A conforming git-warp peer cannot send this shape, because it serves patches that it read through the decode boundary.
2. A remove that names its owner and lists no dots is a lawful explicit no-op. This is true when the owner is absent and when the owner is alive. The receipt reports `redundant` for the named owner. The remove does not advance the owner's lifecycle: node properties stay visible, and no edge-remove event is recorded.
3. A remove never deletes an add that it did not observe. A concurrent add stays present in every join order, whether the remove lists dots or not.

The rules hold on both reducers: the in-memory reducer (`reducePatches`, `applySyncResponse`, memory storage) and the session reducer that Git storage uses. A remove that a reducer applies before the add it observed still deletes that add, on both reducers ([#1119](https://github.com/git-stunts/git-warp/issues/1119)). On Git storage this holds for a full replay of the patch history, with or without receipts, and for a checkpoint that holds the remove without the add: the removed node's lifecycle record lists the tombstoned dots that its entry holds, the reserved dot among them, so a bounded checkpoint-tail node read gives the same answer as `materialize()` when the add arrives as tail. The checkpoint's lifecycle receipt, the one lifecycle member that is not sharded by node, lists only the tombstones that no entry holds, so it does not grow with the number of removed nodes in the graph (lifecycle schema 3; schema 2 roots, whose writers never reserved a dot, are still read). It also holds when a session starts from a full state that holds a tombstone that no entry holds ([#1153](https://github.com/git-stunts/git-warp/issues/1153)). Sync applies patches with the in-memory reducer, so a host that receives a remove through `syncWith` before the add it observed holds such a tombstone, and its checkpoint stores it. The session trie stores a tombstone only under an element, so it has no place for this one. A session seeded from the state (a checkpoint, a replay basis or a state-cache snapshot), or reopened on retained trie roots beside it, therefore gets the state's tombstones that no entry holds in its reducer frame (`FloatingTombstones`). An add of such a dot arrives tombstoned under the added element, as in the in-memory `ORSet`, so `materialize()` and the cached state agree with the plain reducer when the add arrives later, for example by a ref fetch, and so does `hasNode` once the host has materialized at that frontier. A host that has not materialized since the add arrived answers `hasNode` from a bounded replay of its writer refs. Sync writes no writer ref, so that replay does not hold a remove that arrived only through `syncWith` (a residue of [#1153](https://github.com/git-stunts/git-warp/issues/1153)). The state that the session projects lists these tombstones again in its flat tombstone set, which the `full-v7` state format already stores, so the next checkpoint, replay basis and state-cache snapshot keep them. No trie, state or index format changes. A full replay streams writer chains in writer-id order, so this case is ordinary with two or more writers. The session trie keeps the tombstone for such a dot under the named element's entry, in the existing per-element `tombstonedDots` field, so no trie leaf or root format changes. Receipts are still listed in writer order: an early remove reports `redundant`, because nothing live was removed at that point, and the later add reports `applied`. For this sequence, both reducers report these outcomes.

Inside one patch a remove can be checked against its owner, because the add that carries each dot is visible. A remove that lists an observed dot that the same patch adds to a different element is refused with `CrossOwnerRemoveError` (`E_PATCH_CROSS_OWNER_REMOVE`, a `PatchError`). The check runs when a `Patch` is built, so it covers the persisted-patch decode boundary and sync ingress. A dot carries no element (`writerId:counter`), so a dot that another patch added cannot be checked without state. For that malformed cross-patch shape the materialized state of both reducers deletes the element that holds the dot. Other reads on Git storage do not all agree with it. `hasNode` reads the retained session trie. It reports the element present when the add reaches a session that already holds the tombstone under the element that the remove named: a host whose session replayed the remove, or a host whose checkpoint holds the remove and whose add arrives as tail. It reports the element absent on a host whose session was seeded from a checkpoint state that holds both the add and the tombstone, because seeding applies that state's tombstones by dot. So two replicas can answer differently. A bounded checkpoint-tail read reports the element absent when the checkpoint holds its add, and present when the add arrives as tail, because the tombstone is listed with the element that the remove named. When the remove reached the checkpoint state through sync before its add, the state holds the tombstone with no element, so a seeded session and the bounded read report the element absent, and so does `hasNode` once the host has materialized at that frontier. [#1120](https://github.com/git-stunts/git-warp/issues/1120) tracks this case. No git-warp writer produces it.

Rejected alternatives:

- Refuse every remove that lists no dots. A writer can lawfully remove an element that it sees as absent, and its patch must stay replayable. History that is readable now would become unreadable, and an empty-dot remove can never change membership, so refusal gives no safety.
- Keep the earlier reducer behavior, which skipped ownerless removes without validation or a receipt entry. That hides malformed input, and it disagrees with the decode boundary. Before the April 2026 op-class refactor, the same shape with dots deleted membership; after it, the shape was dropped without a sign.
- Log a warning for empty removes. Core has no logger port on this path, and the receipt already reports the no-op honestly.

The witnesses are in `test/unit/domain/services/JoinReducer.emptyRemoveLaw.test.ts` and `JoinReducer.emptyRemoveLaw.session.test.ts` (both reducers), `test/unit/domain/properties/RemoveReplayOrder.property.test.ts` (replay order on every reducer path), `test/unit/application/MaterializeReceiptsAgreement.test.ts` (Git storage), `test/unit/application/SessionSeedTombstone.test.ts` and `test/unit/domain/services/controllers/MaterializeSessionBridge.floatingTombstones.test.ts` (a session that starts from a state with a tombstone that no entry holds), `test/unit/domain/types/SamePatchRemoveOwnership.test.ts` and `test/unit/domain/services/sync/SyncIngressRemoveLaw.test.ts`.

## Add-dot writer ownership and derived-basis admission epoch

Every `NodeAdd` and `EdgeAdd` dot must name the same writer as the patch that carries it ([#1132](https://github.com/git-stunts/git-warp/issues/1132), [#1478](https://github.com/git-stunts/git-warp/issues/1478)). This ownership check is stateless per patch and runs at persisted-patch decode (`CborPatchJournalAdapter` / `PatchHydrationAdapter`) and across both sync ingress modes (`applySyncResponse` and accept-only `syncWith` via `SyncIngressAdmission`).

| Violation or lawful shape | Enforcement result |
| --- | --- |
| Foreign `NodeAdd` or `EdgeAdd` dot (`op.dot.writerId !== patch.writer`) | Refused with `PatchError` (`E_PATCH_FOREIGN_ADD_DOT`); leaves caller state, `cone/head`, writer refs, and custody unchanged. |
| Sync envelope writer differs from payload `patch.writer` | Refused with `PatchError` (`E_PATCH_WRITER_MISMATCH`) across both sync ingress modes before any patch applies. |
| Writer-owned gapped counters (for example `alice:3`, `alice:19`) | Admitted without requiring contiguous counter sequences. |
| Cross-writer `NodeRemove` / `EdgeRemove` naming another writer's dots and `#1124` F1 floating tombstones | Admitted; removes observe other writers' dots, and floating tombstones retain causal deletion evidence when removes arrive before adds. |

_Table 1. Stateless add-dot ownership admission and preserved CRDT shapes._

Persisted derived bases carry the admission epoch `DERIVED_BASIS_ADMISSION_EPOCH = 'add-dot-ownership/1'`. Pre-epoch cone bases (`cone/head`, `cone/retained`, strand cone heads), checkpoints, materializations, and snapshot-cache records written without that epoch fail closed with `E_DERIVED_BASIS_REBUILD_REQUIRED` before reading protected derived records (unsupported older cone layouts such as Layout 7 and Layout 8 fail closed with `E_CONE_LAYOUT_UNSUPPORTED`). Independent genesis recovery witnesses (`CausalClosureWitness` and `ExactDotMembershipWitness`) verify `[0..H]` closure and exact per-OR-Set dot membership without adding cross-patch state to live reducer admission. Following Decision [#1499](https://github.com/git-stunts/git-warp/issues/1499) Option 1, stored cone bases also persist deterministic whole-basis exact-dot and causal-closure witness metadata (`ConeBasisWitness` under the `witness` tree blob, encoded and decoded under bounded CBOR limits with `E_CONE_RECORD_OVER_BOUND`, [#1501](https://github.com/git-stunts/git-warp/issues/1501)), certifying interior non-tip patches across cold-start and incremental delta reads in `O(1)` / `O(delta)` without `[0..H]` replay while preserving existing `#1120`/`#1124` F1 floating-tombstone admission semantics; pre-`#1501` Layout-8 basis trees lacking `witness` fail closed with `E_DERIVED_BASIS_REBUILD_REQUIRED`.

Historical evidence is permanent: migration may change derived or strand representation, but it must never fabricate causal history. Where historical v19 or v20 lane commits omit `observedFrontier`, migrated reads and cone plurality preserve `causality: 'underdetermined'` rather than synthesizing observed-frontier causality.

## Register identities

`LWWRegister` requires an actual validated `EventId` or the explicit historical checkpoint identity described below. A plain object with matching fields is not sufficient. The register is frozen and retains its admitted event and payload identity; payload deep freezing is not part of this constructor contract.

Modern `EventId` validation is unchanged: positive integer Lamport, non-empty writer identifier, lowercase hexadecimal patch identity of the admitted length, and non-negative integer operation index. Register join continues to compare Lamport, writer, patch identity and operation index in that order.

## Previous-version links on property sets

A property set can record the events of the versions that its captured basis held ([#1334](https://github.com/git-stunts/git-warp/issues/1334)). The link is the optional field `previous` on `PropSet`, `NodePropSet` and `EdgePropSet`. Its value is always an array of `EventId`s in event order, with each event once.

| `previous` | Meaning |
| --- | --- |
| Absent | The write recorded no link. An old patch has no field. Find the earlier versions by replay. |
| `[]` | A first write: the writer's basis held no version of the register. |
| One event | The writer's basis held that version. |
| Two or more events | The writer's basis held concurrent versions. |

An absent link is never a first write, and it is never proof that two writes are concurrent. A reader that needs the earlier versions of a write without a link must replay the patches.

A link is not proof that the write superseded a version that it names. The observed frontier of the patch decides that. A property set that reads nothing first records the frontier that its Warp saw when it began to write, and its captured basis can be newer. The write then names a version that it also races, and both values stay visible.

A Warp write records the link when it lowers a property set. The link names the versions that the captured cone basis holds for the register: the register of the record (also when it is a clear, or when its node was removed) and each concurrent version whose event the record keeps, also when the record evicted its value. The link does not name an earlier set of the same key in the same patch, because that event has no patch identity until the patch is committed. Two sets of one key in one patch therefore both name the versions of the basis, and no link leads to the first of the two. A write that captures no cone basis for the register records no link. The payload of an entity with an allocated subject is such a write: an allocated subject is a string that an earlier import can already have used, and the write does not read it. A property clear has no link, so a reader that reaches a clear must replay.

On the patch wire, an operation without a link has no `previous` field and its bytes do not change. Each event of a link is a record of `lamport`, `writerId`, `patchSha` and `opIndex`. The patch reader refuses a `previous` value that is not an array of such records. A reader from before this change ignores the field. A peer from before this change also drops the field when it serves the patch over HTTP sync, so the receiver sees a missing link and not a wrong one. Git transport keeps the patch bytes.

`LWWRegister.previous` keeps the link of the write that the register holds, and the cone fold keeps it in the cone record. A stored register is `[key, event]` when it is a clear and `[key, event, value]` when it is a set without a link. A set with a link adds the link as a fourth entry: an array of `[lamport, writerId, patchSha, opIndex]` tuples. A checkpoint does not store the link, so a register that a checkpoint restores has none. A join can then meet two forms of one event. The form with the link wins. If two different links meet for one event, the join compares them event by event in event order and keeps the greater one; a longer link wins over a shorter one that it starts with. This order has no causal meaning. It makes the join independent of argument order.

A link names at most 4,096 events, the limit of writer chains in a graph. Concurrent versions of one register come from different chains. The patch reader and the sync ingress refuse a longer link with `E_PATCH_MALFORMED`. A graph that synced past its writer limit can hold more versions; a write there records no link.

A boundary transition record holds the link of each property set and signs it. An operation without a link has the same signed bytes as before.

`TickReceipt` reports the link in the optional field `previous` of the entry of each applied property set, with the same absent-or-empty distinction. An entry of an operation that was not applied has no link, because the register keeps another write. The operations digest of an audit receipt covers the receipt entries, so it also covers a reported link.

## Historical checkpoint compatibility

Supported unversioned and `full-v5` checkpoints may omit property event metadata, carry null metadata, or retain only an edge's numeric Lamport. The named checkpoint reader constructs a frozen `LegacyEventId` with the recorded non-negative integer Lamport, or zero when historical metadata is absent. Its writer remains empty, patch identity remains `0000`, and operation index remains zero, preserving the existing historical ordering without inventing a writer or timestamp.

Malformed explicit metadata is refused instead of being coerced into that legacy identity. Only plain or null-prototype transport records qualify; native CBOR dates, regular expressions, bytes and sets cannot turn into missing metadata when fields are parsed. Incorrect field types, invalid numeric values and incomplete modern identity fields do not acquire the missing-metadata compatibility allowance.

Current `full-v7` property and edge-birth identities cannot omit metadata or use a bare numeric edge birth. A checkpoint upgraded from a supported historical state may retain the complete explicit legacy tuple; the reader admits exactly that existing representation. Modern node lifecycle and edge removal records retain their separate strict decoder contract.

Both the CBOR full-state adapter and the legacy full-state boundary construct real `LWWRegister` and admitted event values. The checkpoint envelope reader applies the same identity rules. Supported checkpoint version names and serialized field representations remain unchanged.

Null or absent property registers retain their existing omission behavior. Other malformed register payloads, including primitives, are refused by both full-state readers rather than silently dropping stored properties.

Historical edge-birth and property identities remain explicit in state copies, joins, snapshots, scoped projections, session frames, comparisons, superseded outcomes and attachment lineage checks. Modern operation inputs retain strict `EventId` admission.

Historical property identities also survive checkpoint index capture, lifecycle shard encoding and bounded property reads. Only property register slots admit the complete legacy tuple; node births, clears, removals and patch-tail identities remain modern. Admitting them changed neither the lifecycle shard schema nor the bytes of existing modern shards.

## Encoding and witnesses

Encoding remains on `CodecPort` implementations and named wire boundaries; `ORSet` and `LWWRegister` have no serialization methods. `ORSetWireBoundary` turns transport collections into constructor-admitted membership state. The checkpoint readers validate transport metadata before core register behavior receives it, as required by the [Anti-Sludge decisions](../ANTI_SLUDGE_DECISIONS.md) and [Systems Style TypeScript](../SYSTEMS_STYLE_TYPESCRIPT.md).

Executable witnesses cover invalid constructor containers and identities, caller collection isolation, floating removals, real checkpoint hydration, malformed current and historical metadata, legacy upgrade and replay ordering, checkpoint envelope round trips, and historical register index capture through bounded tail reads. Existing deterministic join and replay suites continue to exercise valid multi-writer behavior. All executable validation runs in COPY-based Docker containers.
