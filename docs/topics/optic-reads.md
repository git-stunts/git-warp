---
title: Optic reads
summary: Documents how to construct and execute bounded Optic reads over causal coordinates without materializing the full graph.
type: reference
visibility: public
created: 2026-06-24T12:41:25-07:00
---

# Optic reads

Use optic reads when you want to ask a bounded question of causal history without treating the graph as one large in-memory object.

Build a question with `Optic(view)`. Its `read()` method starts an observation. The observation yields answers and settles to a terminal receipt.

## Read a property through Warp

With an open `warp`, bind the read to an observer and a purpose. Iterate the observation before awaiting its receipt. Awaiting the receipt first consumes the observation.

```typescript
import { ObserverIdentity, Optic, OpticReading, Purpose } from '@git-stunts/git-warp';

const reader = ObserverIdentity.of('person', 'reader');
const display = Purpose.of('users', 'display', 1);
const observation = await Optic(warp.forObserver(reader))
  .forPurpose(display)
  .node('user:alice')
  .prop('role')
  .read();

for await (const answer of observation) {
  if (answer instanceof OpticReading && answer.present) console.log(answer.value);
}
const receipt = await observation.receipt;
console.log(receipt.status);
```

For a read that needs a durable coordinate, add `withCoordinate()` to the query before calling `read()`. Check the final receipt for successful completion before using its coordinate.

## Read an issued strand

When your application receives a `Strand` handle, call `strand.forObserver(observer)` to bind the read to that strand and observer. Pass the resulting view to `Optic`. The runtime checks the read grant for the strand when the question runs.

```typescript
import { Optic } from '@git-stunts/git-warp';

const view = strand.forObserver(observer);
const page = await Optic(view).forPurpose(purpose).entities().read();
for await (const admission of page) {
  console.log(admission);
}
const receipt = await page.receipt;
```

The strand inventory combines the pinned parent history with the strand overlay. Later parent writes leave that frontier unchanged. A continuation belongs to the strand and observer that issued the read.

Check the terminal receipt if the read ends early. A missing strand descriptor fails an inventory read with `E_STRAND_NOT_FOUND`. A read that opens a descriptor of another graph fails with `E_STRAND_GRAPH_MISMATCH`, and a read that opens a malformed one fails with `E_STRAND_CORRUPT`. A traversal of depth 0 does not open the descriptor, so it reports neither code. A clipped parent frontier fails with `E_STRAND_CONE_CEILING`. Positive-depth traversal runs when the grant covers the request.

## Cost posture

These labels describe current provider cost, not aspirational architecture.

| Surface | Current posture | What to rely on |
| --- | --- | --- |
| Exact id-only query reads | Bounded | Checkpoint-tail exact reads can answer without graph-wide materialization. |
| Coordinate optic reads | Transitional | They verify checkpoint-tail evidence and fail closed when the basis is absent. |
| Broad wildcard and traversal queries | Transitional | They may fall back to observer/delegate read models. |
| Whole-state materialization | Diagnostic | Use for inspection, repair, migration, or evidence collection. |
| Legacy query arrays | Legacy | Compatibility only. Do not make this the first-use model. |

Do not write docs or product code that implies every query is bounded today. Exact id-only reads have the strongest shipped bounded evidence. Broader query shapes must carry their caveat until their provider proves stronger behavior.

## Observer-relative noninterference

Hold the observer, question, grant and budget fixed. If two states have the same authorized view, the observer must receive the same trace. The trace includes the readings, receipt counts, page boundaries, whether a continuation is available, and how the read ends. This rule also applies after resuming a read.

