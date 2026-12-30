---
title: v19 Public API Migration Guide
summary: Guides operators and application developers through upgrading to the v19 public grammar, migrating retained v18 state, and upgrading v19 to v20.
type: how-to
visibility: public
created: 2026-07-04T09:26:44-07:00
---

# v19 Public API Migration Guide

> **Status:** The public grammar shipped in `v19.0.0`. The retained-state migration described below requires `v19.0.2` or later within v19; use the pinned published `v20.0.0` package and do not use the `v19.0.0` migrator on an authoritative repository. The generic constructors and executable generated-SDK reference shipped in v19.0.2; each application still owns the renderer that assigns domain meaning.

v19 replaces the transitional storage- and timeline-shaped facade with one application grammar:

```text
Write intents. Observe lanes. Keep receipts.
```

_Listing 1. The v19 application grammar in three sentences._

## Upgrade v19 to v20

These instructions apply to `v20.0.0`. The `v19.1.0` package does not provide the restored attachments or the new interpretation described here. The v18-to-v19 migration below remains a separate retained-history rewrite.

The v20 interpretation keeps observed-remove membership and adds immediate node-wide LWW property clears. A removal carrying observed addition dots advances the clear by deterministic EventId maximum. Properties strictly below the clear stay hidden even when concurrent membership survives; later-ordered properties remain eligible. Empty observed-dot removals establish no clear.

Upgrade every reader and writer together. Stop the fleet, preserve an independent backup and historical hashes/receipts with their interpreter identity, deploy the same reviewed v20 package, and regenerate derived materializations/checkpoints from immutable patches. Verify bounded reads, a write and its Receipt, restart and backup before resuming operation. Old clients are not fenced: they can replay the same Git patches under old semantics. Do not relabel old receipts as v20 evidence.

Full state now uses `full-v7`, materialization descriptors schema 7, and lifecycle shards/receipts schema 2. Older descriptors miss or require replay; direct `full-v6` decoding refuses. Legacy `full-v5` decoding supplies no missing lifecycle evidence. A bounded read without required witnesses refuses rather than materializing the whole graph. Public receipts identify `observed-remove/node-lww-clear`.

