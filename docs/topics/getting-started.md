---
title: Getting Started
summary: Walks newcomers through installing @git-stunts/git-warp, writing validated intents, observing bounded values with Optic, and inspecting receipts.
type: tutorial
visibility: public
created: 2026-03-28T11:04:05-07:00
---

# Getting Started

Applications write validated Intents through `Warp`, read node presence and properties through `Optic(warp.forObserver(observer))`, and retain Receipts. Generated Observers still produce Readings through the retained `Runtime` and `Lane.observe()` path until the rest of [#1052](https://github.com/git-stunts/git-warp/issues/1052) lands. Lanes are read-only.

## Install

```bash
npm install @git-stunts/git-warp
```

Generate your domain SDK with Wesley and an application-owned renderer. The generated module supplies validated `*.intents` and `*.observers`; git-warp owns their execution. The [v19 migration guide](../migrations/v19/public-api.md#generated-domain-sdks) explains what Wesley owns, installs the pinned compiler, shows the exact two-stage generation scripts and expected files, and runs the small executable `users` reference.

## Open a Warp and write

v21 writes go through `Warp` ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). `Warp.open` requires a `WarpAccessPort` that your application implements. Opening a Warp grants nothing: the port decides each write and each read. A port that does not override `authorizeRead` refuses every read.

```typescript
import {
  GitStorage, ReadBudget, RetainedWriteReceipt, Runtime, TraversalAperture,
  Warp, WarpAccessPort, WarpAddress, WarpReadGrant, WarpTraversalReadGrant, WarpWriteGrant,
} from '@git-stunts/git-warp';
import type { WarpReadRequest, WarpWriteRequest } from '@git-stunts/git-warp';
import { users } from './users.generated.js';

const localTraversal = TraversalAperture.of({ origin: 'user:alice', maxDepth: 0 });

class LocalAccess extends WarpAccessPort {
  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({
      authority: `local:${request.writer}`,
      budget: { records: 256, bytes: 1_048_576, work: 10_000 },
    }));
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    const fields = {
      authority: `local:${request.observer.toString()}`,
      budget: request.budget ?? ReadBudget.of({ records: 64, bytes: 65_536, work: 64 }),
    };
    return Promise.resolve(request.aperture === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture: localTraversal }));
  }
}

const warp = await Warp.open(
  WarpAddress.of(GitStorage.at('./application-repo'), 'users'),
  new LocalAccess(),
);
try {
  const receipt = await warp.as('local').execute([
    users.intents.registerUser({ subject: 'user:alice' }),
    users.intents.assignRole({ subject: 'user:alice', role: 'admin' }),
  ]);
  console.log(receipt instanceof RetainedWriteReceipt);
} finally {
  await warp.close();
}
```

Use a stable writer identity for each independent clone or process that writes to the same graph.

A graph admits at most 4,096 writers. Use a bounded pool of writer IDs, not one writer ID for each end user. A writer ID counts from its first write, and nothing removes one yet. A new writer ID on a graph that already has 4,096 gets an `UnpublishedWriteReceipt` with cause `writer-limit-reached`; the writers the graph already has keep writing.

The limit counts every writer chain that a clone holds, including chains that it fetched from other clones. A clone can still hold more than 4,096: new writers can make their first writes at the same time, and `git fetch` brings in the chains of other clones. Every writer in such a clone keeps writing, also after the clone is reopened, and a new writer ID there gets `writer-limit-reached` ([#1197](https://github.com/git-stunts/git-warp/issues/1197)). Custody retains the writer heads of each write through frontier anchors that all writes share, so a write adds only a few commits, however many writers the graph has, as long as the writer IDs are not chosen to collide in one anchor bucket. IDs crafted to collide cost about the same as before #1197: one commit for each 63 heads in their bucket, plus a branch anchor and the carrier. With all 4,096 writer IDs crafted into one bucket, a write that moves the first head of that bucket costs 68 commits, where it cost 66 before; one that moves its last head costs 3.

One capacity limit remains, and it is separate from the 4,096-writer rule for new writer IDs. A clone stores the frontier of its writer chains as one encoded blob, and the binding limit is 4,194,304 encoded bytes. How many writer chains fit depends on the object format, the length of the writer IDs and the other encoded fields. For example, with SHA-1 object IDs about 36,800 writer chains with 64-character writer IDs fit, and about 72,300 with 9-character IDs; with SHA-256 object IDs, about 30,400 and about 51,100. These counts are examples only. When the frontier is larger than the limit, every write is refused explicitly and publishes nothing. For a writer ID already in the frontier, `execute` returns an `UnpublishedWriteReceipt` with cause `retention-refused-frontier-limit` and the repair hint code `frontier_limit_reached`. Such a frontier always holds more than 4,096 writers, so a new writer ID is refused earlier, with `writer-limit-reached`. Existing history is kept. The frontier is never truncated, and no writer is silently omitted. v21.0.0 has no supported recovery: no git-warp command reduces the frontier, and no option raises the limit. Keep the total number of writer IDs across all clones of a graph well below the limit.

`execute` accepts one Intent or one non-empty ordered array. The array lowers through one patch publication: either all of its edits become visible, or none do. Atomicity never crosses graphs or separate `execute` calls.

`execute` returns one `WriteReceipt`: a `RetainedWriteReceipt`, `UnretainedWriteReceipt`, `UnpublishedWriteReceipt` or `IndeterminateWriteReceipt`. Narrow the variant with `instanceof` before you read its fields. Only `RetainedWriteReceipt` carries a `Coordinate`. Its `outcome.kind` is `derived` or `plural`, and its `occurrences` list the subject of each `entity.add` by intent position.

## Observe bounded values

`Optic(warp.forObserver(observer)).forPurpose(purpose).node(id).prop(key).read()` answers node presence and property questions. `Optic(view).forPurpose(purpose).edge(from, to, label).read()` answers whether one edge is present. It names the edge the way `intent.edge.add` does, and emits one `OpticEdgeReading`. `Optic(view).forPurpose(purpose).node(id).edgesAround().page(PageSize.of(50)).read()` reads one page of the edges around a node. Outgoing edges come first. In each direction, edges come in the order of their first add-dot, by writer ID and then by counter, for every fold order. `Optic(view).forPurpose(purpose).nodesWith({ properties: ['title'] }).read()` reads one page of the live nodes that have a `title`, see [Select nodes by what they have](optic-reads.md#select-nodes-by-what-they-have). When the completed receipt's `coverage` is a `ContinuedCoverage`, read the next page with `query.resume(coverage.continuation).read()`. A continuation preserves progress, not permission: each resume asks the access port again, and a resumed page may read at most the smaller of the new grant's `records` limit and what is left of the first grant's. A wider new grant does not extend the read. A grant cannot carry a `records` limit of 0, so a withdrawn grant is a denial, and the resume is refused. The class of a `ContinuedCoverage` says what stopped the page: `PageSizeContinuedCoverage` when the page emitted its full size, or `GrantLimitedContinuedCoverage` when the new grant's smaller limit stopped it. Narrow with `instanceof`. After a `GrantLimitedContinuedCoverage`, resume with a wider grant to read the rest of the edges, each once. When what the first grant has left stops a page, the page ends with a `BudgetExhaustedObservationReceipt` and no continuation. The receipt's `aggregate` totals the pages read so far. A refused resume counts no page. When this `Warp` issued the refused continuation, the receipt reports the `aggregate` of the receipt that issued it, a snapshot that a later page can exceed. A continuation from another `Warp` reports the default of one page with zero records. Edge readings carry no value, so an `edgesAround` page reports `bytes: 0`, and the `bytes` limit does not end it. `Optic(view).forPurpose(purpose).node(id).traverse({ maxDepth: 0 }).read()` returns an empty, complete page with zero charged records after authorization. The result gives no evidence about whether the origin exists. Use a node question to ask that. Generated Observers read through `Runtime.open()`, `runtime.lane()` and `lane.observe()` until the rest of [#1052](https://github.com/git-stunts/git-warp/issues/1052) lands. A Lane has no writes.

The port's `authorizeRead` gets a `WarpReadRequest` that names the observer, purpose, question, `subject`, `key` and `edge`. For node, property and edge questions, the port can allow one node, property or edge and refuse another. For `edgesAround`, the port sees only the question `node.edges-around/v1` and the centre node as `subject`. It does not see each edge or neighbour, so it cannot refuse one edge of the page. A `node.edges-around/v1` grant discloses the ID, label and liveness of each neighbour of the centre node. An `edge.presence/v1` grant discloses whether both endpoints are alive. For a traversal, the port sees the question `node.traverse/v1`, the origin as `subject` and the whole `aperture`: origin, `maxDepth`, direction and labels. It sees them on every page, together with `revision`, an opaque identity of the captured writer tips. A resume presents the same identity. Warp captures it from refs before asking the port. For `nodesWith`, the port sees the question `node.selection/v1` and the `selection`, and no `subject`. A `node.selection/v1` grant discloses the ID of each live node that meets the selection. For `edgesWith`, the port sees the question `edge.selection/v1` and a `selection` with a `label`. The grant discloses the ends and the label of each present edge that meets it. For a traversal, return a `WarpTraversalReadGrant` with the aperture your policy authorizes. The sample policy grants outgoing depth-zero traversal from `user:alice`. A point grant or an aperture that does not cover the request is refused. A positive-depth request is read when the aperture covers it, also when the aperture is restricted by edge label. Decide on `question` as well as on `subject`. A reading larger than the granted `bytes` limit ends the read with a `BudgetExhaustedObservationReceipt`. The size of a reading includes the values in its `RegisterPlurality`. The `work` limit is validated but not enforced yet. Each terminal status has its own receipt class, such as `CompletedObservationReceipt` or `RefusedObservationReceipt`. Narrow the receipt with `instanceof`.

A granted read can write refs, although it changes no graph data. On a graph that has no refs under `refs/warp/<graph>/`, it writes the substrate marker `refs/warp/<graph>/substrate-version`. When writer patches are not yet folded into the read cone, it folds them and moves `refs/warp/<graph>/cone/head`. Writes make the same refs. A refused read writes nothing.

Prepare a missing local basis explicitly:

```bash
git warp repair \
  --repo ./application-repo \
  --lane users \
  --writer local \
  --action materialization
```

Then run a generated Observer:

```typescript
const runtime = await Runtime.open({
  at: './application-repo',
  writer: 'local',
});

try {
  const lane = await runtime.lane('users');
  const observation = lane.observe(
    users.observers.roleOf({ subject: 'user:alice' }),
  );

  const reading = await observation.one();
  const receipt = await observation.receipt;

  console.log(reading.value);
  console.log(receipt.status);
} finally {
  await runtime.close();
}
```

`lane.observe(observer)` constructs one dormant Observation synchronously. Iterator demand, convenience methods such as `one()`, and awaiting `receipt` share exactly one execution.

For multi-value Observers, consume the Observation as an async iterable:

```typescript
const observation = lane.observe(
  users.observers.rolesOf({
    subjects: ['user:alice', 'user:bob'],
  }),
);

for await (const reading of observation) {
  console.log(reading.value);
}

console.log((await observation.receipt).status);
```

## Keep Receipts

Receipts are the stable operational record of writes and observations. Application code should retain them when it needs auditability, support evidence, or a later diagnostic handoff.

## Next steps

- [v19 API](api/README.md)
- [Generated SDK fixture](../../test/fixtures/generated-sdk/README.md)
- [CLI](cli.md)
- [Strands and Settlement](strands.md)
- [v18-to-v19 migration](../migrations/v19/public-api.md)
