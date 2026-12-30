---
title: v19 Public Vocabulary Checkpoint
summary: Documents the v19 product vocabulary, acceptance gates, and public-surface design carried through v20.0.0.
type: reference
visibility: public
created: 2026-07-04T09:26:44-07:00
---

# v19 Public Vocabulary Checkpoint

> **Status:** Current in `v20.0.0`; introduced in `v19.0.0`. Historical for v21.
>
> **v21 removed part of this surface** ([#1054](https://github.com/git-stunts/git-warp/issues/1054)): `Lane.write`, `Lane.stageContent`, the `Lane` identity getters, `Runtime.fork`, `Runtime.strand`, settlement, and the CLI `write`, `fork`, `settle` and `--strand`. Writes go through `warp.as(writer).execute(intent)`. Node presence and property reads use `Optic(warp.forObserver(observer))`. Generated Observers keep `Runtime.open()`, `runtime.lane()` and `Lane.observe()` until the rest of [#1052](https://github.com/git-stunts/git-warp/issues/1052) lands. See the [v21 migration guide](../../migrations/v21/README.md#api-changes).
>
> This document records the v19 product vocabulary and public-surface design. In v21, the Runtime read path, Lane, Intent, Observer, streaming Observation, Reading, Receipt, charts, generated SDK, CLI, and MCP surfaces are implemented; settlement is not. One generated contract drives the CLI and MCP vocabulary. CI runs all twelve acceptance gates.
>
> The `entity.add` / `EntityOccurrence` surface present in v19.1.0 is an unofficial, unstable preview and is not part of this stable application vocabulary.

The product doctrine is:

```text
Write intents. Observe lanes. Keep receipts.
```

That sentence is also the API test. Ordinary application work must not require users to learn Git objects, refs, CAS retention, graph materialization, patches, worldlines, braids, or holograms.

## Canonical Grammar

The public programming model is:

```text
A Runtime owns access to causal history.
A Lane is one admitted or counterfactual line of causal progression.
An Intent proposes a write to a Lane.
An Observer runs against a Lane.
That execution is an Observation.
An Observation emits Readings and leaves a Receipt.
```

The four observation nouns are not aliases:

| Noun          | Responsibility                                               |
| ------------- | ------------------------------------------------------------ |
| `Observer`    | Reusable immutable executable observation plan               |
| `Observation` | One resource-bounded execution of an Observer against a Lane |
| `Reading`     | One bounded semantic result emitted by an Observation        |
| `Receipt`     | Persisted terminal record of an operation                    |

The canonical sentence is:

> An Observer runs against a Lane, producing an Observation that emits Readings and leaves a Receipt.

> **v21:** The diagram and its reading steps show the v19/v20 surface. v21 removed `Runtime.fork`, `Runtime.strand` and `Lane.write` ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). A v21 write goes through `warp.as(writer).execute(intent)` and returns a `WriteReceipt`.

The following class diagram shows ownership and operation results. It is a vocabulary map, not a claim that every noun is implemented as a concrete class:

```mermaid
classDiagram
  direction LR

  class Runtime {
    +open(options) Runtime
    +lane(name) Lane
    +fork(source, options) Lane
    +strand(parent, options) Lane
    +close()
  }

  class Lane {
    +write(intent) Receipt
    +observe(observer) Observation
  }

  class Intent {
    <<validated write proposal>>
  }

  class Observer {
    <<immutable observation plan>>
  }

  class Observation {
    <<AsyncIterable of Reading>>
    +one() Reading
    +receipt ObservationReceiptPromise
  }

  class Reading {
    <<bounded semantic result>>
  }

  class Receipt {
    <<persisted terminal record>>
  }

  class GeneratedDomainSDK {
    +intents
    +observers
  }

  Runtime "1" *-- "0..*" Lane : owns access
  GeneratedDomainSDK ..> Intent : builds
  GeneratedDomainSDK ..> Observer : builds
  Lane ..> Intent : admits
  Lane ..> Receipt : write returns
  Lane ..> Observer : executes
  Lane ..> Observation : creates
  Observation --> Reading : emits
  Observation --> Receipt : leaves
```

Read the diagram from left to right:

1. Open one `Runtime`, then obtain one or more named or forked `Lane` handles.
2. Use a generated domain SDK to construct validated `Intent` and `Observer` values.
3. A write admits an `Intent` and returns a terminal `Receipt`.
4. An observation executes an `Observer`, streams bounded `Reading` values, and leaves its own terminal `Receipt`.

Each diagram noun is anchored to its current implementation or executable reference:

| Diagram noun  | Source                                                                          |
| ------------- | ------------------------------------------------------------------------------- |
| `Runtime`     | [`src/application/Runtime.ts`](../../../src/application/Runtime.ts)             |
| `Lane`        | [`src/domain/api/Lane.ts`](../../../src/domain/api/Lane.ts)                     |
| `Intent`      | [`src/domain/api/Intent.ts`](../../../src/domain/api/Intent.ts)                 |
| `Observer`    | [`src/domain/api/Observer.ts`](../../../src/domain/api/Observer.ts)             |
| `Observation` | [`src/domain/api/Observation.ts`](../../../src/domain/api/Observation.ts)       |
| `Reading`     | [`src/domain/api/Reading.ts`](../../../src/domain/api/Reading.ts)               |
| `Receipt`     | [`src/domain/api/PublicReceipt.ts`](../../../src/domain/api/PublicReceipt.ts)   |
| Generated SDK | [`users.generated.ts`](../../../test/fixtures/generated-sdk/users.generated.ts) |

## Disclosure Order

Documentation, generated APIs, CLI help, and MCP descriptions must disclose concepts in this order:

### Beginner

```text
Runtime -> Lane -> Intent / Observation -> Receipt
```

### Application Author

```text
Observer -> Optic -> Reading -> Support
```

### Formal And Diagnostic

```text
Coordinate -> Witness -> Hologram -> Braid -> Transport
```

This is a dependency discipline, not merely a documentation preference. A shallower operation must not require a deeper-layer noun unless that operation actually needs the deeper concept.

## Package Root

In v21 the root exports two application entry points. `Warp` writes, and `Runtime` keeps the legacy read path. The root also exports the values a `Warp` write needs: `WarpAddress`, `GitStorage`, `WarpAccessPort`, `WarpWriteGrant`, `WarpAccessDenied`, `Coordinate`, and the four `WriteReceipt` classes. The [v21 migration guide](../../migrations/v21/README.md#api-changes) shows a tested `Warp.open` example.

Open a `Runtime` to read:

```typescript
import { Runtime } from '@git-stunts/git-warp';

const runtime = await Runtime.open({
  at: '.',
  writer: 'agent-1',
});
```

The root exports one storage value, `GitStorage`. `GitStorage.at(path)` and `GitStorage.root()` only name a repository for `WarpAddress.of(storage, graph)`; `Warp` opens the Git plumbing and git-cas adapters behind it when it first needs them. `GitStorage.open()`, which opens them at once, is also public; [#1122](https://github.com/git-stunts/git-warp/issues/1122) decides whether it stays. Apart from `GitStorage`, the root exports no competing factories, adapters, graph substrate, or generic intent and observer registries as runtime values.

`Runtime.open()` is the composition root for reads. It constructs and owns the default history and artifact adapters internally. Application code does not construct Git plumbing, git-cas, cache, retention, or graph persistence adapters.

Internal architecture keeps those concerns behind semantic ports such as `HistoryPort` and `ArtifactPort`. Test-specific dependency injection belongs on the testing surface, not in the first-use constructor.

### Warp ports

`Warp.open(address, access, options?)` takes its capabilities as injected ports:

- `access` is a `WarpAccessPort`. It decides each operation. Opening grants nothing and changes nothing in the repository: the write path opens on the first granted write or reconcile. If the write path cannot open, that call rejects and nothing is published. Every later granted write or reconcile tries the open again, and rejects until one open succeeds. When the retention store is what did not open, the error is a `RetentionStoreOpenError`, which the package root exports, with code `E_WARP_RETENTION_OPEN`. Its `refusal` is `policy-mismatch` when the graph's saved retention capacity differs from the capacity this build uses; no retry clears that. With any other `refusal`, or with `refusal` `null` and a `cause` that holds the store's failure (for example a held Git ref lock), a retry can succeed.
- `options.logger` is an optional `LoggerPort`. It receives runtime warnings, for example a node removal under the `warn` policy that leaves attached data. Without a logger, a `Warp` prints nothing. Logging is not part of the access boundary, and a logger cannot affect a write: if a method throws or returns a promise that rejects, the runtime ignores it.

`LoggerPort` is an abstract class. `Warp.open` checks it with `instanceof` and checks that its five methods are callable, so an object that only looks like a logger, such as `console` or a pino instance, is refused. Extend the class and forward to your sink:

```typescript
import { GitStorage, LoggerPort, Warp, WarpAddress, type LogFields } from '@git-stunts/git-warp';

class ConsoleWarpLogger extends LoggerPort {
  constructor(private readonly base: LogFields = {}) {
    super();
  }
  debug(message: string, context?: LogFields): void { console.debug(message, { ...this.base, ...context }); }
  info(message: string, context?: LogFields): void { console.info(message, { ...this.base, ...context }); }
  warn(message: string, context?: LogFields): void { console.warn(message, { ...this.base, ...context }); }
  error(message: string, context?: LogFields): void { console.error(message, { ...this.base, ...context }); }
  child(context: LogFields): LoggerPort { return new ConsoleWarpLogger({ ...this.base, ...context }); }
}

const warp = await Warp.open(WarpAddress.of(GitStorage.root(), 'todos'), access, {
  logger: new ConsoleWarpLogger(),
});
```

`access` is your `WarpAccessPort`. `LogFields` is a read-only map from field names to `LogFieldValue`: `string`, `number`, `boolean`, `null`, `undefined`, `bigint`, `Uint8Array`, `Error`, `Date`, arrays of `LogFieldValue` and nested `LogFields`. Do not depend on the message text or on `context`. The node removal warning sends a message that starts with `[warp]` and no `context`. Other warnings from the writer's runtime differ: for example, a failed step after a commit sends a `[warp]` message with an `error` field in `context`. Handle a call with `context` and a call without it.

`Warp.open` refuses `options` that are not a plain object, or that name an option other than `logger`, with `E_WARP_OPEN_OPTIONS`. It refuses a `logger` that is not a `LoggerPort` with callable methods with `E_WARP_OPEN_LOGGER`.

### Lifecycle

The introductory contract for `Runtime.close()` is exactly:

> Releases local resources only.

In particular, `close()` does not delete lanes, rewrite history, revoke receipts, remove retained artifacts, or perform causal admission. It stops new local work, allows already admitted operations to reach a defined terminal state, and releases process-owned resources. Repeated close requests are idempotent.

## Lanes

> **v21:** A Lane is now a read-only worldline handle with only `observe()`. v21 removed Lane writes, strands and forks ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). The strand and fork text in this section describes the v19/v20 surface.

`Lane` replaces `Timeline` in public vocabulary. A timeline suggests a total order. A lane permits independent progression, concurrency, strands, and worldlines without claiming that all history is globally linear.

A lane has exactly one kind:

```typescript
type LaneDescriptor =
  | {
      kind: 'worldline';
      name: string;
    }
  | {
      kind: 'strand';
      name: string;
      parent: LaneReference;
      forkedAt: CoordinateReference;
    };
```

The implementation must use runtime-backed lane classes or descriptors that enforce this invariant. It must not model kind using overlapping booleans such as `speculative`, `draft`, or `canonical`. A "speculative worldline" is not a valid state.

Single-lane operations live on `Lane`. Cross-lane operations live on `Runtime`.

```typescript
const events = await runtime.lane('events');
const draft = await runtime.fork(events, { name: 'try-admin-role' });
```

A later Runtime reopens that persisted child under its parent rather than creating a lookalike strand:

```typescript
const events = await runtime.lane('events');
const draft = await runtime.strand(events, { name: 'try-admin-role' });
```

Runtime-created strand descriptors retain the bounded checkpoint and frontier needed to reconstruct the original fork coordinate. A generic strand without that coordinate is not silently promoted into a Runtime Lane.

## Intents And Generated SDKs

Application authors should normally use Wesley-generated domain SDKs:

```typescript
import { users } from './generated/users.generated.js';

const receipt = await warp.as('agent-1').execute(
  users.intents.assignRole({
    subject: 'user:alice',
    role: 'admin',
  })
);
```

This example is illustrative: `warp` is a `Warp` that `Warp.open(address, access)` returned. The [v21 migration guide](../../migrations/v21/README.md#api-changes) shows how to open one.

Generated builders return validated runtime-backed `Intent` values. They do not return loose JSON envelopes that rely on conventions for correctness.

Generic and graph-shaped builders may exist on explicit expert surfaces for migration, tooling, and schema authorship. They are not the root tutorial.

## Observers And Optics

Generated application code names reusable plans as observers:

```typescript
const observer = users.observers.roleOf({
  subject: 'user:alice',
});
```

Finite and streamed domain queries may return a `many` Observer. Generated builders represent its work as a lazy reading-plan factory, not as a precomputed array of results:

```typescript
const observer = users.observers.rolesOf({
  subjects: selectedUserIds,
});
```

An Observer contains or references the formal machinery needed to execute the request honestly:

```text
Generated Observer
  contains an Optic
  declares an Aperture and bounds
  requires Capabilities
  obeys a Law
```

Application code asks to observe a role. It does not need to assemble the optic, aperture, support plan, retention contract, and capability declaration manually. `Optic` remains public for advanced composition, diagnostics, and generated-code infrastructure without becoming first-use vocabulary.

## Observation Execution

`Lane.observe()` is synchronous. It performs only local construction and invariant validation, then returns a dormant `Observation`:

```typescript
const observation = events.observe(observer);
```

An Observation starts when any of the following first demands execution:

1. Its async iterator is advanced.
2. A lawful convenience consumer is invoked.
3. Its `receipt` is awaited.

All three paths join the same execution. They must never start duplicate runtime work.

One Observation pins one causal Tick before it emits its first Reading. A `many` Observer advances its reading-plan source once per downstream iterator demand, executes that bounded read against the pinned Tick, and yields before requesting the next plan. It therefore preserves real async-iteration backpressure rather than filling an operation-local result queue.

The first demand also selects Reading delivery:

- iteration or a convenience consumer becomes the sole Reading consumer;
- awaiting `receipt` first selects drain-and-discard delivery;
- awaiting `receipt` after a Reading consumer starts waits for that consumer's execution and does not steal or duplicate Readings;
- attempting to attach a Reading consumer after drain-and-discard begins is a typed local lifecycle error.

```typescript
const observation = events.observe(observer);

for await (const reading of observation) {
  console.log(reading.value);
}

const receipt = await observation.receipt;
```

Awaiting `observation.receipt` without an existing Reading consumer starts the operation and drains its readings with backpressure while discarding their values. It must not collect the stream in memory.

If no consumer advances the iterator, invokes a convenience consumer, or awaits the receipt, the Observation remains dormant and owns no active runtime operation.

An Observation represents one causal operation, not a generic JavaScript stream wrapper. Its contract owns:

- one execution identity;
- one declared or pinned basis;
- capability scope;
- resource budget;
- single-consumer reading delivery;
- cancellation and early-termination policy;
- terminal operation status;
- receipt production.

Operational uncertainty terminates through the receipt status. Immediate throws are reserved for invalid local construction, corruption, violated invariants, and implementation defects.

### Convenience Consumers

Convenience consumers are capability-specific, not universal decorations on every Observation:

```typescript
await observation.one();
await observation.first();
await observation.all();
```

Their semantics are strict:

- `one()` proves that exactly one Reading was emitted. It is not an alias for the first available result.
- `first()` is exposed only when the Observer law permits witnessed early termination.
- `all()` is exposed only for finite Observers with a declared collection bound and budget.

The base v19 Observation contract does not promise all three methods. The runtime and generated SDK expose only the consumers whose termination and cardinality semantics they can represent honestly. Cardinality or budget failure is typed operational failure and is recorded in the terminal Receipt.

Stopping ordinary async iteration early follows the Observer's declared cancellation policy. It must not silently turn a partial reading set into a successful complete Observation.

## Readings

The canonical application property is `Reading.value`:

```typescript
for await (const reading of observation) {
  consume(reading.value);
}
```

`payload` is reserved for encoded transport envelopes and adapter-level bytes. A public Reading is a typed semantic result, not a packet.

Conceptually, a Reading carries:

```typescript
interface Reading<TValue> {
  readonly value: TValue;
  readonly coordinate: Coordinate;
  readonly support: SupportReport;
  readonly witnessRefs: readonly WitnessReference[];
}
```

The concrete implementation must use runtime-backed domain objects rather than trusting this illustrative interface shape. Introductory code needs only `value`; coordinate, support, and witness references are progressively disclosed when applications need provenance or formal inspection.

A Reading may contain a scalar, document, file tree, graph chart, debugger snapshot, computed status, or another bounded materialized projection. `Chart` is therefore an interpretation or subtype of Reading, not its replacement.

`ObservationPage` is not a public causal noun. Paging and batching are transport framing.

## Admission Outcomes, Evidence, And Receipts

> **v21:** This section describes the v19/v20 `Lane.write()` surface. v21 removed `Lane.write()` and its v20 `WriteReceipt` ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). In v21, `warp.as(writer).execute(intent)` returns one of the four v21 `WriteReceipt` classes, and the admission of a published write is `derived` or `plural`. See the [v21 migration guide](../../migrations/v21/README.md#api-changes).

`Lane.write()` accepts either one validated Intent or one non-empty ordered array of validated Intents. An array is one admission request:

```typescript
const receipt = await lane.write([
  users.intents.registerUser({ subject: 'user:alice' }),
  users.intents.assignRole({ subject: 'user:alice', role: 'admin' }),
]);
```

The runtime copies and freezes the array, lowers every member in order through one internal patch construction, and publishes exactly one patch. The result is one outcome, one `WriteReceipt`, and one target-ref advancement. A validation or lowering failure publishes no patch. Several calls to `Lane.write()` remain several independent admissions; the overload is not a transaction object, cross-Lane atomicity promise, or physical admission window.

The fail-closed limits are 50,000 Intents, 16 MiB for the canonical sequence descriptor, and 50,000 lowered patch operations. The 16 MiB ceiling applies to a single Intent too: a new write of one Intent is measured exactly as an atomic array of one, and is refused with `E_INTENT_SEQUENCE_SIZE` whatever byte budget its grant allows. The ceiling refuses new writes only; graph reads of a stored patch do not measure it. Reopening or joining a draft rebuilds each stored patch as Intents. A stored patch of one primitive operation (such as `setProperty`) or one `addEntity` rebuilds at any size. A stored `createNode` or `putNode` patch of several operations rebuilds as an atomic array with one Intent for each operation. When that array is above 16 MiB, the draft is refused with `E_INTENT_SEQUENCE_SIZE`; this limit is older than the single-Intent ceiling. A one-member array remains an atomic-sequence request and therefore has a different proposal and law digest from the legacy singular call, even though both publish one patch.

Descriptor admission must count canonical UTF-8 bytes before constructing the complete encoded descriptor (#916). The preflight includes escaping, nested values and the aggregate sequence envelope, stops when the budget is exceeded, and retains the canonical encoder for admitted requests so receipt identities remain stable. For the standard descriptor getter, preflight reads validated Intent data before allocating another property snapshot. Overridden getters are counted from their returned descriptor; their own allocations remain under caller control. Sparse array holes, binary enumerable metadata and circular reference errors retain the canonical encoder's behavior. Caller-owned inputs and initial Intent construction remain separate from this admission budget.

Run `bash scripts/run-in-docker.sh node scripts/AtomicDescriptorMemoryWitness.ts` for the controlled allocation witnesses. Each bounded/eager pair uses the same input and a 32 MiB V8 heap cap: an 8 MiB escaped property, or a substituted 16 MiB native binary value. Eager encoding must exhaust the heap; preflight must return `E_INTENT_SEQUENCE_SIZE` before full encoding or binary key-array allocation. The heap cap bounds this additional encoding behavior, not process RSS or caller input size.

`WriteReceipt.intents` preserves normalized member order. `WriteReceipt.occurrences` preserves the order of every `entity.add` birth in the published patch. `WriteReceipt.occurrence` remains the singular convenience only when exactly one entity birth exists. Neither field substitutes the graph subject for causal occurrence identity.

Retained patches store graph operations and their one-patch boundary, not the caller's JavaScript array object or request envelope. Strand reopen hydrates a deterministic primitive Intent sequence when the retained operations do not already have one canonical singular-Intent interpretation, then replays that transformation through one patch publication. This preserves the ordered graph transformation and atomic boundary without adding a Patch schema or retained-data migration.

The unchanged Patch format cannot prove whether a canonical single-Intent shape originally came from `write(intent)` or `write([intent])`. The original write Receipt and admission evaluation retain that request-time distinction; reopen and settlement preserve the graph transformation and one-patch boundary without inventing caller syntax that was never retained.

Admission classifies how a well-formed proposed history relates to the destination history under an explicit basis and law. The admission outcome algebra is exactly:

```text
derived
plural
conflict
obstruction
```

Implementation checkpoint: `Lane.write()` returns this closed `AdmissionOutcome` union. `ObservationReceipt.status` remains an independent operation status; it is not an admission classification or root outcome alias.

These variants are disjoint causal relations, not success and failure labels:

| Outcome       | Meaning                                                            | Residual posture               |
| ------------- | ------------------------------------------------------------------ | ------------------------------ |
| `derived`     | The proposal directly extends the destination basis                | Destination frontier advanced  |
| `plural`      | Concurrent histories are non-interfering and both are admitted     | Plural coordinates retained    |
| `conflict`    | Honest claims overlap an exclusive footprint                       | Conflict remains unsettled     |
| `obstruction` | Law, authority, evidence, budget, or basis gates prevent admission | Destination frontier unchanged |

`plural` is a lawful terminal posture. It is not a successful conflict or an error waiting to be linearized. A settlement policy may later promote a plural coordinate, but admission does not choose a winner merely because a conventional API expects one value.

For every structurally well-formed proposal evaluated against a resolved destination basis and law family, a completed admission produces exactly one of these four outcomes. A failed derivation proof is an `obstruction` with the stable reason family `invalid-derivation`. An unparseable envelope never enters the admission mapping. Process crashes, I/O failures, corruption, and internal invariant violations are runtime failures outside this four-way union.

Every outcome requires a distinct runtime-backed witness:

```text
derived      -> DerivationWitness
plural       -> PluralityWitness
conflict     -> ConflictWitness
obstruction  -> ObstructionWitness
```

The witnesses bind the decision to source and destination identities, source and destination bases, proposal digest, law and profile digests, and the evaluation coordinate. Variant-specific evidence records direct extension, non-interference, overlap, or the exact obstruction reason. The outcome also carries a residual posture so callers do not reconstruct resulting topology from a label.

In the internal admission path, a completed `admitIntent()` call returns an admission receipt. The public `Warp` and `AuthoredWarp` APIs do not expose `admitIntent()`. An obstruction is one possible classification in that receipt. If a runtime failure prevents classification, the call rejects.

The operation axis remains separate:

```text
write
observe
settle
fork
sync
```

Observation cardinality and epistemic support remain separate from both. A plural admission may produce one Reading, and a derived admission may produce many. A derived admission does not by itself prove that an application claim is supported, and a supported claim does not change a conflict into a derived admission.

Introductory documentation defines Receipt simply:

> A receipt records what the runtime did.

The witness ladder, reintegration core, hologram references, translated evidence, and residual support structure belong in application-author or formal documentation.

Human rendering visually separates operational and epistemic fields:

```text
Receipt
------------------------------
Operation    write
Admission    derived
Lane         events
Coordinate   @842

Evidence
Witness      retained (native)
Support      supported
Residuals    none
```

A bare `Witness yes` or checkmark is insufficient because retained, native, translated, and verified evidence are different claims. CLI text and custom runtime inspection use the same renderer. `--json` and `--jsonl` emit canonical machine-readable envelopes.

## Settlement

> **v21:** This section describes the v19/v20 surface. v21 removed it ([#1054](https://github.com/git-stunts/git-warp/issues/1054)).

Admission and settlement are different phases. Admission classifies how histories meet. Settlement is the later, law-governed promotion of a plural or resolved coordinate into a canonical shared Lane. A `conflict` has not settled, an `obstruction` cannot settle, and a `plural` admission may lawfully remain plural forever.

```text
Proposed suffix
      |
      v
Derivation verification
      |
      v
Destination admission
  /      |       |          \
derived plural conflict obstruction
   |       |       |           |
advance  retain  resolve     repair/stop
frontier plurality
```

Settlement is a cross-lane Runtime operation. Preview presentation and the executable plan are distinct values:

```typescript
const preview = await runtime.previewSettlement({
  source: draft,
  target: events,
});

inspect(preview);

const receipt = await runtime.settle(preview.plan);
```

`SettlementPreview` is inspectable presentation plus evidence. Its `plan` is an immutable, runtime-backed `SettlementPlan` bound to source and target Lane IDs, their exact frontiers, proposal digest, law digest, settlement-policy digest, and its own plan digest. `Runtime.settle()` accepts only a validated SettlementPlan, never an arbitrary object that resembles preview output.

Settlement revalidates the plan against the current source and target frontiers and law. A preview does not reserve, admit, publish, linearize, or mutate canonical history. A stale plan is reclassified as a `stale-basis` obstruction or replaced by a newly previewed classification; it never executes unchecked against a different basis. Any change to a bound frontier, proposal, law, or settlement policy invalidates the plan.

```text
plural or resolved coordinate
            |
            v
     previewSettlement
            |
            v
      SettlementPlan
            |
            v
         settle()
            |
            v
 canonical promotion receipt
```

Use `previewSettlement()`, not `settle({ dryRun: true })`. Do not use `merge()` as the first-use verb. Braid remains the formal implementation noun until the runtime can honestly expose common-basis braid validation.

## Derived Graph Charts

There is no `@git-stunts/git-warp/graph` public package.

Graph-shaped observations live under the derived-view package:

```typescript
import { graph } from '@git-stunts/git-warp/charts';

const observation = events.observe(
  graph.neighborhood({
    around: 'user:alice',
    direction: 'both',
    limit: 100,
  })
);
```

The shipped neighborhood chart is one hop and cursor-page bounded: it defaults to 100 edges and accepts at most 1,000. Follow `Reading.value.cursor` with another Observer when `Reading.value.completeness` is `truncated`.

This surface may grow node, edge, topology, and graph-diff Observers. It must describe their results as charts or readings, not as the durable territory or a mutable graph store.

`/charts` is absent from the first-use README path. It exists for users who actually need graph-shaped correlation and coordination.

## Supported Package Surfaces

The shipped package families are:

| Surface        | Role                                                                   |
| -------------- | ---------------------------------------------------------------------- |
| root           | `Warp` and its write values, `Runtime` reads, type-only contracts      |
| `/charts`      | Derived graph-shaped Observers and Readings                            |
| `/diagnostics` | Read-receipt inspection (`inspectReceipt`)                             |
| `/advanced`    | Formal reads and generic constructors for generated SDK infrastructure |
| `/testing`     | The Runtime harness and the Warp composition override                  |

`/advanced` is not a holding area for everything removed from root. Legacy graph-first APIs are removed rather than hidden under a new public contract. Its generic `intent`, `reading`, and Observer constructors exist so generated domain modules can return runtime-backed root contracts without importing graph or storage substrate.

### `/testing` harness contract

`createRuntimeHarness` and `createRuntimeHarnessWithHost` are a supported v21 surface for downstream test suites ([#1250](https://github.com/git-stunts/git-warp/issues/1250), decided on [#1122](https://github.com/git-stunts/git-warp/issues/1122)). The contract is small on purpose:

- `createRuntimeHarness({ writer })` makes a new real-Git repository for each call and returns a frozen harness.
- `harness.at` is the path of that repository. `harness.runtime` is a `Runtime` open on it, opened with `writer`. A write that opens a `Warp` at `harness.at` is visible to `harness.runtime`.
- `harness.close()` closes the runtime first and then removes the repository. Concurrent calls get the same promise, and a call after a successful close resolves without doing anything again. The repository is removed even when the runtime close fails, and `close()` then rejects with that failure. After a failed close, the next call runs both steps again: a failed repository removal is retried, but `Runtime` does not retry a failed release of its resources, so the runtime step reports the same failure again.
- If the runtime does not open, for example because `writer` is not a valid writer identity, the harness removes the repository and rejects.
- `createRuntimeHarnessWithHost(options, host)` takes the repository and runtime capabilities from `host` (`createRepository`, `openRuntime`, `removeRepository`). It refuses missing options with `E_RUNTIME_HARNESS_OPTIONS`, and a missing or incomplete host with `E_RUNTIME_HARNESS_HOST`, before it makes a repository.

Everything else is implementation and can change without notice: where the repository is made, its Git configuration, and how the runtime is composed. `test/unit/testing/RuntimeHarness.contract.test.ts` pins each item above. `harness.runtime` is the legacy read `Runtime`; if [#1052](https://github.com/git-stunts/git-warp/issues/1052) removes `Runtime`, this contract changes with it, and the migration guide will say so.

WARP DRIVE, WARP-TTD, offline bundles, and other ecosystem products are not advertised as shipped git-warp surfaces until their implementations and conformance evidence exist.

## CLI Grammar

> **v21:** v21 removed the `write`, `fork` and `settle` commands and the `--strand` option ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). The CLI has no write command; write through `warp.as(writer).execute(intent)`. See the [CLI guide](../cli.md).

The CLI follows the same verbs and nouns:

```text
git warp observe
git warp receipt show
git warp doctor
git warp repair
git warp audit
git warp mcp
```

Each CLI invocation opens and closes local Runtime resources internally. CLI help does not teach sessions, Git adapters, OIDs, graph stores, or cache management for ordinary operations.

`--lane <name>` selects a worldline Lane.

Human output defaults to the shared Reading and Receipt renderers. `--json` emits one canonical envelope; streaming commands support `--jsonl` without renaming transport batches as pages.

## MCP Grammar

> **v21:** `warp_lane_describe`, `warp_intent_write`, `warp_settlement_preview` and `warp_settlement_apply` are removed ([#1054](https://github.com/git-stunts/git-warp/issues/1054)).

MCP exposes the same model through tools and resources rather than inventing a second ontology. The shipped capability families are:

```text
warp_observation_start
warp_observation_read
warp_observation_cancel
warp_receipt_get
warp_doctor
warp_repair
warp_audit
```

Lane-oriented MCP inputs use `lane`.

Observation tools exchange Observation identities, Readings, terminal state, and Receipt references. MCP cursors and batches are transport details. They do not introduce public nouns such as `ObservationPage` or `QueryResultPage`.

Wesley may generate domain-specific MCP tools and schemas from the same Observer and Intent definitions used by TypeScript SDKs. Generated descriptions must use this vocabulary.

## Vocabulary Conformance

The accepted vocabulary should become one generated contract shared by:

- TypeDoc summaries;
- CLI command descriptions;
- MCP tool and resource descriptions;
- Wesley-generated SDK documentation;
- glossary pages;
- schema descriptions;
- public error messages;
- API and documentation boundary tests.

The implementation should define the registry once in a deterministic Wesley or GraphQL source and generate downstream artifacts. Hand-maintained duplicate word lists are not the target architecture.

Public-surface lint should reject these legacy terms outside explicitly marked migration, substrate, or formal documentation:

```text
timeline
merge
graph store
generic event
OID
dry run
session
query result page
```

The gate must be AST- or schema-aware. It must not reject legitimate prose in migration tables, Git substrate diagnostics, quoted legacy API names, or formal explanations.

## Migration Direction

The superseded pre-checkpoint v19 facade has these dispositions:

| Transitional v19 symbol  | Canonical disposition                                            |
| ------------------------ | ---------------------------------------------------------------- |
| `openWarp()`             | `Runtime.open()`                                                 |
| `Warp` from `openWarp()` | `Runtime`. Today's root `Warp`, from `Warp.open`, is a new API   |
| `Timeline`               | `Lane`                                                           |
| `DraftTimeline`          | `Lane` with `kind: 'strand'` in v19/v20; removed in v21          |
| `timeline.read(reading)` | `lane.observe(observer)`                                         |
| root `reading` builders  | Wesley-generated `*.observers` or `/charts`                      |
| root `intent` builders   | Wesley-generated `*.intents`                                     |
| `previewJoin()`          | `Runtime.previewSettlement()` in v19/v20; removed in v21         |
| `join()`                 | `Runtime.settle(plan)` in v19/v20; removed in v21                |
| `/storage` constructors  | internal Runtime composition; testing injection under `/testing` |
| graph package proposals  | `/charts`                                                        |

The v18 graph-first API remains removed. This checkpoint does not revive `browser`, `legacy`, `openWarpGraph`, `WarpApp`, `WarpCore`, patch builders, or public Git adapters.

## Acceptance Gates

The checkpoint is implemented only when executable evidence proves all of the following:

1. Root runtime values are exactly the set that `test/unit/scripts/v19-public-api-boundary.test.ts` lists: `Runtime`, `Warp`, and the values a `Warp` write needs.
2. Ordinary open, close, lane, observe, and receipt workflows compile without importing Git, storage, graph, or formal nouns. In v21, writes go through `Warp.as(writer).execute(intent)` ([#1054](https://github.com/git-stunts/git-warp/issues/1054)).
3. A `Lane` is a read-only worldline handle: v21 removed its writes, staging, identity members, and strand kind.
4. Generated Intent and Observer values are validated domain objects.
5. `Lane.observe()` is synchronous and all demand paths share one execution.
6. Awaiting a Receipt drains without materializing Reading streams.
7. `Reading.value` is canonical across SDK, CLI JSON, MCP, fixtures, and serialized envelopes.
8. Outcome and support algebras cannot alias one another.
9. Settlement is removed from the v21 `Runtime`, which keeps only its read path for generated Observers until the rest of [#1052](https://github.com/git-stunts/git-warp/issues/1052) lands.
10. `/graph` is absent and `/charts` is tested as a derived-view surface.
11. CLI and MCP capability names conform to the same vocabulary.
12. Legacy vocabulary is rejected from public surfaces with explicit migration and substrate exceptions.

The executable mapping for these gates lives in `scripts/RunV19AcceptanceGates.ts`; CI and release preflight run the mapping without omissions.