New inline binary property values have a 64 KiB aggregate nested-byte budget; eager internal artifact decoders refuse above 64 MiB, with a 16 MiB checkpoint optic shard ceiling. Atomic arrays admit at most 50,000 Intents and lowered operations, with a 16 MiB canonical descriptor checked before encoding. These separate refusal budgets do not cap streaming attachments, truncate historical property reads or bound allocations already made by a producer. Prefer the [attachment API](#attachment-api-restoration-v20) for larger application bytes.

Membership compaction retires no evidence. Property GC may reclaim dominated payloads while retaining lifecycle witnesses; automatic GC stays disabled by default and establishes no constant bound on total metadata or historical Git. New patches classify entity-admission boundaries, but old ambiguous unmarked patches cannot earn an inventory completeness certificate without explicit classification; this release does not invent their missing boundaries.

See the [operator upgrade procedure](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/operations/README.md#upgrade-v19-to-v20) for coordinated deployment and bounded-basis repair.

## Migrate Retained v18 State First

v19 does not read or append to an unmarked v18 retained substrate. Opening a non-empty lane before migration fails with `E_SUBSTRATE_MIGRATION_REQUIRED`; it does not write a v19 commit onto the v18 writer chain. That code requires a v18 patch commit at a writer head; a Lane with current writer chains but no marker reports `E_SUBSTRATE_MARKER_MISSING` instead; the repository's Troubleshooting topic explains its recovery.

Stop every process that can write to the repository, make a normal repository backup, and identify the graph name used by the application. Graph names are not fixed: one Git repository may contain several independent WARP graphs.

<!-- v18-to-v19-cli: note graph-names -->
To learn the graph names, run the `--dry-run` form below with any name. If the repository does not hold that name, the command stops with `Graph not found` and lists every graph. If the repository holds that name, the command shows the selected graph and waits for you to confirm a rehearsal; without a terminal it lists every graph and stops. A `--dry-run` run cannot change authoritative refs.

<!-- v18-to-v19-cli: example dry-run literal -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
  --repo /path/to/repository \
  --graph <graph-name> \
  --dry-run
```

_Listing 2. A rehearsal of one graph with the pinned migrator. It cannot change authoritative refs._

When you know the graph name, run the migration once:

<!-- v18-to-v19-cli: example promote literal -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
  --repo /path/to/repository \
  --graph <graph-name>
```

_Listing 3. The migration of one graph, which promotes the result after you confirm._

The command first discovers every graph namespace in the repository. If the requested name does not exist, it stops with `Graph not found` and lists each graph it did find, its version posture, writer count, and ref count.

In an interactive terminal, a framed summary asks for confirmation before the inventory begins. After confirmation, the command completes the migration in one pass. It reports the current phase, writer, item count, and progress bar. Use `--yes` for non-interactive automation and `--json` for a machine-readable final report. Before confirmation, the summary also reports current Git object storage, the scratch path, free space on the scratch and source Git volumes, and whether scratch free space meets the operating budget.

<!-- v18-to-v19-cli: note yes-promotes -->
`--yes` skips the confirmation. With `--yes` and without `--dry-run`, the command migrates and promotes the named graph without asking. Use that form only after the backup, with every writer stopped.

### Command reference

<!-- v18-to-v19-cli: note published-package -->
The help text and the command output that the git-warp guides quote come from the migrator source in the git-warp repository. The repository's test suite runs that source and compares its output with each quoted block. That source is not in a published package: v21 no longer ships the tool. The examples pin the published `@git-stunts/git-warp@20.0.0` package, which carries an older migrator. The migrator source at tag `v20.0.0` differs from the quoted blocks in two ways. `--help` prints an older, shorter text. The command does not check the `--repo` path before it starts Git, so a wrong path fails with a Git process-spawn error or a Git diagnostic, not with `Repository not found`.

`--help` prints the complete flag list and the default behavior:

<!-- v18-to-v19-cli: help -->
```text
Usage: git-warp-v18-to-v19 --repo <path> --graph <graph-name> [options]

Options:
  --repo <path>             Git repository that holds the graph (required).
  --graph <graph-name>      Discovered graph name to migrate (required).
  --dry-run                 Rehearse fully, then discard the verified scratch repo.
  --yes                     Skip the interactive confirmation for automation.
  --apply                   Compatibility alias for the default promotion mode.
  --json                    Print the machine-readable report.
  --recovery-id <token>     Stable recovery-ref suffix for operator tracking.
  --scratch-root <path>     Place disposable repositories on this volume.
  -h, --help                Show this help.

The default is one pass: discover, confirm, rehearse, promote, and verify.
Discovery finds every graph. The command lists them, and whether each is
current or needs an upgrade, when --graph names no graph, with --yes, and
when it has no terminal.
Without --yes, the command requires an interactive terminal and asks for
confirmation before inventory. With --yes and without --dry-run, it
migrates and promotes the named graph without asking.
Authoritative refs change only in the final compare-and-swap transaction,
after the scratch proof succeeds. If the promoted graph then fails
verification, a second guarded transaction rolls those refs back.
A separate --dry-run is intentionally disposable and cannot be reused.
For encrypted stores, set GIT_WARP_MIGRATION_PASSPHRASE in the environment.
```

_Listing 4. The migrator's help text: its flags and its default behavior._

### What the command reports

Each transcript below is the output of the migrator source in this repository; the note under [Command reference](#command-reference) says how the pinned package differs. The transcripts show the bare command name; run it through the pinned `npm exec` form shown above. Every transcript uses a `--dry-run` form, which cannot change authoritative refs, and the normal command reports the same refusals. Paths and graph names are replaced by the same placeholders as the examples above. Errors are written to standard error and exit with status 1.

A `--repo` path that does not exist, or that Git does not recognize as a repository, stops before discovery:

<!-- v18-to-v19-cli: outcome repository-not-found -->
```console
$ git-warp-v18-to-v19 --repo /path/to/repository --graph <graph-name> --dry-run
git-warp-v18-to-v19: Repository not found: /path/to/repository does not exist
```

_Listing 5. The refusal when the repository path does not exist._

A repository without any git-warp graph has nothing to migrate:

<!-- v18-to-v19-cli: outcome empty-repository -->
```console
$ git-warp-v18-to-v19 --repo /path/to/repository --graph <graph-name> --dry-run
git-warp-v18-to-v19: Graph not found: <graph-name>
Graphs found: none
```

_Listing 6. The refusal when the repository holds no graph._

A name that the repository does not hold stops before migration work and lists every graph that discovery found. In this transcript the repository holds a v18 graph named `orders` and a current graph named `team-notes`; your repository reports its own names. Use one of the listed names in the command that you mean to run:

<!-- v18-to-v19-cli: outcome graph-not-found -->
```console
$ git-warp-v18-to-v19 --repo /path/to/repository --graph <graph-name> --dry-run
git-warp-v18-to-v19: Graph not found: <graph-name>
Graphs found:
  - orders — upgrade required (legacy unmarked substrate); 1 writer; 1 ref
  - team-notes — v19 current; 0 writers; 1 ref
```

_Listing 7. The refusal for an unknown graph name, with the list of the graphs that exist._

Without `--yes`, the command needs a terminal for the confirmation. When it has none, for example in a pipeline, it lists every graph and stops before inventory. In this transcript `<graph-name>` is `orders` in the same repository. The last line names `--yes`: added to this `--dry-run` form, it runs the rehearsal unattended; without `--dry-run`, it promotes without asking:

<!-- v18-to-v19-cli: outcome no-terminal -->
```console
$ git-warp-v18-to-v19 --repo /path/to/repository --graph <graph-name> --dry-run
Graphs found:
  - orders — upgrade required (legacy unmarked substrate); 1 writer; 1 ref
  - team-notes — v19 current; 0 writers; 1 ref
git-warp-v18-to-v19: confirmation requires an interactive terminal; inspect the graph list and rerun with --yes
```

_Listing 8. The graph list and the refusal when there is no terminal for the confirmation._

<!-- v18-to-v19-cli: note cancelled -->
If you cancel at the confirmation, the command prints `v18-to-v19 migration cancelled; no refs changed` on standard output and exits with status 0.

A graph that already carries the current substrate marker needs no upgrade. The command verifies it through a disposable append and bounded reading, changes no refs, and prints this report on standard output with status 0. `writers: 0` and `scratch verified: no` are normal for this status: the command does not inventory the writers of a current graph and builds no scratch repository for it. They do not mean that writers were lost. The rerun in step 7 of the checklist below reports the same status:

<!-- v18-to-v19-cli: outcome already-current -->
```console
$ git-warp-v18-to-v19 --repo /path/to/repository --graph <graph-name> --dry-run --yes
git-warp v18-to-v19 migration completed successfully
status: already-current
repository: /path/to/repository
graph: <graph-name>
writers: 0
scratch verified: no
authoritative refs changed: no
```

_Listing 9. The report for a graph that is already current._

### Maintenance-window checklist

Prepare the v19 application before this window. Do not let either a v18 or v19 application open the authoritative repository while the retained substrate is being migrated.

1. Stop and disable every process that can write to any graph in the repository.
2. Create an independent mirror backup. `--no-hardlinks` matters for a local source: it prevents the backup and source from sharing loose-object files.

   ```bash
   REPOSITORY=/path/to/repository
   BACKUP=/path/to/git-warp-backup.git

   git clone --mirror --no-hardlinks "$REPOSITORY" "$BACKUP"
   git -C "$BACKUP" fsck --full
   ```

   _Listing 10. An independent mirror backup and its integrity check._

3. Record the selected graph's starting refs somewhere outside the repository. Use the graph name that the application uses. If you do not know it, list the names first, as [Migrate Retained v18 State First](#migrate-retained-v18-state-first) describes. An empty snapshot file means that the repository holds no graph with that name.

   ```bash
   GRAPH_NAME='<graph-name>'
   REF_SNAPSHOT=/path/to/warp-refs.before.txt

   git -C "$REPOSITORY" for-each-ref \
     --format='%(refname) %(objectname)' \
     "refs/warp/${GRAPH_NAME}/" > "$REF_SNAPSHOT"
   ```

   _Listing 11. A snapshot of the starting refs of one graph, written to a file outside the repository._

4. Choose a scratch volume with at least the displayed operating budget. Pass `--scratch-root <path>` when the system temporary volume is not suitable.
5. Run the normal command without `--dry-run` and with the same graph name, inspect the selected graph and the capacity summary, and confirm once.
6. Save the final report and its recovery-ref prefix. A successful report says `migrated` and `scratch verified: yes`.
7. Rerun with `--yes --json`. It must verify the promoted repository and report `already-current`; it must not move the promoted refs.
8. Start only the already-tested v19 application. Verify a bounded read, one application write, its Receipt, restart behavior, and the next backup.
9. Keep the recovery refs until those checks and the application's retention policy have been independently reviewed. Do not run Git garbage collection as part of the cutover.

### What the command does

Discovery, preflight, inventory, scratch translation, and scratch verification do not change the source graph. After that proof, the source object database receives verified objects under temporary private import refs. **Authoritative WARP refs remain unchanged until the final compare-and-swap transaction.**

```mermaid
flowchart LR
  source["Source repository<br/>authoritative refs"]
  inventory["Inventory<br/>refs + writer commits"]
  scratch["Scratch repository<br/>translated objects"]
  verify["Scratch verification<br/>reopen + append + read"]
  compare["Recheck source heads"]
  import["Private import refs<br/>verified objects"]
  promote["Atomic ref transaction"]
  recovery["Recovery refs<br/>old objects retained"]

  source --> inventory
  inventory --> scratch
  scratch --> verify
  verify --> compare
  compare -->|all OIDs unchanged| import
  import --> promote
  compare -->|any OID changed| abort["Abort without cutover"]
  promote --> source
  promote --> recovery
```

_Figure 1. The path from the source refs through the scratch proof to the atomic promotion. A source ref that moved stops the cutover._

At the Git level, migration does not edit commits in place. Git objects are immutable:

1. It inventories refs below `refs/warp/<graph>/` and walks every writer commit from its ref toward its root.
2. It creates new blobs and trees for v19 git-cas asset handles.
3. It writes a new commit chain. Preserved author, committer, timestamp, tree, and message bytes can still produce a different commit OID because a translated commit names a different parent OID.
4. It builds a bounded v19 checkpoint and substrate marker in the scratch repository.
5. It proves that the scratch graph can reopen, accept a disposable append, return a bounded public reading, and produce a valid receipt.
6. It re-inventories the source refs and aborts if anything changed during the scratch proof.
7. It fetches verified scratch objects under temporary `refs/warp-migration-import/v18-to-v19/` refs in the source repository.
8. One `git update-ref --stdin` transaction compares every original ref with its inventoried OID, archives the original refs, and promotes the verified refs. If any expected OID moved, the transaction fails as a unit.
9. It deletes the temporary private import refs. Imported objects may remain physically present, but no import ref remains part of the repository's public or recovery topology.
10. It verifies the promoted graph. If that proof fails, another guarded ref transaction restores the original authoritative refs while retaining recovery refs for diagnosis.

After finalization, the temporary private import refs are deleted whether the promotion succeeds or fails.

Current v18 audit, intent, strand, overlay, braid, and trust publication refs are carried through unchanged and included in the compare-and-swap inventory. If one of those refs still targets a retired pre-v18 blob or tree shape, the command fails before scratch work. Run the older one-shot migration first; production v19 contains no fallback reader for that substrate.

The old refs and blob-backed state-cache payload roots remain reachable below:

```text
refs/warp/<graph>/recovery/v18-to-v19/<run-id>/
```

_Listing 12. The ref prefix that keeps the old graph reachable after one migration run._

Keep those recovery refs until application reads, writes, and backups have been independently confirmed. They are deliberately additive: migration does not immediately reclaim old objects.

### Time, memory, and disk

Migration time scales mainly with writer-commit count, retained checkpoint size, and Git process overhead. The command may look idle while Git is writing or packing objects; follow the phase and progress display instead of the size of the source repository alone.

The scratch and disposable verification repositories default to the operating system's temporary volume. Use `--scratch-root <path>` to place all of them on a volume with more space.

The preflight operating budget is the greater of:

```text
4 × current Git object-storage bytes

current Git object-storage bytes
  + current object count × scratch-filesystem allocation block size
```

_Listing 13. The two terms of the scratch-space budget. The preflight uses the greater one._

The second term matters because migration writes many small loose objects. A packed source object may occupy only a few bytes in a pack delta, while its replacement still consumes at least one filesystem allocation block before later Git maintenance packs it.

The preflight deliberately counts the complete object database, even when only one of several graph namespaces is selected: shared and blob-indirected objects cannot always be attributed reliably to one graph before inventory. That makes the estimate conservative for multi-graph repositories.

In the 11,708-commit Think rehearsal, the source object database was about 78.5 MiB across 172,644 objects. A naive 2× estimate reported only 157 MiB, but scratch exceeded 300 MiB while the new objects were loose. The count-and-allocation formula recommends about 753 MiB on a 4 KiB-block filesystem.

The budget is an operating minimum, not a mathematical upper bound. Object reuse, pack layout, retained checkpoint state, and repository-local Git configuration all affect the result.

The source repository can also grow because recovery refs keep the old graph reachable while the promoted graph becomes authoritative. Do not expect the source repository to shrink during migration. A later, separately approved retention and garbage-collection decision is what can make old objects collectable.

Production v19 public reads are bounded and do not decode a full graph state. The one-shot migration has one explicit legacy bridge: it may decode a monolithic v18 checkpoint, with a 64 MiB encoded-byte ceiling plus depth and item limits, to seed bounded v19 indexes. Repositories without a usable checkpoint fall back to replaying the complete writer history.

### Rehearse only when you mean to

The normal command performs the scratch proof and promotion in one invocation. Use `--dry-run` only when you explicitly want a rehearsal whose result will be discarded:

<!-- v18-to-v19-cli: example dry-run literal -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
  --repo /path/to/repository \
  --graph <graph-name> \
  --dry-run
```

_Listing 14. A rehearsal whose verified result is discarded._

Because the scratch repository is intentionally deleted, a later normal run must repeat the work. `--apply` remains accepted as a compatibility alias for the normal one-pass behavior; it is no longer required.

For an encrypted v18 substrate, provide the passphrase through `GIT_WARP_MIGRATION_PASSPHRASE`; never place it in command-line arguments or the migration report.

The command is idempotent. Once the exact v19 substrate marker exists, reruns verify the current repository and report `already-current`.

## Breaking Boundary

The package root has exactly one runtime value:

```typescript
import { Runtime } from '@git-stunts/git-warp';
```

_Listing 15. The import of `Runtime`, the only runtime value of the package root._

The following root values are removed:

- `openWarp`
- `intent`
- `reading`

The following transitional root types are also removed:

- `Warp`
- `Timeline`
- `TimelineView`
- `DraftTimeline`
- `ReadingResult`
- `ReadReceipt`
- `JoinResult`
- `JoinReceipt`
- `WarpStorage`

They do not remain beside the v19 vocabulary. Source files supporting the transition may still exist inside the repository, but package consumers cannot import them through the package export map.

## Runtime Composition

Before:

```typescript
import { openWarp } from '@git-stunts/git-warp';
import { GitStorage } from '@git-stunts/git-warp/storage';

const storage = await GitStorage.open({ cwd: '.' });
const warp = await openWarp({ storage, writer: 'agent-1' });
const events = await warp.timeline('events');
```

_Listing 16. The retired composition: the application opens storage and then a timeline._

After:

```typescript
import { Runtime } from '@git-stunts/git-warp';

const runtime = await Runtime.open({
  at: '.',
  writer: 'agent-1',
});
const events = await runtime.lane('events');
```

_Listing 17. The v19 composition: `Runtime.open()` and one Lane._

`Runtime.open()` owns production history, artifact, git-cas, and local Git composition. Application code does not construct those dependencies.

`Runtime.close()` releases local resources only. It does not delete lanes, rewrite history, revoke receipts, or change retention policy. Closing is idempotent, waits for already-started local operations to reach their defined terminal state, and rejects new work.

## Generated Domain SDKs

A generated "user" is an application-facing domain SDK module. It is not a human account, login, authorization record, WARP writer, or Git identity. The example module is named `users` because its application domain manages user roles; another application might generate `orders`, `devices`, or `deployments`.

Generic root builders are gone. Application code imports its generated domain module:

```typescript
import { users } from './generated/users.generated.js';

const assignRole = users.intents.assignRole({
  subject: 'user:alice',
  role: 'admin',
});

const roleOfAlice = users.observers.roleOf({
  subject: 'user:alice',
});
```

_Listing 18. One Intent and one Observer built by the generated `users` module._

Generated builders return validated, runtime-backed `Intent` and `Observer` objects. Loose JSON envelopes are not accepted at Lane boundaries.

### What Wesley owns

[Wesley](https://github.com/flyingrobots/wesley) is a domain-free GraphQL-to-IR compiler. "Domain-free" is the important boundary: Wesley reads GraphQL structure, preserves directive arguments, and emits deterministic TypeScript request types and operation metadata. It does not decide what an intent means, how a Lane executes, or how git-warp stores data. See the pinned [Wesley quick start](https://github.com/flyingrobots/wesley/blob/v0.3.0-alpha.1/README.md#quick-start) for its compiler-level commands.

The application owns the semantic step. Its application-owned renderer checks the directives it supports and binds them to the runtime-backed constructors under `@git-stunts/git-warp/advanced`. The resulting domain module exposes only validated `*.intents` and bounded `*.observers` to ordinary application code.

```mermaid
flowchart LR
  schema["Authored GraphQL schema<br/>domain operations + directives"]
  wesley["Wesley<br/>structure to deterministic metadata"]
  metadata["Generated request types<br/>and operation metadata"]
  renderer["Application-owned renderer<br/>validate + assign git-warp meaning"]
  sdk["Generated domain SDK<br/>intents + observers"]
  runtime["Runtime and Lane<br/>execute validated values"]

  schema --> wesley
  wesley --> metadata
  metadata --> renderer
  renderer --> sdk
  sdk --> runtime
```

_Figure 2. The generation path from the authored schema through Wesley and the application-owned renderer to the domain SDK._

This two-stage boundary prevents either tool from claiming knowledge it does not have: Wesley owns structure, while the application renderer owns domain meaning.

### Prerequisites

Use Node.js 22.18 or newer, install `@git-stunts/git-warp@19.1.0` in the application, and install the exact Wesley version used by the executable reference. Wesley is a native Rust CLI; install the [Rust toolchain and Cargo](https://rustup.rs/) first when `cargo` is not already available:

```bash
cargo install wesley-cli --version 0.3.0-alpha.1 --locked
wesley --version
```

_Listing 19. The installation of the pinned Wesley version and the check of that version._

The second command must report `0.3.0-alpha.1`. Pinning matters because Wesley is pre-1.0 and its emitted metadata remains release-scoped.

### Reproduce the small reference first

The repository contains a small, non-Think example with two intents and two observers:

- authored schema: `test/fixtures/generated-sdk/users.graphql`
- Wesley output: `test/fixtures/generated-sdk/users.wesley.generated.ts`
- application renderer: `scripts/generated-sdk/RenderUsersSdkFixture.ts`
- generated domain SDK: `test/fixtures/generated-sdk/users.generated.ts`
- write consumer: `test/fixtures/generated-sdk/consumer-write.ts`
- read consumer: `test/fixtures/generated-sdk/consumer-read.ts`
- packed-package, disposable-Git proof: `scripts/smoke-generated-sdk.sh`

From a git-warp checkout, reproduce and verify every generated byte:

```bash
npm ci
npm run generate:sdk-fixture
npm run check:sdk-fixture
npm run test:sdk-fixture
```

_Listing 20. The commands that generate, check, and test the reference SDK from a git-warp checkout._

The final command packs git-warp, installs that tarball in a temporary Node project, creates a disposable Git repository, writes through generated Intents, repairs its bounded materialization basis, and reads through generated Observers. It does not use or copy the Think database.

### Add the same workflow to an application

Keep one authored schema and one application renderer beside two checked-in generated files:

```text
scripts/
  RenderUsersSdk.ts                    # authored application semantics
src/
  warp/
    users.graphql                      # authored domain structure
  generated/
    users.wesley.generated.ts          # generated by Wesley
    users.generated.ts                 # generated by the renderer
```

_Listing 21. The authored files and the generated files of an application._

Add deterministic scripts to the application's `package.json`:

```json
{
  "scripts": {
    "generate:users:wesley": "wesley emit typescript --schema src/warp/users.graphql --out src/generated/users.wesley.generated.ts",
    "generate:users:sdk": "node scripts/RenderUsersSdk.ts --out src/generated/users.generated.ts",
    "generate:users": "npm run generate:users:wesley && npm run generate:users:sdk",
    "check:users": "npm run generate:users && git diff --exit-code -- src/generated"
  }
}
```

_Listing 22. The package scripts that generate the SDK and check that the committed files are current._

Start the application's schema and renderer from the executable reference above:

1. Copy the directive vocabulary and required operations from `test/fixtures/generated-sdk/users.graphql`, then rename and extend them for the application domain.
2. Copy the pattern from `scripts/generated-sdk/RenderUsersSdkFixture.ts` into `scripts/RenderUsersSdk.ts`.
3. Change the renderer's Wesley-metadata import to the application's `src/generated/users.wesley.generated.ts`.
4. Keep explicit contract checks for every supported intent kind, reading kind, field binding, cardinality, decoder, and maximum reading count.
5. Emit runtime validation and only the supported root and `/advanced` imports shown by the reference.
6. Run generation and commit both generated files:

   ```bash
   npm run generate:users
   npm run check:users
   ```

   _Listing 23. The generation run and the check of its result._

git-warp v19 does not ship a universal renderer that guesses arbitrary application semantics. The renderer is deliberately application-owned. The checked-in reference supports `NODE_ADD`, `PROPERTY_SET`, bounded `PROPERTY` Observers, string decoding, and the exact `registerUser`, `assignRole`, `roleOf`, and `rolesOf` contracts. Add a new renderer mapping only when its runtime meaning and bounds are explicit.

Application code consumes only the final generated module:

```typescript
import { Runtime } from '@git-stunts/git-warp';
import { users } from './generated/users.generated.js';

const runtime = await Runtime.open({
  at: './application-repo',
  writer: 'local',
});

try {
  const lane = await runtime.lane('users');
  await lane.write(
    users.intents.registerUser({
      subject: 'user:alice',
    })
  );
  await lane.write(
    users.intents.assignRole({
      subject: 'user:alice',
      role: 'admin',
    })
  );

  const observation = lane.observe(users.observers.roleOf({ subject: 'user:alice' }));

  console.log((await observation.one()).value);
  console.log((await observation.receipt).status);
} finally {
  await runtime.close();
}
```

_Listing 24. An application that writes two Intents and observes one role through the generated module._

### Code generation is not retained-data migration

These are two separate migrations:

- the retained-substrate command rewrites Git objects and refs once; it does not modify application source;
- the Wesley and renderer path produces TypeScript source and does not open or mutate a retained WARP graph.

Application SDK generation may be completed and tested in a source branch before the maintenance window. For cutover:

1. Build and test the v19 application and its generated SDK without opening the authoritative retained repository.
2. Stop every v18 and v19 process that can write the repository.
3. Back up the repository and run the one-shot retained-substrate migration.
4. Verify that the selected graph is current and keep its recovery refs.
5. Deploy the already-tested v19 application, then verify one application read, write, and Receipt.

Never start the v19 application against retained v18 data and expect source generation to migrate it. Conversely, rerunning source generation never rewrites Git refs or graph history.

## Write Migration

Before:

```typescript
const receipt = await timeline.write(
  intent.property.set({
    subject: 'user:alice',
    key: 'role',
    value: 'admin',
  })
);
```

_Listing 25. The retired write of a property with a generic root builder._

After:

```typescript
const receipt = await events.write(
  users.intents.assignRole({
    subject: 'user:alice',
    role: 'admin',
  })
);
```

_Listing 26. The same write with a generated Intent._

When one application operation requires several generated graph edits, use one array write rather than several sequential writes:

```typescript
const receipt = await events.write([
  users.intents.registerUser({ subject: 'user:alice' }),
  users.intents.assignRole({
    subject: 'user:alice',
    role: 'admin',
  }),
]);
```

_Listing 27. Two Intents in one array write._

That array is one ordered admission, one patch, and one Receipt. Separate `events.write(...)` calls are separate causal admissions and can become visible independently. Arrays must be non-empty and remain subject to the documented Intent, descriptor-byte, and lowered-operation limits.

Write admission is a closed, witnessed causal classification:

```typescript
switch (receipt.outcome.kind) {
  case 'derived':
    break;
  case 'plural':
    preservePlurality(receipt.outcome.witness);
    break;
  case 'conflict':
    proposeResolution(receipt.outcome.witness);
    break;
  case 'obstruction':
    repairOrStop(receipt.outcome.witness);
    break;
}
```

_Listing 28. One branch for each of the four admission outcomes of a Receipt._

`derived` and `plural` are both admitted but describe different topology. `conflict` and `obstruction` are different recovery classes. Runtime failures remain outside this four-way causal union.

## Attachment API Restoration (v20)

The v20.0.0 API restores node and edge byte attachments through [#901](https://github.com/git-stunts/git-warp/issues/901) and [#902](https://github.com/git-stunts/git-warp/issues/902). Installed source-built tarball checks establish its supported package surface. The `v19.1.0` package does not provide these operations.

Replace the retired PatchBuilder content workflow with Runtime-owned staging and advanced intents. Do not import PatchBuilder or implementations from private package paths. The owner must already exist or be created earlier in the same ordered array write; check the resulting receipt for obstruction. The staged value must come from the same Runtime that publishes it.

| Retired operation | Restored v20 API |
| --- | --- |
| `attachContent(nodeId, bytes, metadata)` | `lane.stageContent(bytes, metadata)`, then `intent.node.attachContent({ subject: nodeId, content })` through `lane.write(...)` |
| `attachEdgeContent(from, to, label, bytes, metadata)` | Stage once, then `intent.edge.attachContent({ from, to, label, content })` through `lane.write(...)` |
| `clearContent(nodeId)` | `intent.node.clearContent({ subject: nodeId })` through `lane.write(...)` |
| `clearEdgeContent(from, to, label)` | `intent.edge.clearContent({ from, to, label })` through `lane.write(...)` |
| Eager `getContent` / `getEdgeContent` collection | Observe with `createNodeContentObserver` / `createEdgeContentObserver`, inspect the bounded Reading's metadata, and iterate its captured attachment's `open()` stream |

_Table 1. The v20 replacement for each retired attachment operation._

The [existing executable consumer example](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/examples/attachments.mjs) covers both owners, replacement, clearing, metadata and historical stream reopening using only supported exports. [Content and CAS](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/content-and-cas.md#run-the-installed-package-example) explains its Docker tarball execution, atomicity, concurrency, history, cancellation, limits and failures. Staging is not publication or durable retention; replacing/clearing a byte association does not erase causal history.

A graph identifier stored as a property or byte payload remains opaque data. External/live references and finite owned structural attachments have distinct authority, descent and retention semantics under the [structural ownership contract](https://github.com/git-stunts/git-warp/blob/bc7d3b98197b3b43b753b65a035f33d94daeaa28/docs/topics/structural-attachments.md); the byte API does not implement recursive ownership or Paper II ticks. Encoding, traversal and retention implementations remain [#819](https://github.com/git-stunts/git-warp/issues/819), [#820](https://github.com/git-stunts/git-warp/issues/820) and [#821](https://github.com/git-stunts/git-warp/issues/821).

## Observation Migration

Before:

```typescript
const result = await timeline.read(reading.property({ subject: 'user:alice', key: 'role' }));

console.log(result.value);
console.log(result.receipt);
```

_Listing 29. The retired eager read, which returns the value and its receipt together._

After:

```typescript
const observation = events.observe(users.observers.roleOf({ subject: 'user:alice' }));

for await (const reading of observation) {
  console.log(reading.value);
}

const receipt = await observation.receipt;
```

_Listing 30. The v19 Observation: a stream of Readings, then one Receipt._

The nouns are deliberately distinct:

- An `Observer` is a reusable executable plan.
- An `Observation` is one bounded execution against one Lane.
- A `Reading` is one emitted semantic value.
- A `Receipt` is the terminal operational record.

`Lane.observe()` is synchronous and returns a dormant Observation. Execution starts on the first iterator advance, lawful convenience consumption, or receipt demand. These paths share one execution.

Receipt-first demand drains Reading values with backpressure and discards them. It does not collect the stream. A later Reading consumer is rejected because each Observation has exactly one delivery owner.

`observation.one()` means exactly one Reading. It is not an alias for the first available item. An unresolved bounded basis therefore leaves an obstructed receipt and causes `one()` to report cardinality failure.

## Reading Shape

`Reading.value` is canonical. `payload` is reserved for encoded transport envelopes.

```typescript
for await (const reading of observation) {
  consume(reading.value);
  audit(reading.coordinate, reading.support, reading.witnessRefs);
}
```

_Listing 31. The value of a Reading, and the coordinate, support, and witness references for an audit._

Operational result and epistemic support remain separate. An admitted write does not automatically prove an observed claim, and a supported claim does not change an admission conflict into a derived result.

## Admission And Settlement

Admission classifies how a proposed history meets a destination history:

```text
derived | plural | conflict | obstruction
```

_Listing 32. The four admission outcomes._

Settlement is a later cross-lane operation. It is not another spelling of admission and it does not automatically linearize lawful plurality.

The implemented v19 settlement contract is:

```typescript
const preview = await runtime.previewSettlement({
  source: draft,
  target: events,
});

inspect(preview);
const receipt = await runtime.settle(preview.plan);
```

_Listing 33. A settlement preview of a draft Lane against its target, then the settlement of the previewed plan._

The preview is non-authoritative. Its immutable plan is bound to exact source and target frontiers, proposal, law, and policy. `settle()` revalidates those bindings and must obstruct or reclassify a stale plan.

`Runtime.previewSettlement()` and `Runtime.settle()` are implemented, exported, type-checked public surfaces. Preview does not mutate the destination. Settle accepts only the immutable plan issued by preview, revalidates its bound basis, and returns a settlement Receipt.

## Expert Subpaths

The shipped v19 expert surfaces are:

```text
@git-stunts/git-warp/advanced
@git-stunts/git-warp/charts
@git-stunts/git-warp/diagnostics
@git-stunts/git-warp/testing
```

_Listing 34. The four expert import paths of the v19 package._

`/charts` provides graph-shaped derived observations. It does not describe the durable ontology as a graph. Its first shipped Observer is a one-hop, bounded, cursor-page neighborhood chart. `/testing` provides an isolated real-Git `Runtime` harness without exposing storage construction at package root.

There is no public `/graph`, `/browser`, `/legacy`, or `/storage` package. Production storage composition belongs to `Runtime.open()`; tests use the explicit `/testing` harness.

## Symbol Map

| Before                        | v19 replacement                       |
| ----------------------------- | ------------------------------------- |
| `openWarp(options)`           | `Runtime.open({ at, writer })`        |
| `warp.timeline(name)`         | `runtime.lane(name)`                  |
| `timeline.write(intent.*)`    | `lane.write(generated.intents.*)`     |
| `timeline.read(reading.*)`    | `lane.observe(generated.observers.*)` |
| `ReadingResult.value`         | streamed `Reading.value`              |
| `ReadingResult.receipt`       | `await Observation.receipt`           |
| `timeline.draft(name)`        | `runtime.fork(lane, { name })`        |
| `timeline.previewJoin(draft)` | `runtime.previewSettlement(...)`      |
| `timeline.join(draft)`        | `runtime.settle(preview.plan)`        |
| `GitStorage.open({ cwd })`    | internal to `Runtime.open({ at })`    |
| `storage.close()`             | `runtime.close()`                     |
| `accepted` write status       | `derived` or `plural` admission       |
| `conflicted` write status     | `conflict` admission with witness     |
| `obstructed`/`rejected` write | `obstruction` admission with reason   |
| root graph/query builders     | generated SDK or `/charts` observer   |

_Table 2. The v19 replacement for each earlier symbol or status._

## Upgrade Sequence

1. Replace storage construction and `openWarp()` with `Runtime.open()`.
2. Rename application timeline variables and types to Lane.
3. Generate domain intent and observer builders with Wesley.
4. Replace generic root intent builders with generated intents.
5. Replace eager `read()` calls with streaming `observe()` consumption.
6. Move receipt handling from each Reading to the Observation terminal path.
7. Match all four admission variants exhaustively.
8. Replace cross-lane join code with `Runtime.previewSettlement()` followed by `Runtime.settle(preview.plan)`.
9. Replace graph-shaped reads with bounded `/charts` observers.
10. Verify that no import from the removed `/storage` subpath remains.

## Validation

Run the package and declaration gates before treating a migration as complete:

```bash
npm run typecheck
npm run typecheck:consumer
npm run typecheck:surface
npm run test:local
```

_Listing 35. The type checks and the local test run._

The source-backed root tests reject competing factories, transitional root nouns, star exports, and substrate vocabulary in the generated declaration closure.

## Related Reading

- [v19 public vocabulary checkpoint](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/api/README.md)
- [Optic reads](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/optic-reads.md)
- [Public API reference](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/reference.md)
