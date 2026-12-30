---
title: v21 Worldline Migration Guide
summary: Guides operators through migrating v20 repositories to v21 worldline dot-minting, immutable strand IDs, and updated sync authentication.
type: how-to
visibility: public
created: 2026-10-20T18:46:18-07:00
---

# v21 Worldline Migration Guide

v21 gives every strand an immutable id and every strand writer its own dots ([#1012](https://github.com/git-stunts/git-warp/issues/1012)). Lane history keeps its v20 encoding and is never rewritten. Strand history moves to a new layout. A v21 runtime refuses a v19 or v20 repository with `E_SUBSTRATE_MIGRATION_REQUIRED` until it has been migrated.

v21.0.0 has no supported repair for [duplicate dots](#duplicate-dots) and, like v19 and v20, no public [HTTP sync](#http-sync-authentication) route.

## Before you migrate

1. **Stop every git-warp v20 process on the repository.** v20.0.0 checks the substrate once per graph and caches the result, so a process that is already running keeps writing after the migration. The migration cannot stop it; it can only detect its writes (see [After you migrate](#after-you-migrate)).
2. **Back up the repository**, including `refs/warp/*`.
3. **Find ownerless strands.** A v19/v20 strand created without an owner cannot be converted without one. The migration lists them and changes nothing until you assign owners.

## Start from an older version

This package has one migration tool, `git-warp-v20-to-v21`. For an older repository, run the last published older tool first. Stop every writer and back up the repository before the first step.

| Your repository | Step 1 | Step 2 |
| --- | --- | --- |
| v19 or v20 | None | [Run the migration](#run-the-migration) |
| v16, v17 or v18 | `git-warp-v18-to-v19` of `@git-stunts/git-warp@20.0.0` | [Run the migration](#run-the-migration) |

**A graph with a strand of v16, v17 or v18 cannot go to v21.** No published tool converts such a strand. The first command then refuses the whole graph and changes nothing.

v21 gives the same nodes, properties, edges and content as the old version, with two differences:

- A node that was removed and added again does not get its earlier properties and content back. The old version shows them.
- v17 and v18 can ignore the removal of a node or an edge that another writer added. v21 applies the removal.

For v16, v17 or v18, run these two commands for each graph:

<!-- older-version-path -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 --repo ./team-repo --graph <graph-name>
npx git-warp-v20-to-v21 --repo ./team-repo --graph <graph-name>
```

- **Do not run `npm run upgrade` of an old version first.** The step from v16 to v17 is not necessary. It also does not start in an installed package: it needs the source of the package.
- **The first command asks for confirmation.** Add `--yes` to run it without a terminal. If you do not know the graph name, give any name: the command lists the graphs and stops.
- **Keep the recovery refs** that the first command reports until you have verified the result.
- The [guide of v20.0.0](https://github.com/git-stunts/git-warp/blob/v20.0.0/docs/migrations/v19/README.md#migrate-retained-v18-state-first) gives the disk space, the maintenance window and the recovery procedure for the first command.

The first command stops before it changes a ref in these cases:

- `legacy checkpoint commit … is outside rewritten writer history`: the v16-to-v17 upgrade wrote the checkpoint again. `unsupported graph ref blocks v18-to-v19 migration: refs/warp/<graph-name>/seek-cache`: v16 left a cache. Both refs hold only data that git-warp computes again from the writer history. Delete the ref that the message is about, then run the command again:

  <!-- older-version-derived-refs -->
  ```bash
  git -C ./team-repo update-ref -d refs/warp/<graph-name>/checkpoints/head
  git -C ./team-repo update-ref -d refs/warp/<graph-name>/seek-cache
  ```

- `retained ref requires a pre-v18 migration before v19: refs/warp/<graph-name>/strands/…`: v16, v17 and v18 stored a strand in a form that no published tool converts. Do not delete the strand if you need its data. Read that data with the version that wrote it.

## Run the migration

```bash
npx git-warp-v20-to-v21 --repo ./team-repo
```

Options:

- `--graph <name>`: migrate only this graph (repeatable). Default: every graph.
- `--assign-owner <strand>=<writer>`: owner for a legacy strand that records none.
- `--check`: report late legacy writes; change nothing.

It prints one JSON report per graph, and exits 1 if any graph is refused.

## What the migration does

For each graph:

- **Lane history stays as it is.** Lane writer keys stay bare and no lane commit is rewritten.
- **Allocation floors.** Each lane writer's highest used counter is computed from its whole chain and stored at `refs/warp/<graph>/allocation/<writer>`. A writer whose counter was reset by an earlier bug then mints above every counter it ever used.
- **Strands are converted.** Each legacy strand gets an immutable id: the sha256 of a genesis record naming its owner's creation occurrence and its first legacy descriptor commit. Its overlay chain is rewritten to `refs/warp/<graph>/strands/<strand-id>/writers/<owner>`, and its dots move from `<name>:<n>` to `@w.<owner>@s.<strand-id>:<n>`. A strand is still addressed by its old name.
- **References keep their meaning.** A legacy dot can name a lane writer's dot or a strand's dot. Each one is resolved from the history it came from. A remove tombstones every identity its legacy dot denoted in its view, so what was hidden stays hidden.
- **Provenance is mapped, not rewritten.** An allocated entity's subject is derived from its allocation dot, so those bytes stay unchanged. The migration records what each one denoted in the record at `refs/warp/<graph>/migrations/worldline`. In v21.0.0, no package entry point and no `git warp` command reads that mapping.
- **Damage is reported, not repaired.** Duplicate dots and the collateral deletions they caused are listed in the report. They never block the migration, and v21.0.0 has no supported repair for them (see [Duplicate dots](#duplicate-dots)).
- **The marker advances last.** The record at `refs/warp/<graph>/migrations/worldline` journals progress. An interrupted run leaves the graph on v20, and rerunning resumes it with the same strand ids.

A strand whose view cannot be read (a missing object, a support strand that could not be converted) is **blocked**: it stays on its legacy refs, is listed in the report, and is unavailable in v21. The rest of the graph migrates.

Legacy refs (`strands/<name>`, `strand-overlays/*`, `strand-braids/*`) are left in place. Keep them with your backup until you have verified the result, checked for late writes, and resolved any blocked strands or reported late strand writes.

## After you migrate

Run the check whenever a v20 process might still have been running:

```bash
npx git-warp-v20-to-v21 --repo ./team-repo --check
```

- **Late lane writes** stay readable, because the lane format is unchanged. Every lane commit beyond the recorded migration frontier is listed. Commits that reuse a counter at or below the recorded floor are flagged: that writer still mints from an unsafe seed. A v21 writer always mints above them.
- **Late strand writes** land on legacy strand refs, which v21 never reads. The check reports them; it does not replay them. The current public API has no write selector for a converted strand. Keep the legacy refs, backup and report, stop all v20 writers, and obtain an explicit reconciliation procedure before you remove legacy refs. Rerunning a completed migration returns `already-migrated`; it does not apply these late writes. The planned strand API in [#1053](https://github.com/git-stunts/git-warp/issues/1053) is not a recovery procedure for this data.

A fresh v20.0.0 open of a migrated graph is refused with `E_SUBSTRATE_VERSION_UNSUPPORTED`.

### Historical-evidence invariant and post-migration derived bases

The v20-to-v21 migration preserves authoritative lane history byte-for-byte ([#1015](https://github.com/git-stunts/git-warp/issues/1015), [#1132](https://github.com/git-stunts/git-warp/issues/1132)):

- **Unmigrated repositories stay refused.** Any v19 or v20 repository that has not crossed the v21 boundary fails closed at runtime with `E_SUBSTRATE_MIGRATION_REQUIRED`.
- **Lane commits and SHAs never change.** Migration never rewrites authoritative lane patch commits or moves lane writer commit SHAs.
- **Missing causal evidence stays `underdetermined`.** Historical v19 and v20 lane commits that did not record `observedFrontier` keep their original provenance; migration never fabricates causal history, and concurrent plurality reads over those commits preserve `causality: 'underdetermined'`.
- **Post-migration derived bases enforce `add-dot-ownership/1`.** After migration, checkpoints and cone bases are validated under the `add-dot-ownership/1` admission epoch (`E_DERIVED_BASIS_REBUILD_REQUIRED` on pre-epoch derived state) and rebuild portably via frontier-relative derivation and archive-first single-ref CAS promotion without native OS writer locks.

## Duplicate dots

v21.0.0 has no supported repair for duplicate dots. No package entry point and no `git warp` command repairs them ([#1154](https://github.com/git-stunts/git-warp/issues/1154)). A migrated lane keeps the interpretation that the migration preserved, and v21 refuses the writes that would extend the damage:

- **A remove of a shared dot is refused.** When the report lists a duplicate dot but no collateral deletion for the lane, a write that removes a node or an edge that carries the dot would also hide every other object that carries it. `warp.as(writer).execute()` rejects that write with error code `E_PATCH_REMOVE_SHARED_DOT`; it returns no receipt, and nothing is written. Writes that do not remove such an object are not affected.
- **A lane with a collateral deletion accepts no writes.** When the report lists a collateral deletion for the lane, its history already holds a remove of a shared dot. Every write to that lane returns an `UnpublishedWriteReceipt` with cause `cone_shared_dot` and the repair hint code `repair_duplicate_dot`. A retry gives the same result.
- **Reads keep the preserved interpretation.** `Lane.observe()` reads an object that the report lists as a collateral deletion as absent.
- **`repair.` writer ids are reserved.** A write as a writer whose id starts with `repair.` is refused with `E_WRITER_ID_RESERVED`.

## Writer frontier limits

v21.0.0 has two separate writer rules ([ruling 13](https://github.com/git-stunts/git-warp/issues/1253#issuecomment-7358022156)):

- **Newcomer admission: 4,096 writers.** A new writer ID on a frontier that already holds 4,096 writers gets an `UnpublishedWriteReceipt` with cause `writer-limit-reached`. Writers already in the frontier keep writing.
- **Frontier capacity: 4,194,304 encoded bytes.** A clone stores the frontier of its writer chains as one encoded blob, and this byte size is the binding limit. Writer-chain counts are examples only: with SHA-1 object IDs about 36,800 to 72,300 chains fit, and with SHA-256 about 30,400 to 51,100, as writer IDs run from 64 to 9 characters. When the frontier is larger, every write is refused explicitly and publishes nothing. For a writer ID already in the frontier, `warp.as(writer).execute()` returns an `UnpublishedWriteReceipt` with cause `retention-refused-frontier-limit` and the repair hint code `frontier_limit_reached`. Such a frontier always holds more than 4,096 writers, so a new writer ID is refused earlier, with `writer-limit-reached`. Existing history is kept, the frontier is never truncated, and no writer is silently omitted. v21.0.0 has no supported recovery: no git-warp command reduces the frontier, and no option raises the limit. Keep the total number of writer IDs across all clones of a graph well below the limit.

## Concurrent writes and the unpack limit

When the repository or user Git configuration lowers `fastimport.unpackLimit` or `transfer.unpackLimit`, two writes that create the same new frontier anchors at the same time can race, and one of them can fail with an error ([#1252](https://github.com/git-stunts/git-warp/issues/1252), [ruling 14](https://github.com/git-stunts/git-warp/issues/1253#issuecomment-7358022156)). The losing write fails before it publishes, and no corruption is reported. v21.0.0 does not report this failure as a typed retryable refusal and does not recover from it automatically. Do not treat every error from a write as retryable. At Git's default unpack limit of 100, Git stores these anchors as loose objects, and both writes succeed. The fix is planned for v21.1.0.

## Downgrade and revert support

v21.0.0 Coordinates are backed by frontier anchors ([PR #1205](https://github.com/git-stunts/git-warp/pull/1205)). For this representation the project chose a forward-fix-only support policy ([ruling 15](https://github.com/git-stunts/git-warp/issues/1253#issuecomment-7358022156)): later fixes must keep the ability to interpret anchor-backed Coordinates with their original meaning. A source revert that strands anchor-backed Coordinates is not supported. A downgrade to a release without this representation needs reader compatibility retained in that release, or a separately validated migration; v21.0.0 ships no downgrade tool. This is a support policy chosen for this representation, not a claim that persisted formats cannot be reverted.

## API changes

v21 removes the v20 write, strand and settlement capabilities of `Runtime` and `Lane` ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). Open a `Warp` for the graph. Choose a writer for writes and an observer and purpose for reads. A fresh reader can reopen the same graph after the writer closes and read the committed property through an observer-bound Optic. The root package no longer exports the `ObservationReceipt` type name. For an observer-bound Optic read, use `OpticReceipt`. For a read that still goes through `Lane.observe()`, use the root type `Receipt`, which names the same receipt, or let TypeScript infer it. `Runtime.open()`, `runtime.lane()` and `Lane.observe()` stay until the last pull request of [#1052](https://github.com/git-stunts/git-warp/issues/1052) removes them.

See the [Optic reads guide](https://github.com/git-stunts/git-warp/blob/3e377f69948d278cd571a4c507895a95c0a0cab3/docs/topics/optic-reads.md#read-a-property-through-warp) for an observer-bound read and its terminal receipt.

| v20 | v21 |
| --- | --- |
| `lane.write(intent)` | `warp.as(writer).execute(intent)` |
| `lane.stageContent(text)` | `warp.as(writer).stage(text)` (text only) |
| `lane.name` | The graph name you pass to `WarpAddress.of(storage, graphName)` |
| `Lane.observe()` for a property | `Optic(warp.forObserver(observer)).forPurpose(purpose).node(subject).prop(key).read()` |
| `lane.writer`, `runtime.writer` | The writer identity you pass to `warp.as(writer)` |
| `lane.kind`, `lane.descriptor`, `lane.reference` | Removed; no direct replacement |
| `Runtime.fork`, `Runtime.strand` | Removed; #1053 adds Coordinate-derived strands |
| `Runtime.previewSettlement`, `Runtime.settle` | Removed; #1053 adds strand settlement |
| `AuthoredWriteReceipt` | `WriteReceipt` |
| v20 `WriteReceipt`, `AdmissionOutcome`, `EntityOccurrence` | `RetainedWriteReceipt` and its siblings, `WriteAdmission`, `WriteOccurrence` |
| `SettlementPreview`, `SettlementPlan`, `SettlementReceipt`, `Runtime*Options` but `RuntimeOpenOptions` | Removed |
| `LaneDescriptor`, `LaneKind`, `LaneReference`, `CoordinateReference`, `ContentInput` | Removed |
| `git warp write`, `fork`, `settle`, `--strand` | Removed; write through `Warp` |
| MCP `warp_lane_describe`, `warp_intent_write`, `warp_settlement_*` | Removed |
| `inspectReceipt` on a write or join receipt | Refused with `E_RECEIPT_INSPECTION_UNSUPPORTED`; see below |

### Optic read receipts

An Optic read settles to one receipt class per terminal status ([#1052](https://github.com/git-stunts/git-warp/issues/1052)). Code that compared `receipt.status` with a string, or constructed an `OpticReceipt`, changes as follows:

| Before | After |
| --- | --- |
| `receipt.status === 'completed'` | `receipt instanceof CompletedObservationReceipt` |
| `receipt.status === 'cancelled'` | `receipt instanceof CancelledObservationReceipt` |
| `receipt.status === 'refused'` | `receipt instanceof RefusedObservationReceipt` |
| `receipt.status === 'failed'` | `receipt instanceof FailedObservationReceipt` |
| `receipt.status === 'budget-exhausted'` | `receipt instanceof BudgetExhaustedObservationReceipt` |
| `receipt.repairHints` on any receipt | `repairHints` on a `FailedObservationReceipt` only |
| `new OpticReceipt({ status, ... })` | Construct a subclass, such as `new CompletedObservationReceipt({ ... })`. `OpticReceipt` is abstract in TypeScript; plain JavaScript can still call it, but the result has no `status` and is not frozen. A read makes its own receipt. |

`status` stays on each receipt as a display name.

An `OpticObservation` yields answers according to the question. Use `instanceof` when one handler consumes different questions.

| Question | Answer |
| --- | --- |
| Node or property | `OpticReading` |
| Edge | `OpticEdgeReading` |
| Node or edge content | `OpticContentReading` |
| Paged entity inventory (`entities()`) | `EntityAdmission` |
| Structural observer fold | `FoldReading` |

To retain a read, call `withCoordinate()` before `read()`. Check the terminal receipt before using its coordinate. For a paged question, follow the continuation until the final page.

A `WarpAccessPort` that reads `request.subject` must handle a null subject. An edge question names its edge in `request.edge`. An entity inventory or structural fold requests graph-wide access and names no individual subject.

### Single-intent size ceiling

A write of one intent now obeys the 16 MiB canonical descriptor ceiling that atomic intent arrays already had ([#1322](https://github.com/git-stunts/git-warp/issues/1322)). A larger intent is refused with `E_INTENT_SEQUENCE_SIZE`, also when the write grant allows more bytes. Store large values as [content](https://github.com/git-stunts/git-warp/blob/f7935c4b4714ae8e661f715faa3ece30c68f1a7b/docs/topics/content-and-cas.md#content-attachments) instead.

### Write attempt recovery

v20 has no write attempt journal, so a v20 caller has nothing to migrate. These notes are for code written against pre-release builds of `main` ([#1074](https://github.com/git-stunts/git-warp/issues/1074)).

- `warp.as(writer).reconcile(attempt)` no longer answers only once. A final answer comes back the same on every ask, also after you reopen `Warp`, until retention evicts it: when the later final outcomes of the graph in the same clone reach 4,096, or need more than 256 MiB together, whichever comes first. Large records can evict an answer after about 51 later outcomes. Code that treated `null` after a final answer as "already answered" must keep the receipt it got instead.
- `warp.as(writer).attempts()` is new. It lists the writer's unresolved attempts, then its final outcomes in finalization order, or returns `WarpAccessDenied`.
- Attempt records now use layout 3, and final outcomes are kept under `refs/warp-local/<graph>/write-outcomes`. This build reads layout 2 records as unresolved attempts. An earlier pre-release build refuses a layout 3 record with `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED`, so do not go back to such a build while attempt records exist.
- A write whose finalized record could be over 5 MiB is now refused before anything is saved or published: `execute` returns `UnpublishedWriteReceipt` with cause `write-outcome-too-large`. Split such a write into smaller writes. Earlier pre-release builds published such a write and then could not keep its final outcome.
- `reconcile` now checks a kept final outcome against custody and the writer chain before it answers. It answers `IndeterminateWriteReceipt` while they cannot be read, and rejects with `E_WRITE_OUTCOME_EVIDENCE_MISMATCH` when they contradict the kept outcome. It also checks the recorded reason or cause. Treat a mismatch as an unknown outcome: do not submit the intent again until a read of the graph shows that its effect is absent.
- `reconcile` and the sweep no longer settle custody with a commit that a saved record names until the writer chain shows that it is the attempt's own commit. A record that names another commit answers `IndeterminateWriteReceipt` and stays.
- A settlement conflict is no longer a final outcome. When custody already holds a different core for an attempt, `execute`, `reconcile` and the sweep answer `IndeterminateWriteReceipt`, which names the commit that the writer chain verified, and keep the attempt record. Every later `reconcile`, sweep and reopened Warp gives that same answer while custody holds the other core. Known limit: such an attempt never gets a final answer, because this build cannot tell an honest conflict from an altered record. A record that does not match the core custody retained, and that names no commit the writer chain verifies, still rejects with `E_WRITE_CORE_MISMATCH`. Earlier pre-release builds answered a final `UnretainedWriteReceipt` with retention `settlement-conflict` and the races of the record. This build answers such a kept outcome as indeterminate, or rejects it with `E_WRITE_OUTCOME_EVIDENCE_MISMATCH` when custody contradicts it.
- A revocation cause is kept whole. Earlier pre-release builds replaced a revocation cause over 1,024 bytes with `access-revoked`.
- The outcome ledger `refs/warp-local/<graph>/write-outcomes` holds a new tree layout (`layout.1`). This build cannot read a ledger in the layout that earlier pre-release builds wrote: it names no layout, so `reconcile` rejects with `E_ADAPTER_VALIDATION`.

[How long `reconcile` keeps an answer](https://github.com/git-stunts/git-warp/blob/f8f85be957a75f3e6767426b26bd7526a8e36a48/docs/operations/README.md#how-long-reconcile-keeps-an-answer) in the operations guide gives the retention rule and the byte budget.

### Inspection boundary

In v21, `inspectReceipt` from `@git-stunts/git-warp/diagnostics` inspects read receipts only ([#1251](https://github.com/git-stunts/git-warp/issues/1251)). It returns the read's lane, writer, outcome and checkpoint identity (`substrate.identity`), and the Git object IDs that identity names.

- It accepts a receipt that a runtime read issued in the same process. Provenance is not stored with a receipt. A value that is not a `ReadReceipt` instance, such as a plain-object copy (`{ ...receipt }`) or a decoded JSON receipt, is refused with `E_RECEIPT_INSPECTION_UNSUPPORTED`. A `ReadReceipt` instance that no runtime issued in this process is refused with `E_RECEIPT_PROVENANCE_UNAVAILABLE`.
- It refuses a write or join receipt with `E_RECEIPT_INSPECTION_UNSUPPORTED`. The `write` and `join` variants of `ReceiptInspection` and `ReceiptSubstrateInspection` are removed. v20 returned write receipts from `Lane.write`, which v21 removes. No public v20 or v21 call returns a join receipt.
- A `WriteReceipt` from `warp.as(writer).execute()` has no inspection. Its variant (`RetainedWriteReceipt` and its siblings) carries what the write established.
- `IndeterminateWriteReceipt` has a new field, `publication` ([#1074](https://github.com/git-stunts/git-warp/issues/1074)). It is a `WritePublication` when the writer chain shows the attempt's own commit, but custody's settlement cannot be read now: the write published, and its retention is not known. Otherwise it is `null`. The receipt still has no `outcome` and no races, and it is not a final answer: call `warp.as(writer).reconcile(attempt)` again. Code that copies receipt fields, or that tests receipts for deep equality, must include the new field.
- To read a saved receipt file, use `git warp receipt show --input <path>`. It does not use `/diagnostics`, and this change does not affect it.

`Warp.open` takes a `WarpAccessPort` that you implement. This example is executed by `test/integration/application/V21MigrationExample.integration.test.ts`:

<!-- v21-migration-example -->
```ts
import {
  GitStorage, RetainedWriteReceipt, Runtime, Warp, WarpAccessPort, WarpAddress, WarpWriteGrant,
} from '@git-stunts/git-warp';
import type { WarpWriteRequest } from '@git-stunts/git-warp';
import { createEntityAdmissionInventoryObserver, intent } from '@git-stunts/git-warp/advanced';

class LocalAccess extends WarpAccessPort {
  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({
      authority: `local:${request.writer}`,
      budget: { records: 256, bytes: 1_048_576, work: 10_000 },
    }));
  }
}

export async function addAndListTodos(at: string): Promise<string[]> {
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(at), 'todos'), new LocalAccess());
  try {
    const receipt = await warp.as('alice').execute(
      intent.entity.addAuto({ namespace: 'todo', properties: { title: 'buy milk' } }),
    );
    if (!(receipt instanceof RetainedWriteReceipt)) {
      throw new Error(`write not retained: ${receipt.constructor.name}`);
    }
  } finally {
    await warp.close();
  }
  const runtime = await Runtime.open({ at, writer: 'reader' });
  try {
    const lane = await runtime.lane('todos');
    const subjects: string[] = [];
    for await (const reading of lane.observe(createEntityAdmissionInventoryObserver('todos'))) {
      subjects.push(reading.value.representation.subject);
    }
    return subjects;
  } finally {
    await runtime.close();
  }
}
```

## Empty observer and watch patterns

v21 refuses the empty string as a pattern, alone or inside an array ([#1404](https://github.com/git-stunts/git-warp/issues/1404)). This applies to `StructuralObserver.fold()`, and to `observer()`, `translationCost()` and `watch()` on the runtime host. Empty arrays stay refused. No node can have an empty ID, so an empty pattern never matched anything: remove it, or remove the call if it was the only pattern.

## Testing harness

`@git-stunts/git-warp/testing` keeps `createRuntimeHarness` and `createRuntimeHarnessWithHost` in v21. Test suites can rely on this: each harness has its own real-Git repository at `harness.at`; `harness.runtime` is a `Runtime` open on it; `harness.close()` closes the runtime and then removes the repository; and a runtime that does not open leaves no repository behind. The repository location and its Git configuration are not part of the contract ([#1250](https://github.com/git-stunts/git-warp/issues/1250)). Writes in a test go through `Warp`, as in the example above, opened at `harness.at`.

## HTTP sync authentication

v21.0.0 has no public HTTP sync client or server. No package entry point exports one, and the `git warp` CLI has no sync command. v19 and v20 had none either. Clones exchange WARP history through Git ref and object transfer, as [Sync WARP refs](https://github.com/git-stunts/git-warp/blob/dd75d0d5f348b7810363c7fc77c4594cfee9b2d1/docs/topics/sync.md) describes.

Inside the package, HTTP sync now authenticates with signature v3 and refuses signature v2 in every mode. The [sync authentication model](https://github.com/git-stunts/git-warp/blob/dd75d0d5f348b7810363c7fc77c4594cfee9b2d1/.github/SECURITY.md#sync-authentication-shield) describes that protocol.
