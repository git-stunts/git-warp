---
title: Optic reads
summary: Documents how to construct and execute bounded Optic reads over causal coordinates without materializing the full graph.
type: reference
visibility: public
created: 2026-06-24T12:41:25-07:00
---

# Optic reads

Use optic reads when you want to ask a bounded question of causal history without treating the graph as one large in-memory object.

An optic names the read intent: one node, one property, a neighborhood, or a traversal. The runtime turns that intent into a frozen `Optic` value before execution. That value carries the target, coordinate posture, aperture posture, basis posture, support rule, and evidence posture.

## The shipped path

```typescript
import { captureCoordinate } from '@git-stunts/git-warp/advanced';

const coordinate = await captureCoordinate(events);

const role = await coordinate
  .optic()
  .node('user:alice')
  .prop('role')
  .read();
```

`captureCoordinate()` verifies an existing checkpoint-tail basis. It does not create one by materializing the whole graph. If the runtime cannot prove a bounded basis, the read fails closed with `E_OPTIC_NO_BOUNDED_BASIS`.

Use a captured coordinate when multiple reads must answer from the same causal position. Later writes can advance the live worldline; the coordinate keeps the read pinned to the captured basis.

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

The strand inventory uses its stored parent frontier. Later admissions on the parent are outside that frontier.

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

A grant that is restricted by edge label gives the same trace as a grant of every label, because the pager opens only the lists of the requested labels and the request cannot name a label outside the grant. A depth-zero read has no edge readings, uses zero records, and completes without a continuation. [Traversal decision](https://github.com/git-stunts/git-warp/issues/1052#issuecomment-7423771833)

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

Ordinary absence is data:

- a missing node reads as a node result with `alive: false`;
- a missing property reads with `exists: false`;
- blank node ids and blank property keys are invalid optic targets.

Evidence failures are different. `E_OPTIC_NO_BOUNDED_BASIS`, `E_OPTIC_TAIL_BUDGET_EXCEEDED`, and `E_OPTIC_READ_IDENTITY` mean the runtime could not lawfully establish or preserve the read's evidence boundary.

## Categorical reading

The useful product version is simple: `S` is the coordinate, `A` is the bounded question, and `M` is the rest of history that the read deliberately does not materialize. `captureCoordinate()` verifies that the read can factor through a small enough support.

Chaining `.node().prop()` composes optics. The composed read remains bounded only to the extent that the composed support rule remains bounded.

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
