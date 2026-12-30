---
title: Structural attachment ownership
summary: Explains the normative ownership and mutation invariants for inductively nested WARP graph structural attachments.
type: explanation
visibility: public
created: 2026-10-02T14:32:52-07:00
---

# Structural attachment ownership

This is the normative ownership and mutation contract for [#903](https://github.com/git-stunts/git-warp/issues/903). Its executable reference model specifies finite ownership admission, preservation, transport, conflicts and atomic failure. It is not a recursive Runtime API or a proof that the shipped engine implements Paper II ticks. [#819](https://github.com/git-stunts/git-warp/issues/819) built the typed graph-reference values and the `ReferenceAttach` ownership facts that [Graph references and ownership facts](#graph-references-and-ownership-facts-819) describes. Bounded traversal belongs to [#820](https://github.com/git-stunts/git-warp/issues/820), and retention/doctor enforcement to [#821](https://github.com/git-stunts/git-warp/issues/821).

## Author requirements and implementation status

The sources are James Ross's [Paper I, pinned at `977efe6a`](https://github.com/flyingrobots/aion-paper-01-warp/blob/977efe6a61b13df3e3c1ef84cf8e78a4e469ca09/paper/main.tex) and [Paper II, pinned at `aced1597`](https://github.com/flyingrobots/aion-paper-02-worldlines/blob/aced1597b28cee137fe7a898870cf5b694534eaf/paper/main.tex), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The operational choices below adapt those requirements for git-warp; they do not imply author endorsement or reproduce a categorical proof.

| Source requirement | Contract consequence | Evidence boundary |
| --- | --- | --- |
| Paper I `def:warp-graph`: atoms or finite skeletons with vertex and edge attachments, constructed inductively | Structural ownership must have finite, closed, acyclic containment; node and edge positions have the same laws | Finite ownership projection in the reference model; graph-reference decoding is #819 |
| Paper I `def:depth`: atoms have depth zero; an empty skeleton has depth one | An empty owned graph still counts as descended structure | Empty-child node and edge refusal witnesses |
| Paper II `def:attachment-step`: local attachment changes keep the enclosing skeleton | Updates identify a complete occurrence path and preserve the enclosing positions | Update/transport commutation witnesses |
| Paper II `def:ndnc`: a position whose attached WARP has nonzero depth is neither deleted nor given multiple preserved images | Descent depends on the attachment at the position, not the position's absolute nesting level | Node/edge deletion and cloning refusals |
| Paper II `def:independence`, `def:leftmost`, `rem:atomicity`: delete/use independence, deterministic selection, atomic abort | Conflicting candidates have stable rejection reasons; a failed selected batch publishes no state changes | Reference scheduler and rollback receipts |

The current package stages, attaches, replaces, clears and streams opaque bytes through Runtime/Lane. An asset identifier, MIME label, property containing an identifier, or a convergent CRDT patch is not evidence of structural ownership. Existing packed consumers prove byte lifecycle and publication behavior. They do not prove DPOI matches, gluing conditions, a deterministic tick scheduler, or recursive lineage transport. The reference witnesses below likewise establish only the specified ownership projection, not those production capabilities.

## Values, occurrences and admission

An atom is opaque: scalar data, bytes, or an external identifier can be an atomic payload. A pinned external reference names immutable external state; a live reference is resolved against a separately captured coordinate. Neither owns the referenced graph, grants mutation authority, or promises recursive retention. Their reference network may contain cycles; following it is a traversal operation governed by #820.

A structural attachment is an owned graph occurrence beneath exactly one node or edge position. Occurrence identity and lineage are distinct from immutable storage identity. Two independently admitted occurrences may share the same immutable stored value, but they have different occurrence identities and paths. Copying an identifier must not create a second owner of the same occurrence. Replacing a value must not silently reuse or duplicate its lineage. This single-parent occurrence discipline is a git-warp operational choice; Paper I's value algebra itself does not specify storage identities.

Admission requires a finite set of occurrence identities, valid owner positions, and complete containment links. Every link must name an occurrence in that set; each child has at most one incoming ownership link; no occurrence contains itself directly or indirectly. Every component has an explicit root, including detached roots. A complete finite closure with these checks supplies a well-foundedness witness. An unresolved locator, caller-supplied depth, truncated scan, or absence of a discovered cycle is insufficient. Skeleton wiring may itself be cyclic; only structural containment is required to be acyclic. Encoding or resolving this proof without unbounded traversal is an implementation obligation for #819/#820, not supplied here.

An attachment path is the sequence of owner positions from its root occurrence to the changed slot. Each position carries its occurrence identity, owner kind and owner identity; node and edge namespaces are distinct. These are semantic fields, not a prescribed wire encoding. Admission and receipts must identify the path and captured basis. Display names and content-address sharing cannot substitute for this identity.

## Preservation and mutation

An attachment-only mutation changes a payload inside the selected occurrence while preserving every enclosing skeleton position and owned occurrence identity. A skeleton mutation supplies a tracking map from old positions to successor positions. Each position carrying structural descent must have exactly one preserved image of the same owner kind. Transport moves its attachment assignment to that image without allocating another occurrence or changing the descendant's identity. Transport must also be injective: merging two ownership positions must not discard either lineage.

Apply protection at each affected local skeleton, including inside descendants. A nested position holding an atom is not protected merely because its path is long; a root-level position holding an owned graph is protected. The publication candidate must satisfy the rule against the captured basis and its proposed successor, so attaching a child and deleting its owner cannot hide descent through ordering.

| Operation | Atom, byte asset, or external reference | Structural descent | Retention consequence |
| --- | --- | --- | --- |
| Delete owner | May remove the association under the owner's normal lifecycle law | Refuse deletion of any protected position, including an empty graph attachment | Historical facts remain; physical collection requires the appropriate retention policy |
| Detach / clear attachment | May clear the current association | Refuse implicit detachment of owned descendants | No automatic recursive release; #821 must retain still-owned occurrences |
| Replace attachment | May replace the value with explicit owner/path and provenance | Refuse whole-subtree replacement that loses lineage; use an admitted internal attachment update or single-image transport | Replacement of bytes is not a release of structural lineage |
| Preserve / transport | Preserve the association along the tracking map | Require one injective, same-kind image; preserve descendant identities and paths under reindexing | Retention follows the preserved ownership path |
| Copy owner/value | A fresh owner may share an immutable opaque value | Refuse multiple images or multiple owners of one occurrence | Shared storage does not become a new retention/lineage promise |
| External / live reference update | Replace the reference value under its own authority and captured-coordinate rules | Cannot silently upgrade a reference into ownership | External reachability is not an owned retention root |

These are conservative admission rules, not an invented garbage collector or transfer API. A future operation that intentionally releases or copies a structural lineage needs an explicit governed transition and evidence preserving this contract; it is not admitted by an ordinary clear/copy today. The paper's no-delete/no-clone condition constrains skeleton transport. The additional refusal of implicit structural detach/replace is this contract's operational rule against hiding destructive ownership changes in the attachment plane.

## Conflicts, atomicity and receipts

Every candidate declares the positions it uses, deletes and writes, including the enclosing path needed by an attachment update. Shared use of preserved structure is allowed. Delete/use interference in either direction conflicts; two writes to the same attachment slot also conflict. Overlapping attachment updates are serialized by a deterministic policy, not justified by skeleton independence alone. Unrelated attachment positions may update independently, including a node and edge sharing an enclosing graph.

The reference policy sorts unique candidate identifiers by JavaScript's UTF-16 code-unit lexical order and greedily accepts independent candidates. A rejected candidate records its identifier, stable reason and accepted blocker. This makes the witness reproducible; it is a chosen contract policy, not a claim that git-warp's multi-writer CRDT materializer runs the Paper II scheduler. Alternative production policies require an equally deterministic admitted result and truthful receipt.

A batch is validated against one captured immutable basis. Publication against a changed basis refuses with a stale-basis outcome. Applying the selected candidates occurs privately; if any fails, the observable successor is the original state and the receipt records the abort. Selection and publication are separate facts: selected identifiers may be present in an aborted receipt, but its published set is empty. Successful publication records all selected candidates, their affected paths, and conflict rejections. Reference receipts retain the captured immutable state by identity; a stale-basis receipt identifies that original basis, not the newer state that refused publication. Storage objects staged during failure are not graph publication; retention and cleanup belong to #821.

Canonical transport of a preserved attachment commutes with its independent local update in the reference projection. This does not establish the full Paper II theorem: production DPOI rule/match validation, typed graph isomorphism, interface/gluing conditions, scheduler completeness, tick-event posets, persistence and failure recovery remain outside this proof. No claim of Paper II compliance follows from these witnesses or ordinary CRDT convergence.

## Graph references and ownership facts (#819)

The [#1200 ruling](https://github.com/git-stunts/git-warp/issues/1200#issuecomment-7370863471) amends this contract for graph references. Where this page and the ruling differ, the ruling wins.

### Owner reassertion (amendment 2)

An owned attach (`ReferenceAttach`) asserts an ownership fact and fresh membership dots for the owner's minimum structural closure:

- a node owner: one dot for the node;
- an edge owner: one dot for each endpoint, then one for the edge.

The writer mints these dots in the patch builder. The reducer adds them and records no birth event, so:

- a property that a concurrent removal reclaimed stays reclaimed;
- an incident edge that the attach did not name is not restored;
- replay of the same patch adds the same dots, so it changes nothing;
- materialization never mints a dot.

Each fact keeps the owner dots that the attach observed and asserted. A node or edge identifier that is used again later does not take over a fact.

Ownership facts are a grow-only relation beside membership, keyed by attachment identity. They are not a property register. Removal, clear, replacement, property reclamation and compaction never remove a fact (amendment 4). The relation goes into the `full-v8` checkpoint, which stores each reference as canonical `git-warp/graph-reference` v1 bytes through the injected `GraphReferenceCodecPort`. A state with no reference keeps its `full-v7` bytes.

Live references stay last-writer-wins registers per slot, ordered by event id.

### Slot reads (amendment 3)

A singular slot read never selects a winner among different owned targets:

- different owned targets give a `ReferenceSlotPlurality` obstruction;
- identical owned targets are deduplicated in the read, and every fact stays in the history;
- an owned fact takes precedence over a live value in the same slot, and the read discloses the live value.

### Local admission (amendment 5)

The patch builder refuses, with code `E_REFERENCE_OWNERSHIP_REFUSED`, a write that would invalidate a position that bears an observed ownership fact. This includes facts attached earlier in the same write. The refused writes are:

- removal of an owner node or owner edge;
- removal of an endpoint of an owner edge, including the cascade of a node removal;
- every removal call of a bulk or cascading operation.

The refusal happens before the write records the operation, so a refused transaction publishes nothing. The order inside one write matters in both directions. An attach followed by a removal of its owner is refused by the in-write fact. A removal followed by an attach is refused with `E_GRAPH_REFERENCE_OWNER_UNOBSERVED`, because the write no longer observes an owner, an owner edge or an endpoint that it removed. This applies to owned and live attaches, and a later re-add in the same write does not lift it. Admission checks only what the writer observed: the materialized snapshot, or else the write basis. A bounded removal basis loads every fact of the history it replays. A cone write basis loads the graph-reference records of its target nodes and edges, so it holds every fact whose owner closure contains a target. The same basis also supplies owner visibility and closure dots to an attach when no materialized snapshot exists. A concurrent removal that did not observe the fact is admitted, and the join keeps the owner alive through the reassertion dots (S4).

### Validity layers (M5)

This page does not promise global stale-basis refusal. The ruling separates four layers:

| Validity | Enforcement |
| --- | --- |
| Writer-tip validity | Ref compare-and-swap on the writer's own ref. It is not global stale-basis protection. |
| Observed structural validity | Local admission in the patch builder |
| Concurrent-history reconciliation | CRDT join |
| Deterministic materialization | Canonical state interpretation |

The stale-basis outcome in "Conflicts, atomicity and receipts" applies to the reference model's captured basis. For graph references, a writer refuses only what it observed. A concurrent write is reconciled by the join, not refused.

### Error codes and kinds

The package root does not export the graph-reference error classes ([#1285 ruling](https://github.com/git-stunts/git-warp/issues/1285#issuecomment-7390007454)). Every graph-reference error carries a stable `code` and `kind`. Dispatch on these two fields, not on the message or the class. The pair names exactly one refusal.

| `code` | `kind` | Meaning |
| --- | --- | --- |
| `E_GRAPH_REFERENCE_INVALID` | `invalid` | A reference part violates its invariants, for example an empty graph name. |
| `E_GRAPH_REFERENCE_UNDECODABLE` | `undecodable` | The bytes are not a version 1 graph-reference record. |
| `E_GRAPH_REFERENCE_NON_CANONICAL` | `non-canonical` | The bytes decode, but re-encoding the reference gives other bytes. |
| `E_GRAPH_REFERENCE_RESOLUTION_MISMATCH` | `resolution-mismatch` | A resolver answered for a reference that it was not asked about (#820). |
| `E_GRAPH_REFERENCE_SELF_OWNED` | `self-owned` | An owned reference would make a graph own itself. |
| `E_GRAPH_REFERENCE_ADMISSION_CLOSED` | `admission-closed` | Owned admission is closed until #821 retains the referenced manifests. |
| `E_GRAPH_REFERENCE_OWNER_UNOBSERVED` | `owner-unobserved` | An attach names an owner that the write does not observe, or an owner whose node, edge or endpoint the same write removed earlier. The public write surface reports it as an unpublished receipt. |
| `E_REFERENCE_OWNERSHIP_REFUSED` | `owner-removal` | The change removes a node or edge that bears an observed ownership fact. |
| `E_REFERENCE_OWNERSHIP_REFUSED` | `endpoint-removal` | The change removes an endpoint node of an edge that bears an observed ownership fact. |
| `E_REFERENCE_OWNERSHIP_REFUSED` | `owned-slot-change` | The change clears or replaces a slot that holds an observed ownership fact. |

The public `reference.attach` intent has one more refusal, outside this table. An intent whose reference description the reference constructors refuse is rejected with code `E_INTENT_REFERENCE`, a plain `WarpError` with no `kind`, like the other `E_INTENT_*` intent-validation codes. Dispatch on its `code`.

While owned admission is closed, the public package cannot create an ownership fact, so it cannot see the three `E_REFERENCE_OWNERSHIP_REFUSED` kinds. The packed-consumer smoke (`test/fixtures/packed-graph-reference-errors.mjs`) shows that an installed caller tells `invalid` and `admission-closed` apart by `code` and `kind`, with no error class imported.

### Receipts (M4)

A `ReferenceAttach` tick receipt is a final historical fact. An owned attach reports applied, or redundant when its fact is already present. A live attach reports applied, or superseded by the winning event. A removal receipt names only the membership dots that its writer observed. It does not promise that the owner is globally absent. A later read at a new causal cut discloses plurality that was found after the write. It does not change the historical receipt.

### Enforcement status

| Behavior | Status |
| --- | --- |
| Ownership facts, owner reassertion, slot projection, local admission | Enforced in the patch builder and the reducer |
| Older readers | Refuse the operation explicitly. The v20 reducer refuses it with `E_PATCH_UNKNOWN_OP`, and the v20 patch decoder refuses it as malformed. |
| Owned admission | Closed. `OWNED_REFERENCE_ADMISSION_OPEN` is `false` until #821 retains the referenced manifests (amendment 9). Live admission works. The gate holds on these paths (ruling M6 of #1200): the patch builder, local execution, sync ingress with or without cached state, imported history, session replay, the bounded liveness read, checkpoint and boundary-record reconstruction, the cone fold, the content read projection, the checkpoint-tail patches of the public Observer read (`Runtime.open` then `lane.observe`), and the entity admission inventory. `ReferenceAdmissionPolicy` checks each whole patch before any of its ops is applied, so a patch that holds a live and an owned attach admits neither. Each path runs under the policy of its runtime host; a detached clone, a fork, a strand replay, a provenance slice, a temporal query and the conflict analysis use the policy of the host that starts them ([#1643](https://github.com/git-stunts/git-warp/issues/1643)). A patch builder, a writer and a strand write use it too, so a refused write publishes nothing, and a strand tick publishes no queued intent when it refuses one of them. A reduction that gets no policy refuses owned attaches, whatever the production gate says ([#1313](https://github.com/git-stunts/git-warp/issues/1313)); its error says that the caller gave no admission policy. A saved state that holds an owned fact is refused where it becomes a starting state: a checkpoint, a checkpoint head in the state cache, a retained replay basis, a state-cache exact hit or predecessor, the base of a reducer session or an in-memory fold, a boundary record's initial state, a temporal query's checkpoint start, and the cone records that a fold reads. A live read of a retained liveness root, such as `hasNode` or `getNodeProps`, is refused when the descriptor of the root says that its history holds an owned fact; an open host on the same repository can have retained that root. A root without the mark is not found, and the history is replayed ([#1657](https://github.com/git-stunts/git-warp/issues/1657)). The join of an outside state into the cached state of a host is refused too, before the merge ([#1651](https://github.com/git-stunts/git-warp/issues/1651)). Each refusal carries code `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, and each call reports it its own way. Materialization and sync throw the error (kind `admission-closed`). `lane.observe` with a property or neighbourhood Observer (after `Runtime.open`) throws the error. `lane.observe` with a content Observer resolves with no readings and an `obstructed` receipt whose reason is the code. The entity admission inventory resolves `obstructed` with the same reason: it can first list entities of newer admissible patches, but it never lists an entity of the refused patch and never reports `completed`. The Observer-bound Optic read (`Optic(warp.forObserver(observer))` and then `read()`) returns a `failed` receipt with cause `E_GRAPH_REFERENCE_ADMISSION_CLOSED`, the repair hint code `await_owned_reference_admission` and no records. For `warp.as(writer).execute()`, an intent that adds an owned attach rejects with the error (see the Public writes row); a write on a lane whose history already holds an owned patch returns an `UnpublishedWriteReceipt` with that cause and hint. On this version, history that holds an owned patch cannot be materialized, synced or written over through these calls, and no call returns a value of the refused patch. A retry gives the same result, and so does a rebuild of the clone-local cone basis; no supported repair exists before #821. Sync refuses the whole response, even when only one of its patches is owned, so one owned patch from a peer blocks that peer's other patches in the same response on every retry. A refused sync throws the error, its status events end in `failed` (never `applied` or `complete`), and the state and frontier do not change, so the refused history stays eligible for a later sync. Refused patches are not persisted locally: a later sync can admit them only while the peer still has them. A refused checkpoint or replay basis stays where it was found. Cone reads do not hydrate reference records. The two clone-local saved bases of the bounded reads are refused too ([#1310](https://github.com/git-stunts/git-warp/issues/1310)). For the checkpoint that is the basis of the Observer read, checkpoint creation writes an `eg-owned-references: held` trailer in the checkpoint commit itself when the state holds an ownership fact. The mark follows the state's grow-only ownership facts, not its visible property values. Both legacy checkpoint-tail basis readers take the mark from the bounded checkpoint basis (the commit message) and throw the error for a marked checkpoint before they admit it: the basis loader of the Observer read, and the basis verifier that prepares the optic basis of a coordinate capture, a tick or a fork. They never load or decode the checkpoint state for this check. The verifier passes the refusal through unchanged, so a fork does not materialize or write a checkpoint over a refused basis. An unmarked checkpoint was written before owned references existed or under the mark: a runtime with admission closed cannot materialize owned history, so it cannot write a checkpoint over it. One exception: a development build between [#1272](https://github.com/git-stunts/git-warp/pull/1272) and this change could write an unmarked checkpoint that holds owned facts, but only when a caller deep-imported `RuntimeHost` and injected an open admission policy; no public call can. A marked checkpoint is refused only by builds that contain this change; no released build reads graph-reference values, and running a development build from between #1272 and this change over a newer repository is not supported. Only the legacy checkpoint-tail path reads the mark; no cone read reaches it, and [#814](https://github.com/git-stunts/git-warp/issues/814) removes the mark with that path. A cone basis that an earlier fold published records whether it holds an owned fact (an `owned-references` entry in its tree, which only a fold with admission open writes). A cone advance refuses a marked basis before it reads any record, also when no writer is behind, so the Observer-bound Optic read returns the `failed` receipt above, and no write or new fold goes on over it. Cone bases are clone-local, and no release wrote one. A development build from the same window could write an unmarked cone basis over owned records only with the same internal injection; a rebuild of the basis folds the history again under the closed gate, which refuses the owned patch. Pre-mark builds that support layout 7 ignore the optional `owned-references` entry. This downgrade is unsupported. The reducer's op semantics do not read the gate. |
| Checkpoints and the replay basis | `full-v8` holds the relation as canonical reference bytes. The checkpoint serializer and the CBOR full-state codec both write it, and both refuse a `full-v8` envelope without its references field. |
| Cone records | The cone fold keeps each node's and each edge's references in a graph-reference record (family directory `g`). A node's record holds its own facts and the facts of each incident edge. The family joined the cone layout at layout 6 without a layout bump of its own, for two reasons. No release wrote a cone trie. Also, a layout-6 basis without a `g` directory needed no rebuild: no fold wrote a `ReferenceAttach` before the family existed, so that basis holds no reference, and the store reads an absent `g` directory as no reference. The current layout (layout 11, [#1678](https://github.com/git-stunts/git-warp/issues/1678)) reads an absent `g` directory the same way. |
| Public writes | The `./advanced` intent builders add `reference.attach` (`intent.node.attachReference`, `intent.edge.attachReference`). A live attach publishes through `warp.as(writer).execute()`. An owned attach rejects with code `E_GRAPH_REFERENCE_ADMISSION_CLOSED` (kind `admission-closed`) while owned admission is closed. An attach on an owner that the write does not observe is an unpublished receipt (`write-target-does-not-exist`). |
| Session replay | Applies the operation ([#1283](https://github.com/git-stunts/git-warp/issues/1283)). The default Git runtime materializes, checkpoints, reopens and repairs a graph that holds references, with the same ownership facts, live values, receipts and diff as the in-memory reducer. A session that starts from a checkpoint or a retained replay basis keeps that state's references. |
| Checkpoint patch fact stream | Refuses the operation with `E_CHECKPOINT_PATCH_FACT_STREAM` (reason `unsupported-operation`), as it refuses every operation it does not model. No production path calls it. |
| Retention and doctor | Owned by #821 |

## Executable contract witnesses

`test/unit/specs/StructuralAttachments.test.ts` runs through the existing stable unit shard and normal unit CI. Its model under `test/helpers/structuralAttachments/` is test-only, immutable, and finite; it projects ownership positions and containment links rather than implementing graph-reference storage or a full typed open graph rewriting engine. The mutation candidates do not create new containment links; admission of a supplied complete ownership forest is checked separately.

The witness compares results with independently stated occurrence/position/payload expectations. It covers direct and indirect cycle rejection, multiple-owner rejection, shared immutable values with distinct lineage, node/edge symmetry, empty-child protection, destructive detach/replace/copy refusal, preservation and transport, attachment path disclosure, independent update permutations, deterministic conflicts, stale-basis refusal and rollback after a later selected operation fails. Mutation controls must demonstrate that removing cycle/descendant/atomicity checks breaks those expectations. Tests, controls and probes execute only in COPY-based Docker images without host repository or Git-directory mounts.

Acceptance of this contract does not complete #819, #820 or #821. Those implementations must consume the laws directly and provide their own encoding, bounded execution, authority, retention and production integration evidence. Byte examples and migration guidance remain owned by #904.