Positive-depth traversal is open ([#1437](https://github.com/git-stunts/git-warp/issues/1437)). The request can filter by label, direction and depth, and the grant can be restricted in the same ways. A read is evaluated only when the grant covers the whole request; otherwise it is refused before cone access. A traversal page has two meters:

- The logical meter is the grant's budget, and the receipt reports it. The first positive-depth page charges 1 record to keep the origin. Each edge reading charges 1 record, 1 more record if its other node is kept for expansion, and the canonical bytes of `{ from, to, label, depth, present }`. A reading's records and bytes are charged together before it is emitted, or not at all. Nothing else is charged: not a storage record, not a removed edge, not an edge outside the request. So each charge is a function of the readings the observer receives.
- The physical guard is internal. It counts every cone record that the page opens, with no discount, and fails the page with the cause `traversal-physical-guard-exceeded` at a fixed internal ceiling of 100,000 records for each page. No option sets the ceiling and no receipt reports the count.

A page that reaches its size reads on to the next edge it would emit, at no logical charge. It gives a continuation only if that edge exists, so no later page is empty. The continuation position is the place of the expanded node in the session's order, the direction, and the key of the last emitted edge. It names no storage position.

The pager reads only the [edge posting lists](retained-manifests.md#edge-posting-lists) of the directions and labels in the request. So edges with other labels, edges in other directions and edges past the depth add no record read and change no charge. A paired-graph suite checks this on first and resumed pages, at record, byte and guard limits around completion.

The physical work of a page can still exceed its logical charge. On a Git-backed graph, one page that reads 100 outgoing edges of one node charges 101 records and 7,100 bytes, and opens 209 cone records in 109 reads: the origin, 8 posting records, and an edge record and a node record for each reading (`Warp.reads.traversal.integration.test.ts`, `TRAVERSAL_GIT_READS`). A removed edge stays in its posting list with a clear mark, and the pager skips it without opening its record. An edge to a removed node costs one edge record and one node record to refuse. A request with `k` labels opens `k` lists for each direction of each expanded node. These reads count toward the guard only.

A grant that is restricted by edge label gives the same trace as a grant of every label for covered requests on a current basis, because the pager opens only the lists of the requested labels and the request cannot name a label outside the grant (stale cone basis acquisition shares the graph-wide recovery budget). A depth-zero read has no edge readings, uses zero records, and completes without a continuation. [Traversal decision](https://github.com/git-stunts/git-warp/issues/1052#issuecomment-7423771833)

The same rule governs structural witnesses ([PR #1442](https://github.com/git-stunts/git-warp/pull/1442), [restoration issue #1468](https://github.com/git-stunts/git-warp/issues/1468)). A `StructuralObserver.fold` with a subject pattern narrower than `'*'` is refused before cone access, custody reservation, or callback execution (`access-denied: restricted structural folds are unavailable`) because shared family walks and endpoint lookups charge records before subject filtering. Unrestricted structural folds (`match: '*'`, or a match list containing `'*'`) authorize graph-wide cone record cardinality, including tombstoned records in the cone, while property-only restrictions (`expose` and `redact`) project hidden properties out in canonical key order before byte metering and fold callbacks. Multi-target property witnesses (`witnessScope: 'sequence'`) never walk cone families: each requested `(subject, key)` is re-authorized before storage access and charges only the requested target records and projected bytes, keeping traces independent of hidden nodes, trie bucket splits, hidden edges, and hidden sibling properties.

## Support rules

The support rule is the runtime's description of how much graph history a read is allowed to need.

| Support kind | Meaning |
| --- | --- |
| Exact entity | One known node or property. |
| Neighborhood | A bounded local neighborhood around a known entity. |
| Global discovery | A wildcard or discovery read that may need broad graph knowledge. |

`BoundedSupportRule`, `CausalIndexPlan`, and `SupportFragmentPlan` already name these postures. Support-fragment cache storage and fully plan-driven fragment execution remain future work, so keep the distinction between shipped bounded providers and target architecture.

## Missing values versus evidence failures

`OpticReading.present` distinguishes absence from a stored null. An absent node yields a reading with `key: null`, `present: false`, and `value: null`. An absent property keeps the requested key and also has `present: false` and `value: null`. An empty node ID or property key is invalid.

When a read ends before it can answer, inspect its terminal receipt and read its `cause`. A refused read does not always mean that access was refused. A resumed continuation refuses with `continuation-consumed` when it was already used, and with `continuation-session-closed` after the Warp closes. A read refused for access with zero answers gives no evidence about whether the node exists.

## See also

- [Getting started](getting-started.md)
- [Continuum boundary](continuum-boundary.md)

## Reading a content attachment

Use the package root’s `Optic` with an open `Warp`, an observer identity, and a purpose. Select the owner with `node(id).content()` or `edge(from, to, label).content()`.

```typescript
import { Optic, OpticContentReading } from '@git-stunts/git-warp';

const query = Optic(warp.forObserver(observer)).forPurpose(purpose);
const observation = await query.node('user:alice').content().read();

for await (const answer of observation) {
  if (answer instanceof OpticContentReading && answer.attachment !== null) {
    console.log(answer.attachment.id, answer.attachment.mime, answer.attachment.size);
  }
}
const receipt = await observation.receipt;
console.log(receipt.status);
```

A null attachment means the owner has no visible attachment. MIME type and size can each be null even when the attachment exists. Iterating `attachment.open()` asks the access port for permission to read the captured identity. A revoked grant prevents storage from opening. Replacing or clearing the attachment preserves the identity an authorized stream reads. After iterating the stream, await its own `receipt` to check whether the byte read completed. The observation receipt above covers the metadata read.


## Select nodes by what they have

`nodesWith({ properties, content })` gives the live nodes that have every property key in `properties` and, when `content` is `true`, a content attachment. Name at least one of the two.

```ts
const query = Optic(view)
  .forPurpose(purpose)
  .nodesWith({ properties: ['title', 'owner'], content: true })
  .page(PageSize.of(50));

const observation = await query.read();
for await (const answer of observation) {
  // An OpticReading: the node ID in `subject`, `present: true` and no value.
}
const receipt = await observation.receipt;
```

Read `receipt` before you treat the list as whole: only a completed receipt with `CompleteCoverage` says that the read reached the end of the index. Resume a `ContinuedCoverage` with `query.resume(receipt.coverage.continuation).read()`. Every page reads the basis of the first page.

- **What it selects.** A property that is set to `null` counts. A cleared property does not. It compares no values: [#1286](https://github.com/git-stunts/git-warp/issues/1286) owns selection by value.
- **Order.** Nodes come by the writer ID and then the counter of their earliest live add. The order is the same for every fold order, and it is not the order of the node IDs.
- **What it reads.** The read intersects stored [selection blocks](retained-manifests.md#selection-blocks) and then opens only the records of the nodes in the intersection.
- **What it costs.** Each reading costs 1 record and the canonical bytes of `{ subject, present }`. Nothing else is charged, so the receipt shows nothing about other keys or nodes. An internal guard fails a page that opens 100,000 cone records, with the cause `selection-physical-guard-exceeded`.
- **What the access port sees.** The question `node.selection/v1` and the whole `selection`, with no `subject`. A grant discloses the ID of every live node that meets the selection. A port that decides on `subject` alone must decide on `question` too.
- **How it fails.** An index record that does not decode fails the read with `E_CONE_RECORD_CORRUPT`. A lost Git object fails it with `E_MISSING_OBJECT`, or with `E_CONE_STORE_UNAVAILABLE` when it is the tree of the records root. An index of an older layout fails it with `E_CONE_LAYOUT_UNSUPPORTED`.
- **What it cannot see.** A read trusts the content of each record that it can open. A record that was itself written wrongly can therefore give a short answer with complete coverage. Examples are a missing block or directory, a lost `live` or presence bit, and a cleared bit in a directory mask. The read cannot tell these from a key that no node has. `edgesWith` also takes a missing node record as a node that is not alive, and a missing property or content block as a key that no edge has there. This stays so until [#1044](https://github.com/git-stunts/git-warp/issues/1044). [#1660](https://github.com/git-stunts/git-warp/issues/1660) is the repair check for such damage. See [Presence blocks](retained-manifests.md#presence-blocks).

A historical read does not answer this question yet.

## Select edges by what they have

`edgesWith({ label, properties, content })` gives the present edges that have the label, every property key in `properties` and, when `content` is `true`, a content attachment. Name at least one of the three. An edge is present when it and both its nodes are alive.

```ts
const query = Optic(view)
  .forPurpose(purpose)
  .edgesWith({ label: 'blocks', content: true })
  .page(PageSize.of(50));
```

Each answer is an `OpticEdgeReading`, the same one that `edge(from, to, label)` gives. Pages, coverage, failures and limits are those of [`nodesWith`](#select-nodes-by-what-they-have), with these differences:

- **Order.** Edges come by the first writer ID that added the edge, and then by the counter of that writer's first add. A removed add counts too. The order is the same for every fold order.
- **What it reads.** With a label, the read follows the index of that label. It reads the records of the two nodes before the edge record, and it does not open an edge that lost a node. A label alone also opens the records of the removed edges with that label, because no index says that an edge was removed.
- **What it costs.** Each reading costs 1 record and the canonical bytes of `{ from, to, label, present }`. Records that the read opens and does not select are not charged. They count toward the internal guard.
- **What the access port sees.** The question `edge.selection/v1` and the whole `selection`, where `label` is `null` when you name none. A grant discloses the ends and the label of every present edge that meets it.

No `Intent` sets a property on an edge yet, except the ones of a content attachment. Property keys select the edges of a history that has such writes.

## Entity inventory

Ask `entities()` on an observer-bound Optic to read admitted entity occurrences. Each `EntityAdmission` carries the occurrence ID, subject, initial properties, origin and deterministic ordering key. `page(PageSize.of(n))` limits the number of admissions returned by one read. Each writer tally and admission index record costs one record and one unit of work when fetched. The byte budget covers the complete canonical admission, including its occurrence ID, representation, initial properties, origin and ordering key. An admission with empty initial properties still costs bytes. A resume can narrow the page grant and cannot exceed the first grant's remaining budget. For an empty inventory, the page yields no admissions and its completed receipt has `CompleteCoverage`.

Resume with `query.resume(receipt.coverage.continuation).read()` when the completed receipt has `ContinuedCoverage`. Each resume checks current permission and keeps the original basis. A nonempty basis stays reachable in Git from the time the first read opens through the last page. Completing the inventory, cancelling a page, refusing a resume, or closing the Warp releases its session pin. An entity admitted after page one appears on a new observation.

## Property witnesses

An absent property yields a reading with `present: false` and `value: null` without calling the value decoder. A property whose stored value is null has `present: true`, and the decoder receives that null. If an absent property still carries register conflict evidence, the decoder receives each surviving contender value for the plurality.

A many-reading witness pulls each requested property from one captured set of records. When it spends its last record or unit of work, it returns a `budget-exhausted` receipt and closes the producer. Even if that property was the producer's last, proving completion would require another pull. A witness that reads a conflicted register applies its decoder to the winner and each retained sibling. The reading and its Coordinate carry those projected values alongside the original writer identities.

## Counting with a structural witness

A structural fold emits a running answer as it visits each live trace. This example counts all live nodes and live edges in the graph. It uses the purpose declared by the witness, `tasks/count` version 1.

```typescript
import { FoldReading, Optic, Purpose, StructuralObserver } from '@git-stunts/git-warp';

const witness = StructuralObserver.fold({
  id: 'tasks.count', version: 1, purpose: Purpose.of('tasks', 'count', 1),
  match: '*', expose: [], distinctions: [],
  initial: () => 0, update: count => count + 1, emit: count => count,
});
const observation = await Optic(warp.forObserver(observer)).witness(witness).read();
let count = 0;
for await (const reading of observation) {
  if (reading instanceof FoldReading && typeof reading.value === 'number') count = reading.value;
}
const receipt = await observation.receipt;
if (receipt.status === 'completed') console.log(count);
```

An empty completed fold has a count of zero. If the budget runs out during the fold, the last emitted count covers only the traces visited so far.

## Retaining a read

Call `withCoordinate()` before `read()` when you need durable evidence of the answer. An ordinary read uses no retention slot and its completed receipt has a null `coordinate`. A retained page gets its own Coordinate, so keep each page’s receipt if you need to cite every page. For a paged query, save the result of `const retainedQuery = query.withCoordinate()`. Read the first page with `retainedQuery.read()`. When its completed receipt has `ContinuedCoverage`, call `retainedQuery.resume(receipt.coverage.continuation).read()`. Resuming from the original ordinary query consumes the single-use continuation and returns a refusal because the retention setting differs.

```typescript
import { CompletedObservationReceipt, Optic } from '@git-stunts/git-warp';

const observation = await Optic(warp.forObserver(observer))
  .forPurpose(purpose).node('task').prop('title').withCoordinate().read();
const receipt = await observation.receipt;
if (receipt instanceof CompletedObservationReceipt && receipt.coordinate !== null) {
  console.log(receipt.coordinate.toString());
}
```

Check the terminal receipt even if the iterator already returned a value. Custody can refuse settlement after delivery. The failed receipt reports the records and bytes charged, and only a completed receipt can carry the Coordinate.
