---
title: Operations
summary: Guides operators through health checks, upgrades, retained-state migration, bounded-basis repair, garbage collection, and write reconciliation on live repositories.
type: how-to
visibility: public
created: 2026-06-24T12:41:25-07:00
---

# Operations

Use this page when maintaining or diagnosing a Runtime repository. For application code, start with [Getting started](../topics/getting-started.md).

## Health

Run the bounded Runtime diagnostic for each affected Lane:

```bash
git warp doctor --repo ./team-repo --lane users
```

Doctor reports structural, audit, hook, pack-count, shallow-history, and retained-materialization findings. It does not mutate authoritative history or silently repair git-cas.

## Upgrade v19 to v20

These instructions apply to v20.0.0. Test and deploy the same reviewed package version across the fleet before resuming shared operation.

The upgrade changes interpretation, not authoritative Git history. Node membership remains observed-remove, while qualifying removals immediately establish a node-wide LWW property clear. Older properties remain cleared even when concurrent membership survives. Schema bumps do not fence an old reader or writer.

1. Test the v20 application against a disposable backup. Preserve historical hashes and receipts with their original interpreter identity.
2. Stop every reader and writer sharing the repository. Make an independent mirror backup and run `git fsck --full`, as shown in the retained-v18 procedure below.
3. Deploy the same reviewed v20 interpretation to all readers and writers. Do not resume a mixed-interpreter fleet.
4. Regenerate derived materializations/checkpoints from immutable patch history. Use the explicit [bounded-basis repair](#prepare-a-bounded-basis) for each affected Lane, then verify bounded reads, a write and its Receipt, restart and backup. An unavailable lifecycle/checkpoint basis is a refusal, not permission to use a whole-graph fallback or relabel old evidence.
5. Resume shared operation after those checks. Keep recovery/retention anchors until a separate verified retention decision permits their removal.

Current state is `full-v7`; materialization descriptors use schema 9 and lifecycle shards/receipts schema 4. v20.0.0 wrote descriptor schema 7, and unreleased v21 builds wrote schemas 7 and 8, or a descriptor without the owned-reference mark ([#1657](https://github.com/git-stunts/git-warp/issues/1657)): their cache entries miss, and their checkpoints refuse with `E_DERIVED_BASIS_REBUILD_REQUIRED` until the bounded-basis repair replays the patches. Direct `full-v6` decoding is refused. Legacy `full-v5` decoding does not reconstruct lifecycle witnesses. Membership compaction retains all evidence; property GC does not establish constant total metadata memory and remains disabled by default. See [Property reclamation](../topics/property-reclamation.md) and the [upgrade guide of v20.0.0](https://github.com/git-stunts/git-warp/blob/v20.0.0/docs/migrations/v19/README.md#upgrade-v19-to-v20).

## Migrate retained v18 state

The following command deliberately pins the published v19.1.0 intermediate package for the retained-v18 migration. It is distinct from the v20 interpretation upgrade above. The safe migrator was introduced in v19.0.2; the v19.0.1 migrator lacks complete per-commit progress and durable post-TUI completion evidence, and the v19.0.0 migrator is unsafe for retained v18 state. A repository already on v19 required no retained-data migration for v19.1.0; the v20 interpretation upgrade still requires the coordinated steps above.

Prepare and test the v19 application without opening the authoritative repository. During the maintenance window, stop every writer and make an independent mirror backup:

```bash
REPOSITORY=/path/to/repository
BACKUP=/path/to/git-warp-backup.git

git clone --mirror --no-hardlinks "$REPOSITORY" "$BACKUP"
git -C "$BACKUP" fsck --full
```

Set the graph name that the application uses:

```bash
GRAPH_NAME='<graph-name>'
```

<!-- v18-to-v19-cli: note graph-names -->
To learn the graph names, run the `--dry-run` form below with any name. If the repository does not hold that name, the command stops with `Graph not found` and lists every graph. If the repository holds that name, the command shows the selected graph and waits for you to confirm a rehearsal; without a terminal it lists every graph and stops. A `--dry-run` run cannot change authoritative refs.

<!-- v18-to-v19-cli: example dry-run shell -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
  --repo "$REPOSITORY" \
  --graph "$GRAPH_NAME" \
  --dry-run
```

Run the migration without `--dry-run`. The framed application shows the selected graph, reports source and scratch capacity, and asks for confirmation:

<!-- v18-to-v19-cli: example promote shell -->
```bash
npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
  --repo "$REPOSITORY" \
  --graph "$GRAPH_NAME"
```

After a successful cutover, rerun with `--yes --json`. The idempotent verification must report `already-current`. Then start the already-tested v19 application and verify a bounded read, one write, its Receipt, restart behavior, and the next backup.

<!-- v18-to-v19-cli: note yes-promotes -->
`--yes` skips the confirmation. With `--yes` and without `--dry-run`, the command migrates and promotes the named graph without asking. Use that form only after the backup, with every writer stopped.

An omitted `checkpointPolicy` now defaults to `{ every: 64 }` in v19.1.0. Use `checkpointPolicy: null` only when disabling automatic checkpoints is a deliberate operating choice.

Keep the recovery refs reported by the command until those checks and a separate retention decision are complete. Do not move writer refs backward or run garbage collection as part of the migration window. Then migrate the graph to v21, as the [v21 guide](../migrations/v21/README.md#start-from-an-older-version) describes. The [complete v19 guide](../migrations/v19/public-api.md) explains the Git object rewrite, capacity formula, compare-and-swap promotion, automatic rollback, and recovery topology.

## Prepare a bounded basis

When an Observation reports that no bounded basis is available:

```bash
git warp repair \
  --repo ./team-repo \
  --lane users \
  --action materialization
```

This is an explicit local repair. Patch history remains authoritative; materializations and checkpoints are derived acceleration/evidence structures.

A neighborhood read can also refuse with `E_OPTIC_NO_BOUNDED_BASIS` when a node that was absent at the last checkpoint becomes live again and shows an edge that the checkpoint hides. The error message names that node and this command. A checkpoint lists at most 1,024 hidden edges for one node. When a node with more of them comes back, the reads of that node and of its neighbors refuse, and the message also gives the limit ([#1682](https://github.com/git-stunts/git-warp/issues/1682)). Reads of other nodes answer, with one exception: a node that is live, and that itself has more than 1,024 hidden edges with such nodes, refuses when any of them comes back. The repair, or the next checkpoint, ends the state.

## Repair a damaged frontier anchor

Custody retains the writer heads of each write through frontier anchors: commits that every write over the same frontier shares ([#1197](https://github.com/git-stunts/git-warp/issues/1197)). Git does not sync loose objects to disk by default, so a crash of the operating system can leave an anchor's loose object empty or truncated. git-warp then finds the anchor missing and writes it again, but Git keeps the damaged file instead of replacing it, so every later write whose frontier still names that anchor fails before it publishes, with `Publication parent is not a readable commit`. No history is lost. To repair the repository, find the damaged object:

```bash
git -C ./team-repo fsck --no-dangling
```

`git fsck` names each object file it cannot read, for example `error: object file .git/objects/ab/cdef… is empty`. Remove that file, or move it out of the objects directory, then run `git fsck` again until it reports no damaged object. The next write writes the anchor again.

## Retired patch history

A patch with schema 1 is retired. This release does not replay it, and no upgrade command in this package converts it ([#1433](https://github.com/git-stunts/git-warp/issues/1433)). The refusal has the class `SchemaUnsupportedError` and the code `E_SCHEMA_UNSUPPORTED`. When it comes depends on where the patch is:

- **The patch is the tip of a writer.** A runtime host refuses when it opens, unless the graph has a current checkpoint. A read through `Warp` refuses at the read.
- **The patch is behind a newer tip.** The graph opens, because the open reads only the writer tips. The first operation that replays the patch refuses. This applies to a materialization, a read, a write that must fold the history first, a checkpoint build or rebuild, a sync response, a provenance or wormhole read, and a strand read. The refusal comes before the patch content is read, and the operation gives no partial result.
- **The graph is upgraded from v18.** `git-warp-v18-to-v19` replays the history, so it refuses a graph with a schema 1 patch, also in a dry run. The refs stay as they were.

The `context` of a replay refusal names the graph, the writer, the Lamport time and the schema of the patch. A materialization from a current checkpoint that covers the patch still works, because it replays only the patches after the checkpoint. A read or write through `Warp` does not use that checkpoint: it folds its own basis, and it refuses unless that basis already covers the patch. `discoverTicks` still lists the patch, because it reads only commit messages.

## Audit

```bash
git warp audit --repo ./team-repo --lane users
git warp audit --repo ./team-repo --lane users --writer local
```

Audit verifies the Lane's local Runtime trail. It does not replace deterministic replay or grant trust to a writer.

## Inspect a Receipt

```bash
git warp receipt show --input receipt.json
```

The CLI uses the same canonical Receipt renderer as observe. Keep the machine envelope when a later incident may need exact operation, outcome, support, or repair evidence.

## Review and Settlement

v21 removed the CLI `fork` and `settle` commands with `Runtime.fork` and settlement ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). [#1053](https://github.com/git-stunts/git-warp/issues/1053) brings strands and settlement back as Coordinate-derived handles.

## Substrate and git-cas rollout coordination

When upgrading `@git-stunts/git-cas` (such as the 7.2.0 compressed reservation index), upgrade every process that reads or writes a shared clone before any 7.2.0 reservation-ledger write occurs.

`git-cas` 7.1.0 cannot safely read the compressed reservation index written by 7.2.0 and rejects it as corrupt. `git-warp` does not provide an ambient runtime version gate for mixed-version clone access; coordinating the rollout across all concurrent processes is required.

`git-cas` 8.0.0-rc.1 keeps the 7.2.0 stored format, and 7.2.0 readers accept the manifests it writes. When every process that shares the clone already runs `git-cas` 7.2.0 or later, moving to 8.0.0-rc.1 needs no further coordination. When a process on 7.1.0 or earlier can still access the clone, the coordinated upgrade above still applies. 8.0.0-rc.1 also requires `@git-stunts/plumbing` 4, installed as the single copy git-warp also uses.

## Garbage collection

git-warp stores its graph in the repository that `GitStorage.root()` names, which is normally your own source repository. The git-warp runtime does not run garbage collection there: it never deletes an object. Its read and write paths never start `git gc --auto`. It does run one maintenance command, the [automatic geometric repack](#automatic-geometric-repack). The one exception is the one-off `git-warp-v18-to-v19` migrator: its `git fetch` can start Git's automatic maintenance, as any fetch can.

Other Git commands in the same repository can collect git-warp's objects:

- **Your own porcelain commands.** `git commit`, `git merge` and `git fetch` run `git gc --auto` when the repository is over Git's `gc.auto` threshold, which is 6,700 loose objects by default. By default that GC runs in the background, at the same time as git-warp writes.
- **When this does not happen.** If `gc.auto` is `0`, `git gc --auto` does nothing, and the scheduled `git gc --cruft` below is the only collector. `git maintenance register` and `git maintenance start` set `maintenance.auto=false`. That setting stays after `git maintenance unregister`, so porcelain no longer starts automatic GC in that repository.

The risk of a GC that runs alongside git-warp writes is low, but not zero. GC removes only unreachable objects older than `gc.pruneExpire`, two weeks by default, and it keeps every object that a newer object reaches (git-gc(1), NOTES). A write's objects become reachable from the writer ref and the custody refs under `refs/cas/` as the write completes; the write's attempt ref holds only a small journal blob.

git-warp builds its cone trees with `git fast-import`. When fast-import finds an object in a pack, a cruft pack too, it uses that copy and does not refresh its age. On Git 2.39.5, [#1110](https://github.com/git-stunts/git-warp/issues/1110) found one case in which git-warp reuses old garbage: it rebuilds a cone head, for example after you delete `refs/warp/<graph>/cone/head`. Before [#1127](https://github.com/git-stunts/git-warp/issues/1127), a GC that overlapped the rebuild could delete the rebuilt tree after the cone head named it. The cone head then pointed at a missing tree, every later `git gc` failed, and the lane could not write until you deleted the ref.

Now every fast-import program that git-warp runs to build a cone or custody tree also writes a new commit that names the tree it built. A GC whose prune date is in the past, such as the default two weeks, and that selects what to delete after the program ends, keeps that new commit, the tree and all objects below the tree. If a GC removes the tree anyway, for example `git gc --prune=now`, the cone-head update fails. Before the write publishes, the write then returns `UnpublishedWriteReceipt` with the cause `write-basis-unavailable`: nothing was published, and the next write builds the tree again. After the write publishes, the write keeps its receipt, and the next write folds the patch into the cone head.

One window stays open. A GC that selects what to delete while a fast-import process of a cone rebuild runs can delete an old object that the process reused, because the new commit becomes visible only when the process ends. The window lasts while such a process runs, and it opens only during a cone rebuild. If `git fsck` then reports a missing or broken object under `refs/warp/<graph>/cone/`, delete that ref; git-warp rebuilds it from the writer chains. To avoid the window, schedule the GC when no git-warp process writes to the repository, and do not run GC while a cone head is rebuilt.

A concurrent GC holds Git ref locks for a short time. A write that meets one of them can return, for example:

- `UnpublishedWriteReceipt`, with a cause such as `write-basis-unavailable`, `attempt-journal-unavailable` (a lock on the write's attempt record ref) or `retention-unavailable` (a lock on its support construction ref). It is known not to have published; submitting the intent again is a new attempt. After `retention-unavailable` the attempt can keep its record and a retention slot until the recovery sweep finishes it. git-warp gives these receipts only for failures it can identify by type as a held lock or a failed git process; a defect behind the same Git error rejects `execute()` (contract section 11 of `docs/plans/optic-only-public-api.md`).
- `UnretainedWriteReceipt`, with the retention cause `settlement-unacknowledged`. The write is published; only its retention was not confirmed. Pass the receipt's `attempt` to `warp.as(writer).reconcile(attempt)`, which retries the retention. If it returns `UnretainedWriteReceipt` again, call it again later. If it returns `null`, read [When `reconcile` returns `null`](#when-reconcile-returns-null) before you do anything else.

The first granted `execute` or `reconcile` of a `Warp` also opens the write path. A ref lock met during that step rejects the call instead of returning a receipt. Nothing was published. Call the operation again: every granted operation tries the open again until it succeeds. When the lock is on the retention ledger, the rejection is a `RetentionStoreOpenError` with code `E_WARP_RETENTION_OPEN`, its `refusal` is `null`, and its `cause` is the Git failure. The same code with `refusal` set to `policy-mismatch` is not a lock: the graph's saved retention capacity differs from the capacity that this build uses, and no retry clears it.

If nothing collects garbage, disk use grows by about 230 KiB for each retained write, with no upper limit. The default threshold is passed after about 115 retained writes. These figures include the 3 objects that the outcome ledger adds for each write ([#1074](https://github.com/git-stunts/git-warp/issues/1074)).

### Automatic geometric repack

Each bulk `git fast-import` can leave one more pack, and every Git process searches every pack. After a granted write through `Warp` ends, git-warp counts the packs of the repository. When there are more than 50, it runs `git repack --geometric=2 -d` ([#1041](https://github.com/git-stunts/git-warp/issues/1041)). The threshold is an internal constant, not a setting. All packs count, so packs that your own Git commands made can start a repack too.

- **When it runs.** The write returns first; the repack then runs in the background of the same process. A later write does not wait for it. `warp.close()` waits for it, so a process that writes once and closes can take longer to close, up to the 30-minute limit of the repack.
- **How to end a long wait.** Press Ctrl-C, or send SIGTERM or SIGHUP to the git-warp process. plumbing passes the signal to the repack, so the repack ends too. The write is already saved, and the repack loses no object. A process that ends itself with `process.exit()` also ends the repack. Do not use SIGKILL: the repack then continues without its process, and without the 30-minute limit. A process that never calls `warp.close()` also stays alive until the repack ends, because Node.js waits for its child process.
- **What it keeps.** The repack combines small packs and loose objects into one new pack, and deletes only the packs and loose objects that the new pack replaces. It removes no object, reachable or not. It also writes `info/refs` and `objects/info/packs` in the Git directory, and it can delete an existing `multi-pack-index`, which Git does not need and your next `git maintenance` run can write again.
- **When it fails.** The write keeps its receipt, and no object is lost. The `logger` of the `Warp` gets one warning that names the stage that failed. Its `code` field tells which warning it is. It has the `reason` and, if Git printed an error, at most the last 2,000 UTF-16 code units of it as `stderr`. Both fields can hold absolute local paths, also from outside the repository, so consider this before you send the logs elsewhere.
  - `E_PACK_PREFLIGHT_FAILED`: `Pack maintenance started no repack: the packs could not be counted`. The repack command did not run.
  - `E_PACK_REPACK_UNCERTAIN`: `The repack command ended with an error, and what it did to the packs is not certain`. `packsBefore` and `packsAfter` give the pack counts before and after the command. If the count after it also failed, `packsAfter` is `null` and `recount` gives the `reason` and `stderr` of that failure.
  - `E_PACK_REPACK_DEADLINE`: `The repack command passed a deadline: it may have completed, or may still run`. The fields are the same.
  - `E_PACK_RECOUNT_FAILED`: `The repack completed, but the packs could not be counted after it`. `reason` and `stderr` are those of the count, `packsBefore` is the count before the repack, and `packsAfter` is `null`.
- **Time limits.** After 30 minutes, git-warp stops the repack and logs the deadline warning. It never runs a repack again because of an error; only a later write can start another one. A stopped repack can leave a partial `tmp_pack_*` file in the `objects/pack` directory. `git gc` removes that file only when it is older than `gc.pruneExpire`, two weeks by default. Each new process that writes tries the repack again. If the repack of a large repository does not end in time, run `git repack --geometric=2 -d` yourself, when no git-warp process writes to the repository: your own command has no time limit.
- **When Git refuses it.** On Git 2.39.5, `git repack --geometric=2 -d` fails every time in a partial clone, and in a repository where `repack.writeBitmaps` or `pack.writeBitmaps` is `true`. No object is lost, but the automatic repack never reduces the packs there, and each process that writes above the threshold logs the warning. Run `git gc --cruft` instead, as [the schedule](#schedule-git-gc---cruft) describes. If you do not need the bitmap settings, remove them.
- **When packs remain.** After a repack that leaves more than 50 packs, for example in a repository with many `.keep` packs, the same open `Warp` waits for 50 more packs before it tries again. If it could not count the packs after the repack, it waits for 50 more than it counted before the repack. When a later count is 50 or less, the wait ends.
- **With your own GC.** The repack does not replace `git gc --cruft`, because it never removes garbage. Garbage that the repack puts in a new pack gets the age of that pack, so a later GC can remove it later than it would otherwise. Do not let the repack overlap your scheduled GC. A pause in the writes is not enough, because the repack runs after the write returns: close each `Warp` and wait for its `close()`, then start the GC, and open no `Warp` that writes until it ends. git-warp runs one repack of a repository at a time in one process, but it does not coordinate with other processes. If they do overlap, `git gc` can stop with `fatal: could not find pack`: no object is lost, so run it again. You cannot schedule the `git gc --auto` that your own porcelain commands start; to prevent that overlap, set `gc.auto` to `0` and schedule `git gc --cruft`.

`git warp doctor` reports the pack count as the `pack-count` finding. Its code is `PACK_COUNT_OK`, or `PACK_COUNT_EXCEEDED` with a warning when the count is above the threshold. To reduce the packs yourself, run `git repack --geometric=2 -d` in the repository, or `git gc --cruft` where Git refuses the repack. Neither command reduces packs that have a `.keep` file: both exit 0 and leave them. If you do not need those `.keep` files, remove them when no Git command and no git-warp process runs in the repository, then run the repack again.

To find the `.keep` files that you do not need, read their text. While some commands run, Git holds a `.keep` file that names its owner, and removes it when the command ends: a git-warp save can hold one that contains `fast-import`, and a fetch can hold one that contains `fetch-pack <pid> on <host>`. If the process of such a file is gone, the file is left over. An empty `.keep` file, or one with other text, was put there on purpose.

### Schedule `git gc --cruft`

Run `git gc --cruft` on a schedule, for example once a day from cron. It needs Git 2.37 or later. From Git 2.41, `gc.cruftPacks` defaults to `true`, so a plain `git gc` does the same. On Git 2.37 to 2.40, also set `gc.cruftPacks` to `true` once in the repository. On Git older than 2.37, upgrade Git: a plain `git gc` is not enough above about 16 retained writes a day. Set `REPOSITORY` to the repository behind `GitStorage.root()`:

```bash
REPOSITORY=/path/to/your/repository

# Git 2.37 to 2.40 only, once:
git -C "$REPOSITORY" config gc.cruftPacks true

git -C "$REPOSITORY" gc --cruft --quiet
```

On Git 2.37 to 2.40 without `gc.cruftPacks=true`, every other full GC in the repository is not a cruft GC. This includes a `git gc` that you run by hand, `git maintenance run --task=gc`, and an automatic `git gc --auto` when the repository has more than `gc.autoPackLimit` packs (50 by default). Such a GC deletes the cruft pack and writes its garbage back as loose objects, with their age reset to the cruft pack's modification time, normally the time of the last cruft GC. The repository can then be over `gc.auto` until the next `git gc --cruft`. Because the ages were reset, that garbage is also removed later. By the same mechanism, a plain GC that keeps happening can keep it from ever being removed; that case is reasoned, not tested. With the setting, each of these GCs writes a cruft pack and keeps the objects' ages.

`git gc --cruft` packs every reachable object. It puts each unreachable object into a cruft pack that keeps the object's age, and it removes the unreachable objects older than `gc.pruneExpire`. Between runs, an automatic `git gc --auto` from your own commands can still leave young garbage loose. If more than about 230 retained writes happen between runs (6,700 ÷ 29), schedule `git gc --cruft` more often, for example hourly. Do not run `git gc --prune=now` while git-warp writes: an unfinished write can hold objects that no ref reaches yet.

On Git older than 2.41 without `--cruft` or `gc.cruftPacks=true`, a plain `git gc` leaves young unreachable objects loose until they are older than `gc.pruneExpire`. At steady state that is about 29 loose objects for each retained write in the last two weeks. Above about 16 retained writes a day, the repository stays over `gc.auto`. Your own commands then print "There are too many unreachable loose objects" on every run. When that GC runs in the background, which is the default, Git also writes `gc.log` and stops automatic GC until `gc.log` is older than `gc.logExpire` (one day by default).

If the repository is already registered with `git maintenance`, run `git maintenance unregister`, or turn off its `loose-objects` task:

```bash
git -C "$REPOSITORY" config maintenance.loose-objects.enabled false
```

With a plain `git gc` before Git 2.41, the daily `loose-objects` task re-packs young garbage with the live objects, and it is never removed unless a GC runs at least daily. With `git gc --cruft`, it is removed one GC cycle later than it would be otherwise. git-maintenance(1) advises against enabling both its `loose-objects` and `gc` tasks; that caution is about maintenance's own tasks.

### Git GC maintenance envelope

Frontier-relative cone derivations and incremental coverage extension ([#1483](https://github.com/git-stunts/git-warp/issues/1483)) define two supported garbage-collection modes:

| Mode | Command | Concurrency | Retention mechanism |
| --- | --- | --- | --- |
| Grace-window GC (supported with positive cutoff) | `git gc --cruft --prune=2.weeks.ago` (explicit positive grace cutoff; any configured `gc.pruneExpire` must be positive, never `now`) | Disable automatic GC (`git config gc.auto 0` and `git config maintenance.auto false`), pause or unregister scheduled Git maintenance for the repository (`git maintenance unregister` or `git config maintenance.gc.enabled false`), pause any external scheduled GC/repack jobs for the repository, and wait for any already-running collector (`git gc`, `git repack`, or `git maintenance`) to finish before starting a cone head rebuild, frontier derivation, or coverage extension. Schedule manual GC only when no `git-warp` process is writing and no cone head rebuild, frontier derivation, or coverage extension is running (concurrent GC is unsupported because pruning an unreachable child of a grafted tree can leave a dangling ref without failing `update-ref`); safe alongside reads. | `#1127` nonce staging commits protect newly built cone trees after `fast-import` completes until a ref anchors them (if a ref update fails because the target top-level object is missing, it surfaces as retryable `ConeStoreUnavailableError`); live refs (`refs/warp/<graph>/cone/head`, `refs/warp/<graph>/checkpoints/head`, `refs/warp-local/<graph>/basis-archive/*`, `refs/warp/<graph>/cone/derivations/*`, `refs/warp/<graph>/cone/retained`, and `refs/warp/<graph>/writers/*`) anchor all retained basis trees, persisted `ConeDotPage` records, and historical resurrection patches. |
| Zero-grace GC (offline exclusive window) | `git gc --prune=now` | Requires an offline exclusive maintenance window with every writer, reader, and derivation/extension stopped. | Removes every unreachable object immediately, including in-flight unanchored staging trees or unpinned fast-import objects. |

Incremental coverage extension (`extendCoverage`) over a derivation whose concurrent register set overflowed (`overflow > 0`) requires every historical patch commit referenced by `ConeEvictedMember` sets to stay reachable from the writer chains, and exact dot-membership verification requires every persisted `ConeDotPage` blob in the basis root to stay readable. If a pruned or sparse object store lacks either record, extension fails closed with `E_HISTORICAL_PATCH_UNAVAILABLE`, `E_CONE_DOT_PAGE_UNAVAILABLE`, or `ConeStoreUnavailableError` without mutating or corrupting the prior verified derivation.

### Measured cost

These figures were measured in Docker on a fresh repository, with git-cas 7.2.0 and Git 2.39.5 ([#1080](https://github.com/git-stunts/git-warp/issues/1080)). Object counts come from sampled operations. Disk use assumes a filesystem with 4 KiB blocks, because each loose object takes at least one block. Ranges are the values seen in sampled operations over several runs, not bounds: the trie depth varies with random attempt ids.

| Measure | Retained write | Retained read (projection) |
| --- | --- | --- |
| New loose objects | 48 to 57, average 55.1 over 400 writes, measured before the outcome ledger; it adds 3 more (see the note after this table) | 26 to 35 in sampled reads (35 once, at read 100), average 29.9 over 200 reads |
| Loose disk use | about 230 KiB | about 120 KiB |
| Permanent refs | 1, under `refs/cas/reservation-custody/`, and 1 for each graph: the outcome ledger `refs/warp-local/<graph>/write-outcomes` | 1, under `refs/cas/reservation-custody/` |
| Unreachable when the operation returns | 15 to 21 | 8 to 14 |
| Unreachable in total, including objects that later operations replace | about 28, and 29 once the ledger keeps 4,096 outcomes | about 16 |
| Kept after `git gc --prune=now` | 29.4 objects, 5.45 KiB packed | about 14 objects |

- The outcome ledger ([#1074](https://github.com/git-stunts/git-warp/issues/1074)) adds exactly 3 objects to each finalized write: the record blob, its bucket tree and the root tree. A write that evicts an outcome from another bucket adds 4. Each finalization replaces the previous root and bucket trees, so they become garbage, and an evicted record blob becomes garbage too. This was measured in Docker with the #1080 cost witness (23 writes, 4 runs on 2026-12-03): the largest write went from 60 objects on `main` to 63, under the witness ceiling of 64. The 400-write figures above were not measured again.
- A write's object count has no small upper bound ([#1332](https://github.com/git-stunts/git-warp/issues/1332)). Each write updates its attempt's record in the reservation index four times (reserve, prepare, arm and settle), and each update writes one tree for each level on the record's path in the index trie. A record's level is one more than the longest prefix that its key's SHA-256 route shares with another key's route. So a write costs a base that does not depend on the attempt id, plus 4 objects for each level. With n records, the probability that a new record is deeper than level k is at most n / 16^k. The Docker witness measured loose objects from 400 retained writes. A separate simulation used seeded attempt IDs to compute trie depths from their hashes. Each simulated run modeled 23 writes after warm-up. In 6.8% of the 10,000 runs, at least one write reached level 4 or deeper. The deepest entry in a separate simulated index of 10,000 records reached level 7. The 64-digit route caps the depth, and a write at level 64 costs about as much as it did with git-cas 7.1.0.
- After 400 writes, the repository held 22,026 loose objects (88,104 KiB) and no packs. `git gc --prune=now` packed them into 2,181 KiB. A scheduled `git gc --cruft` reaches the same result once the garbage is older than `gc.pruneExpire`.
- The cost grows slowly as history grows.
- Unreachable objects are temporary bookkeeping objects. Retained data stays reachable from its refs, so GC keeps it.
- The read column is a projection, not shipped behavior. Reads in this release do not retain anything. When [#1052](https://github.com/git-stunts/git-warp/issues/1052) Slice 3b lands, a read will retain only when its query asks for a Coordinate. The read figures come from calling observation custody directly, without the objects of the test fixture.

A `git warp doctor` check for unremoved garbage is planned in [#1057](https://github.com/git-stunts/git-warp/issues/1057). A git-cas change that writes packs instead of loose objects is planned in [#1101](https://github.com/git-stunts/git-warp/issues/1101). The garbage collection rule on this page was decided on 2026-11-08 under the maintainer's delegation; the read retention rule was decided by the maintainer on 2026-11-06. Both are recorded on #1080.

### Ref growth and write latency (1,000-write baseline and 100,000-write measurement)

#### 1,000-write no-GC baseline ([#1077](https://github.com/git-stunts/git-warp/issues/1077))

Measured on 2026-12-04 in Docker: one writer, one node per write, no GC. The image was the test image from `docker/Dockerfile.node22-slim` (Node v22.23.5, Git 2.39.5, linux arm64). Other agents shared the host. The command was:

```bash
bash scripts/run-in-docker.sh -- sh -c 'WARP_WRITE_GROWTH_WRITES=1000 npx vitest run test/benchmark/WarpWriteRefGrowth.benchmark.ts'
```

| Measured at 1,000 writes (no GC) | Value |
| --- | --- |
| Refs under `refs/cas/reservation-custody/warp` | 1,000: exactly 1 permanent ref for each write |
| Other refs | 6, and the count does not grow |
| Loose objects | 64,111 (256,444 KiB), about 64 objects and 256 KiB for each write |
| Write latency, writes 101 to 1,000 | mean 818.9 ms, p50 680.4 ms, p99 3,019.7 ms |
| Custody transitions in that mean | 267.2 ms (`reserve` 31.6, `prepare` 72.3, `arm` 62.3, `settle` 101.0) |

#### 100,000-write measurement with periodic `git gc --prune=now` ([#1320](https://github.com/git-stunts/git-warp/issues/1320))

Measured on 2026-12-13 in Docker (`git-warp-deps:1abf875d2e7f58db`, linux arm64, revision `9563ccb61`, Apple M5 16 GiB host under exclusive `host/heavy-work` lock): one sequential writer, one node per write. Setting `WARP_WRITE_GROWTH_REPACK_EVERY=1000` runs `git gc --prune=now --quiet` every 1,000 writes (which also packs refs; safe in the benchmark only because a single sequential process writes with no write in flight). The command was:

```bash
bash scripts/run-in-docker.sh -- sh -c 'WARP_WRITE_GROWTH_WRITES=100000 WARP_WRITE_GROWTH_REPACK_EVERY=1000 WARP_WRITE_GROWTH_TIMEOUT_MS=172800000 npx vitest run test/benchmark/WarpWriteRefGrowth.benchmark.ts'
```

| Measured at 100,000 writes (`git gc --prune=now` every 1,000) | Value |
| --- | --- |
| Total duration | 39,680.6 s (11 h 01 m 21 s) |
| Refs under `refs/cas/reservation-custody/warp` | 100,000: exactly 1 permanent ref for each write |
| Other refs | 6 (`reservations/warp`, `write-outcomes`, `allocation`, `cone`, `substrate-version`, `writers`), constant |
| Packed objects and packs | 3,703,766 packed objects in 1 pack (`0` loose objects after GC), about 37.0 objects and 6.15 KiB packed per write |
| Peak repository object bytes (`peakKiB`) | 614,754 KiB (600.3 MiB), inside the 4 GiB project budget |
| Write latency, writes 10,001 to 90,000 (10k windows) | mean 234.1 to 265.6 ms, p50 227.8 to 261.1 ms, p99 322.1 to 590.7 ms |
| Write latency, writes 90,001 to 100,000 | mean 302.8 ms, p50 263.9 ms, p99 838.7 ms |
| Custody transitions in writes 90,001 to 100,000 mean | 104.9 ms (`reserve` 12.0, `prepare` 28.9, `arm` 24.9, `settle` 39.1); `rest` 197.9 ms |

Across all nine 10,000-write windows (writes 10,001 to 100,000), phase shares remained stable (`rest` 65.4% to 66.1%, `settle` 12.7% to 12.9%, `prepare` 9.2% to 9.5%, `arm` 8.1% to 8.2%, `reserve` 3.8% to 4.0%). All 14 measured sample lines are recorded on [#1320](https://github.com/git-stunts/git-warp/issues/1320), and deeper latency diagnosis is tracked in [#1321](https://github.com/git-stunts/git-warp/issues/1321). PR #1071 measured 190 to 225 ms for each write in an earlier environment; do not compare those figures directly.

### When `execute` rejects

`warp.as(writer).execute(intent)` returns a receipt for each failure that it can put in one. For any other failure it rejects. The package root exports a class for the first three rejections in this table, so a caller can tell them apart with `instanceof` ([#1111](https://github.com/git-stunts/git-warp/issues/1111)):

| Rejection | What it means | Retry? | What the caller does |
| --- | --- | --- | --- |
| `WriteHistoryCorruptError` (`E_WRITE_HISTORY_CORRUPT`) | A patch in the history of the graph does not decode, is malformed, or contradicts its writer ref. The `cause` is the failure that the write met. Nothing was published. | Never. Each retry meets the same history. | Stop the writes to this graph. Report the error with its `cause`. Keep the refs and objects as they are, and read [Storage incidents](#storage-incidents). |
| `WriteHistoryUnavailableError` (`E_WRITE_HISTORY_UNAVAILABLE`) | Git could not read the patch history, or could not open the runtime host of the writer, because of a held lock or a ref that it could not lock or open. The `cause` is the Git failure. Nothing was reserved or published. | Yes, it can succeed. | Submit the intent again after a delay, with a limit on the number of tries. If it continues, look for a stale `.lock` file or incorrect file permissions in the Git directory. |
| `RetentionStoreOpenError` (`E_WARP_RETENTION_OPEN`) | The retention store of the graph did not open, so the write path did not open. `refusal` gives the reason: `policy-mismatch` (the saved retention capacity of the graph differs from the capacity that this build uses), `contention` (other processes kept winning the ledger), or `null` (the store could not answer, for example because of a held lock, and `cause` is its failure). Nothing was published. | For `policy-mismatch`, not before you correct the mismatch: each retry meets the same capacity. For `contention` or `null`, a retry can succeed. | For `policy-mismatch`, use a git-warp build that opens the graph with its saved capacity. For `contention` or `null`, submit the intent again after a delay, with a limit on the number of tries. If it continues, report the error with its `cause`. |
| Any other rejection | A defect, invalid input, an error from your access port, other corruption (for example a cone record that does not decode, `E_CONE_RECORD_CORRUPT`, a damaged allocation floor, `E_ALLOCATION_FLOOR_CORRUPT`, or a checkpoint that does not decode, `E_CHECKPOINT_UNSUPPORTED_STORAGE`), or a failure that git-warp cannot identify as transient. | No. | Report it. If an attempt was saved, `attempts()` lists it and `reconcile` answers it. |

`E_CONE_RECORD_CORRUPT` is not a finding about the patch history. The cone is clone-local, and git-warp derives it from the writer chains. The code covers each stored part of the cone: a record (also the concurrency data inside it), the frontier and the witness. A paged read also reports it when the process has no permission to read the Git object of the records root, because Git prints only `is corrupt` in both cases. Check the permissions of the files under `.git/objects` before you treat the object as damaged. If the damage is in the cone head of the lane, delete the ref `refs/warp/<graph>/cone/head` and keep the writer refs. The next write then rebuilds the cone from the writer chains.

`E_ALLOCATION_FLOOR_CORRUPT` is not a finding about the patch history either. The allocation floor of a writer, at `refs/warp/<graph>/allocation/<writer>`, records the highest counter that the writer used or reserved. The package exports no class for this rejection, so read its `code`; the message names the ref. Nothing was published, and each retry meets the same floor. Only that writer stops: other writers can continue. Keep the ref as it is, because the floor can hold reserved counters that the writer chain does not show. Report the error.

`E_CHECKPOINT_UNSUPPORTED_STORAGE` is also not a finding about the patch history. The commit at `refs/warp/<graph>/checkpoints/head` is not a checkpoint, lacks its trailers, or uses a storage form that this build does not read. The package exports no class for this rejection, so read its `code`; the message names the commit. Nothing was published, and each retry meets the same commit. Each writer that a process opens reads the checkpoint, so no newly opened writer can write. If the message ends with `expected "v19"`, the commit names another storage version or none: read its `eg-checkpoint` trailer. If a newer build wrote the checkpoint, use that build, and do not delete the ref.

A damaged checkpoint can be replaced, because it is derived from the patches. If this repository never received patches through `syncWith`, note the commit ID, delete that ref and keep the writer refs. The next write then succeeds, and the [bounded-basis repair](#prepare-a-bounded-basis) makes a new checkpoint. If it did receive patches through `syncWith`, first fetch the writer refs of the writers of those patches from a peer that has them, as step 2 of [A removed element is alive again after sync](#a-removed-element-is-alive-again-after-sync) shows, and only then delete the checkpoint ref. Without that fetch, keep the ref and report the error: no writer ref holds those patches, and in a test that deleted both the checkpoint ref and `refs/cas/caches/git-warp/materializations`, the synced node was gone.

There are two exceptions to the last row. In both, `execute` rejects with an error that the package does not export, and nothing was published:

- The first granted call also opens the write path. If it meets a lock there outside the retention store, you can call again. [Garbage collection](#garbage-collection) describes these rejections.
- With replica isolation, each granted write first finds the replica identity of this clone. That step reads refs and the files in `$GIT_DIR/warp/`. If a held lock or a file permission stops it, correct that cause, then call again. A file there that it cannot read or use gives the code `E_REPLICA_ID_STORAGE`. If the file holds an invalid value, a retry gives the same result: report it.

An attempt journal that is not available does not reject. If it is not available for the initial save of the attempt, the result is an `UnpublishedWriteReceipt` with the cause `attempt-journal-unavailable`. Only that save gives this cause. If the journal cannot keep the final outcome after a retained publication, the receipt stays a `RetainedWriteReceipt` and the attempt stays pending. A later recovery sweep or `reconcile` finalizes it.

### How long `reconcile` keeps an answer

`warp.as(writer).reconcile(attempt)` does not consume its answer ([#1074](https://github.com/git-stunts/git-warp/issues/1074), maintainer rulings of [2026-12-02](https://github.com/git-stunts/git-warp/issues/1074#issuecomment-7371560558) and [2026-12-03](https://github.com/git-stunts/git-warp/issues/1074#issuecomment-7384841037)). Ask as many times as you like, from the same `Warp` or after you reopen it. An unresolved attempt gives an indeterminate answer, or an unretained answer that names the attempt, until it is resolved. A final answer comes back the same on every ask. A final answer is one of these receipts:

- `RetainedWriteReceipt`
- `UnpublishedWriteReceipt`
- `UnretainedWriteReceipt` with `attempt` set to `null`

`execute`, an earlier `reconcile` or a recovery sweep can finalize an attempt. All three keep the final outcome in the same way. `warp.as(writer).attempts()` lists the attempts that `reconcile` can answer for that writer: first the unresolved attempts in attempt-id order, then the final outcomes in the order they were finalized. Listing and asking do not consume or reorder an answer. The first granted `attempts` or `reconcile` of a `Warp` runs a recovery sweep, however, and that sweep can finalize unfinished attempts: this adds final outcomes, and can evict the oldest one.

The attempt journal is local to the clone and keeps each graph's attempts in two sets:

- **Unresolved attempts** are recovery obligations. Retention never counts or evicts them. A sweep or a `reconcile` resolves them.
- **Final outcomes** are bounded evidence. Each final outcome gets the next number of a persisted finalization sequence, in the same atomic update of the ref `refs/warp-local/<graph>/write-outcomes` that saves it. After that update, the journal evicts the outcome with the lowest sequence number for as long as it holds more than 4,096 final outcomes, or more than the byte budget.

Retention counts events, not time. An answer becomes unavailable when the later final outcomes of the same graph in the same clone reach 4,096 records, or when their record blobs need more than 256 MiB together, whichever comes first. Records reach 5 MiB each, so an answer can become unavailable after about 51 later outcomes of that size; at the 100 KiB of a 400-intent write it is about 2,600. The count of later attempts alone does not tell you how long an answer stays. No clock, TTL, read or custody state changes this. Another clone has its own journal and its own window, so the window is not the same in all clones.

One finalized record can hold at most 5 MiB (5,242,880 bytes) of encoded data, the most that the journal decodes. The record blobs of all kept outcomes can hold at most 256 MiB together; retention evicts the oldest outcomes to stay within it. The 256 MiB covers record blobs only: the ledger's trees add about 100 bytes for each kept outcome, and replaced trees and evicted blobs stay on disk as garbage until Git collects them. A write records each intent's occurrence, so a batch of 400 intents with long subjects makes a record of about 100 KiB.

`execute` works out the largest size that the write's finalized record can have if the write publishes, before it saves anything or publishes. If that size is over 5 MiB, `execute` returns an `UnpublishedWriteReceipt` with cause `write-outcome-too-large`, and nothing is saved or published. Split the write into smaller writes. So a write that publishes can always keep its final outcome: no finalization is refused for its size, and no attempt is left unresolved because of it.

An unpublished outcome keeps its cause whole, however long. A revocation cause from your access port (`access-denied: <cause>`) is not shortened or replaced. It counts toward its record's size. In the rare case that a write which never published has a cause that makes its record over 5 MiB, the journal refuses to keep that outcome. The attempt then stays unresolved until a sweep finalizes it with custody's own cause, `attempt-cancelled`. The receipt that `execute` returned keeps the long cause.

If keeping a final outcome fails after a write published, for example because the ledger update kept losing to other processes, the receipt is still correct. The attempt stays unresolved: `attempts()` lists it, and `reconcile` answers it and then keeps the outcome. You do not need a logger to see this. An unretained outcome's record also keeps its commit, so a later sweep or `reconcile` checks it in a few reads, however far the writer chain has moved.

Records saved by earlier builds (layout 2) are read as unresolved attempts. They get no outcome until `reconcile` or a sweep works one out from the evidence. An unavailable custody store does not give such a record an outcome.

The receipt tells you how much is known about the write:

| Evidence available | Receipt |
| --- | --- |
| Publication and settlement verified | `RetainedWriteReceipt`, a final outcome. |
| Publication verified; settlement known to be absent | `UnretainedWriteReceipt`. It is final when `attempt` is `null`. |
| Publication verified; settlement indeterminate | `IndeterminateWriteReceipt` whose `publication` names the commit. Not final: ask again. |
| Publication indeterminate | `IndeterminateWriteReceipt` whose `publication` is `null`. Not final: ask again. |

A retained final outcome needs custody to show its Coordinate again. While custody cannot, `reconcile` answers indeterminate and keeps the outcome, so a later ask can give the retained receipt.

The outcome ledger is clone-local and nothing signs it, so `reconcile` does not trust a kept outcome on its word. Before it gives a final receipt, it checks the outcome against custody and the writer chain, and only reads them. A retained outcome must name the attempt's own Coordinate and the commit that custody retained. An unretained outcome needs the attempt's own commit on the writer chain. For `evidence-too-large` or `evidence-undecodable`, custody must hold no settlement, and settling the record's core must give that same reason now; `reconcile` works this out without writing. A kept `settlement-conflict` outcome is never final: see the settlement conflict limit below. An unpublished outcome needs custody to show that its publication failed, or the writer chain to show the other patch that took its place, or custody to show that the attempt was cancelled or never reserved. For those last two, custody does not record why, so the cause is checked by family: a cancelled attempt allows `attempt-cancelled`, `authority-changed`, a cause that starts with `access-denied: ` or with `retention-refused-`; an attempt that custody never reserved allows `retention-capacity-exhausted` or a cause that starts with `retention-refused-`. Inside a family, custody cannot tell one revocation or refusal cause from another. Not finding a commit is never evidence that a write did not publish. While custody or the chain cannot be read, `reconcile` answers `IndeterminateWriteReceipt` and keeps the outcome; ask again later. When they contradict the kept outcome, `reconcile` rejects with code `E_WRITE_OUTCOME_EVIDENCE_MISMATCH`: the ledger entry is altered or corrupt. The write may or may not have published. Treat its outcome as unknown, as for an evicted outcome: do not submit the intent again until a read of the graph shows that its effect is absent. Keep the entry, and report it. A sweep keeps the pending record of an attempt whose kept outcome the evidence does not establish.

Settlement conflict limit ([#1074](https://github.com/git-stunts/git-warp/issues/1074) review F-27(1), maintainer ruling): when custody already holds a different core for an attempt, custody and the writer chain cannot show which races are true, and the attempt record that holds the races can be altered. So git-warp never gives a final receipt for a settlement conflict. `execute`, `reconcile` and the sweep answer `IndeterminateWriteReceipt` with `requirement` set to `retention-unavailable`; its `publication` names the commit when the writer chain verified it. Nothing is finalized. The pending record stays and keeps that commit, so a later `reconcile` asks custody again. If custody then holds no settlement, the attempt can still settle and give a final receipt. While custody holds the other core, every later `reconcile`, sweep and reopened Warp gives the same `IndeterminateWriteReceipt` with that commit and no races, and the record stays ([#1074](https://github.com/git-stunts/git-warp/issues/1074) review F-45). This build cannot tell an honest conflict from an altered record, so such an attempt does not get a final answer. A record that does not match the core custody retained, and that names no commit the writer chain verifies, is altered or corrupt: `reconcile` rejects it with `E_WRITE_CORE_MISMATCH`, and the record stays. A kept `settlement-conflict` outcome from an earlier pre-release build, or from an altered ledger, is never answered as final either: `reconcile` answers indeterminate and names the verified commit, or rejects with `E_WRITE_OUTCOME_EVIDENCE_MISMATCH` when custody holds the core that the record rebuilds, or holds no settlement.

### When `reconcile` returns `null`

`warp.as(writer).reconcile(attempt)` returns `null` when it reads no record and no final outcome of the attempt for that writer. `null` is not evidence that the attempt failed or that it never committed. On some paths to `null` the write published, and the result does not tell you which path applies. Find the path in this table, then do its action. If you cannot tell which path applies, do the action of the row for an evicted outcome. The probes that found these paths are in [#1113](https://github.com/git-stunts/git-warp/issues/1113).

| Path to `null` | Can the write have published? | What the caller does |
| --- | --- | --- |
| This repository holds no record of the attempt for this writer. Its record names another writer, also when the record is in a layout that this build does not read ([#1072](https://github.com/git-stunts/git-warp/issues/1072)). Or no record of the attempt was ever saved for this graph in this repository. | Not from a record in this repository. A receipt from another clone can name a write that published there. A write of another writer can have published. | Nothing for this writer in this repository. Make sure that you pass the `attempt` of a receipt that this writer's `execute` returned for this graph in this repository. If the receipt came from another clone, ask in that clone. |
| The access port gives the writer no grant when it calls `reconcile`. | Yes. The denied call does not remove the record. | Call `reconcile` again after access is restored. Meanwhile a sweep can finish the attempt; it keeps the final outcome, which `reconcile` then gives. If `reconcile` returns `null` again, do the action of the row for an evicted outcome. |
| Retention evicted the final outcome, because the later final outcomes of this graph in this clone reached 4,096, or needed more than the 256 MiB byte budget. Or someone deleted the attempt ref or the `write-outcomes` ref by hand, for example with `git update-ref -d`. | Yes or no. Nothing tells the caller which. The final receipt is lost. | Treat the outcome as unknown. Do not submit the intent again until a read of the graph shows that its effect is absent. |
| The record is under `refs/warp/<graph>/write-attempts/`. Only pre-release builds of `main` saved records there, and this build does not read that location. | Yes or no. The record stays and keeps the answer. | Do the procedure in [Finish in-flight refs from pre-release builds](../topics/sync.md#finish-in-flight-refs-from-pre-release-builds). Then call `reconcile` again. A sweep can finish a moved record that has no `reported` mark, also inside that same call; it keeps the final outcome, which `reconcile` then gives. If `reconcile` returns `null`, do the action of the row for an evicted outcome. |

The `reported` mark tells a sweep that a caller holds a receipt that says to ask again. It no longer decides whether the answer is kept: a sweep that finishes an attempt keeps its final outcome, and `reconcile` gives that outcome. A commit that a record names is never trusted on the record's word: `reconcile` and the sweep settle custody with it only after the writer chain shows that it is the attempt's own commit. A record that names another commit answers `IndeterminateWriteReceipt` and stays.

- Before `execute` returns an `IndeterminateWriteReceipt`, or an `UnretainedWriteReceipt` that names an `attempt`, it saves the attempt record again with a `reported` mark. `reconcile` does the same before it returns an `UnretainedWriteReceipt` that names an `attempt`, and that save also keeps the attempt's commit. A sweep does not finish a marked record that names no commit. It does finish a marked record that names its commit: it checks the commit on the writer chain first, and keeps the final outcome that it reaches.
- The mark is saved only while the record is still unresolved. The save replaces the record only if the record has not changed since it was read. If a concurrent sweep finalized the attempt meanwhile, the save does nothing, and the final outcome stays.
- If the save fails, for example because a lock on the attempt ref stays (see below), the receipt is still correct, but the record has no mark. A sweep can then finish the attempt. A sweep runs once in each `Warp`, in its first granted `execute`, `reconcile` or `attempts`, and it can finish the attempts of any writer of the graph in this repository. That `Warp` can be in another process. The sweep keeps the final outcome, so `reconcile` still gives it until retention evicts it.
- A process that stops between the mark and the return leaves a marked, unresolved record. `attempts()` lists it, and `reconcile` answers it.
- A concurrent `git gc` can make the save fail through a lock on the attempt ref: while it packs refs, it holds a short lock on each loose ref that it moves into the `packed-refs` file. git-warp retries the ref update for a short time. If the lock on the attempt ref stays for longer, the mark is not saved. In the #1113 probes, on the code of 2026-11-08, a lock that the probe held did this. Loops of real `git gc` and `git pack-refs` runs did not cause a `null` in 450 `reconcile` calls and 50 marks. That does not prove that a lock never stays for longer than the retries, for example in a large repository.

`Warp` has no read until [#1052](https://github.com/git-stunts/git-warp/issues/1052). Until then, read the graph through `Runtime.open()` and `lane.observe()`, as [Observe bounded values](../topics/getting-started.md#observe-bounded-values) shows. A read shows whether the effect of the intent is in the graph, not which write made it: another write, of this writer or of another writer, can have made the same change. An absent effect also does not prove that the write did not publish: a later write can have undone it. Submit the intent again only if it is still correct for what the graph holds now.

A rejection is not a path to `null`. `reconcile` rejects when it cannot read what it needs, for example:

- a store read fails;
- the record of this writer is in a layout that this build does not read (`E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED`), or the record names no writer that this build can read, which refuses every writer;
- the record does not match what custody retained and names no commit that the writer chain verifies (`E_WRITE_CORE_MISMATCH`).

### Warnings from the write path

The logger that you give to `Warp.open` hears these warnings ([#1107](https://github.com/git-stunts/git-warp/issues/1107)). Without a logger, git-warp prints nothing. The `code` field tells you which warning it is. [Pack maintenance](#automatic-geometric-repack) has its own codes.

| `code` | What happened | What to do |
| --- | --- | --- |
| `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED` | The recovery sweep skipped attempt records in a layout that this build does not read. `count` and `refs` cover the ones that this sweep read. | Find the layout version of each ref: call `reconcile` with its attempt id, as the writer of that attempt. The error message gives the version and the action. For version 1, delete the ref with `git update-ref -d <ref>` in the repository that holds the graph. This abandons the answer of that attempt and cannot be undone; the write may have published. For a newer version, keep the ref and finish the attempt with the build that wrote it. For any other version, keep the ref and report it. |
| `E_WRITE_CORE_MISMATCH` | The recovery sweep met attempt records that do not match the receipt core that custody retained for them. `count` and `refs` cover the ones that this sweep read. The records are altered or corrupt. | Keep the refs and report the warning. |
| `E_CONE_STORE_UNAVAILABLE` | `execute` returned an `UnpublishedWriteReceipt` with `cause` `write-basis-unavailable` or `write-premise-unavailable`. `error` gives the store failure behind it. | Correct the failure that `error` names, for example a held Git lock. Then submit the intent again. |

A `Warp` gives each of the two sweep warnings at most once. One warning counts and names at most 64 refs, because a sweep reads a bounded page. `count` is not the total in the clone. If the clone holds more, a later `Warp` names others. The `E_CONE_STORE_UNAVAILABLE` warning comes with each write that meets the failure.

## Failure model: process termination, not power loss

A `Warp` write recovers from the termination of its process. It is not hardened against power loss or an operating-system crash (maintainer ruling on [#1077](https://github.com/git-stunts/git-warp/issues/1077), 2026-12-04). These terms do not mean the same thing:

| Term | What it means here |
| --- | --- |
| Published | The patch commit is on the writer's ref |
| Persisted (saved) | Git wrote the object or ref, and another process reads it |
| Process-crash recovery | After the writing process is killed after it saved its attempt record, a reopened `Warp` lists the attempt with `attempts` and answers it with `reconcile`, the same way on each ask |
| Power-loss durability | What a write keeps after the machine loses power before the operating system writes its cache to disk. git-warp does not claim it |

What supports process-crash recovery: real child processes, killed with SIGKILL after their attempt arms, are recovered by a parent process. The witnesses are in `test/integration/application/Warp.writes.crash.integration.test.ts`. They kill at three points: armed, published, and settled. A seeded run of 50 child writes kills each at a random one of the three points or lets it finish (seed 1077: 37 killed, 13 finished). The real SIGKILL witnesses cover only these three points, each after arm. Before arm, only single-process tests cover the case, and they simulate the crash instead of killing a process.

Why that is not power-loss durability:

- git-warp writes its objects as loose objects and its refs as loose refs. The objects are patch commits, custody objects, and attempt-journal and outcome-ledger blobs and trees.
- git-warp sets no `core.fsync` and changes no repository configuration.
- Git's platform default is `core.fsync=committed,-loose-object`, which hardens packs only (git-config(1), `core.fsync`). It does not harden loose objects or refs. On macOS the default `core.fsyncMethod` is `writeout-only`.
- A process-kill test shows only process-crash recovery. The kernel keeps the page cache when a process dies, so the test cannot show what survives a power loss. An `fsync` setting alone does not show it either.

`test/integration/application/Warp.writes.fsyncConfiguration.integration.test.ts` reads the configuration of a repository that a `Warp` has written to. It checks that git-warp left `core.fsync` and `core.fsyncMethod` unset. An operator may set `core.fsync`. git-warp neither tests nor claims that doing so gives power-loss durability. [#1319](https://github.com/git-stunts/git-warp/issues/1319) investigates publication ordering, hardening, recovery and its cost.

## Storage incidents

Derived materialization repair may remove invalid entries; it cannot recreate missing bytes. Physical cache/page residency belongs to git-cas. Preserve WARP writer refs and content objects before attempting storage recovery.

Do not move an authoritative writer ref backward without an isolated rehearsal, an additive recovery ref, and an exact replay plan.

### A read fails with `E_SHALLOW_HISTORY`

The repository is a shallow clone (`git fetch --depth` or `git clone --depth`), and the read or write needs a patch below its cut ([#1677](https://github.com/git-stunts/git-warp/issues/1677)). The error names the last commit that the clone has, the parent that it does not have, and the command that fetches the rest. Put your remote in place of `<remote>`:

```bash
git fetch --unshallow --refmap= <remote> refs/warp/<lane>/writers/<writer>
```

Keep the empty refmap option of this command. With it, the command moves no local ref. Without it, Git also updates the refs that `remote.<remote>.fetch` maps. If that refspec starts with `+`, for example `+refs/warp/*:refs/warp/*`, Git moves the writer ref back to the one of the remote, and the patches that you did not push are lost.

`git warp doctor` reports the same cut as the `whole-history` finding, with the code `HISTORY_SHALLOW`.

A shallow clone can still do what does not need the older patches:

- read from a checkpoint or a cone basis that came with the clone and is not older than the cut;
- answer a sync request for patches above the cut;
- write as a `Warp` writer, when the clone also has the cone basis and the allocation floor of that writer.

It writes no checkpoint, coverage anchor, cone basis, or audit record from a cut history.

v20.0.0 and earlier do not have this check. They read a cut history as a whole one, and `repair` saves a checkpoint from it. That checkpoint stays wrong after the rest is fetched. If you ran v20.0.0 in a shallow clone, fetch the whole history first. Then do one of these:

- Migrate the clone to v21. The [migration](../migrations/v21/README.md) builds the checkpoint again from the whole history, and refuses a clone that is still shallow.
- To stay on v20.0.0, remove the two derived refs, then repair. The second ref is the materialization cache of every Lane in the repository, so repair each Lane:

  ```bash
  git update-ref -d refs/warp/<lane>/checkpoints/head
  git update-ref -d refs/cas/caches/git-warp/materializations
  git warp repair --repo . --lane <lane> --action materialization
  ```

### A cone write refuses with `E_CONE_LAYOUT_UNSUPPORTED`

A clone that ran unreleased v21 code can hold a cone head in a record-trie layout that this build does not read. A write to that lane then throws `E_CONE_LAYOUT_UNSUPPORTED` and stores nothing. Reads through that head also refuse. Layout 11 ([#1678](https://github.com/git-stunts/git-warp/issues/1678)) says that each record holds the clears that a concurrent write overruled. It replaces the unreleased layouts 7, 8, 9 and 10 without a compatibility reader: a layout-10 head can lack such clears, a layout-9 head also has no presence blocks and a layout-8 head also has no edge posting lists, so this build does not read them.

Preserve the ref named in the error. A refusal during retained enumeration can name the whole retained ring. This archive-first procedure rebuilds a layout-6, layout-7, layout-8, layout-9 or layout-10 **lane head**. Use it on an independent offline copy of the repository. Keep the original repository and its refs available. The procedure archives the live lane head and pins verbatim copies of the retained and strand basis refs. It can rebuild the lane head while those bases still point to the old layout. Reads of those old bases still give `E_CONE_LAYOUT_UNSUPPORTED`.

The same procedure rebuilds a layout-11 lane head that refuses with `E_DERIVED_BASIS_REBUILD_REQUIRED`: a head with no `admission` line in its layout marker, or a head that has the line but no `witness` blob ([#1501](https://github.com/git-stunts/git-warp/issues/1501)). No read or write rebuilds such a head by itself; it refuses until the head is archived. The transaction refuses any other head. Retained and strand bases of that kind are pinned, not rebuilt, and reads of them still give `E_DERIVED_BASIS_REBUILD_REQUIRED`.

Set `REHEARSAL` to the copy's repository path and `LANE` to the lane name. Move the old head to a recovery ref and pin the retained and strand basis trees in one Git transaction. The transaction verifies the original ref values before it writes the recovery refs.

<!-- cone-layout-11-archive-head -->
```bash
set -euo pipefail

cone_prefix="refs/warp/${LANE}/cone"
recovery_prefix="refs/warp-recovery/${LANE}"
head_ref="${cone_prefix}/head"
archive_ref="${recovery_prefix}/cone-head"
old_head=$(git -C "$REHEARSAL" rev-parse --verify "$head_ref")
layout=$(git -C "$REHEARSAL" cat-file blob "${old_head}:layout")
if ! grep -Eq '^layout ([6789]|10): ' <<<"$layout" \
  && ! { grep -q '^layout 11: ' <<<"$layout" && ! grep -q '^admission ' <<<"$layout"; } \
  && ! { grep -q '^layout 11: ' <<<"$layout" && ! git -C "$REHEARSAL" cat-file -e "${old_head}:witness" 2>/dev/null; }; then
  printf 'Refusing to archive %s: the head is not layout 6/7/8/9/10, pre-epoch layout 11, or layout 11 without a witness blob\n' "$head_ref" >&2
  exit 1
fi
evidence=$(git -C "$REHEARSAL" for-each-ref \
  --format='%(refname) %(objectname)' "${cone_prefix}/retained" "${cone_prefix}/strands/")

{
  printf '%s\n' start
  printf 'create %s %s\n' "$archive_ref" "$old_head"
  while read -r ref oid; do
    [[ -n "$ref" ]] || continue
    printf 'verify %s %s\n' "$ref" "$oid"
    printf 'create %s %s\n' "${recovery_prefix}/cone-${ref#"${cone_prefix}/"}" "$oid"
  done <<< "$evidence"
  printf 'delete %s %s\n' "$head_ref" "$old_head"
  printf '%s\n' prepare commit
} | git -C "$REHEARSAL" update-ref --stdin
```

Open the copy with the layout-11 build and run an existing live bounded read on the lane. The ordinary lane advance rebuilds the cone once from the writer chains, edge posting lists, presence blocks and overruled clears included, and publishes the new derived head after the fold completes. If the lane has no writer tips, the read can serve the empty basis without publishing a head. Check the result and confirm that writer refs and custody evidence still resolve. Compare the retained and strand refs to their recovery copies. If interrupted after the transaction, keep the recovery refs and repeat the live read. The writer chains are still available for the next fold. Keep the original repository and the recovery refs until the recovered copy is verified.

A manifest pin made in layout 7, layout 8, layout 9 or layout 10 stays bound to that layout. Resolving it against the layout-11 manifest gives `E_RETAINED_MANIFEST_MISMATCH`. After checking the replayed history, make a new pin to the same ordinal under the layout-11 manifest. See [Upgrade and recovery](../topics/retained-manifests.md#upgrade-and-recovery).

### Frontier-relative cone recovery, `E_DERIVED_BASIS_REBUILD_REQUIRED`, and current/historical read costs

Pre-epoch cone bases (`cone/head`, `cone/retained`, strand cone heads), checkpoints, materializations, and snapshot-cache entries that predate `add-dot-ownership/1` fail closed with `E_DERIVED_BASIS_REBUILD_REQUIRED` before reading protected derived records ([#1132](https://github.com/git-stunts/git-warp/issues/1132), [#1478](https://github.com/git-stunts/git-warp/issues/1478)–[#1484](https://github.com/git-stunts/git-warp/issues/1484)). A current-layout cone basis tree that carries that epoch but has no `witness` blob (a basis written before [#1501](https://github.com/git-stunts/git-warp/issues/1501)) fails closed with the same code. The refusal does not repair itself: every read and write through that basis refuses until an operator archives the head with the [archive-first procedure](#a-cone-write-refuses-with-e_cone_layout_unsupported), which accepts such a head. Unsupported older cone layouts (Layout 6, Layout 7, Layout 8, Layout 9 and Layout 10) fail closed with `E_CONE_LAYOUT_UNSUPPORTED` (see [A cone write refuses with `E_CONE_LAYOUT_UNSUPPORTED`](#a-cone-write-refuses-with-e_cone_layout_unsupported) for the archive-first lane-head recovery transaction). Rebuild obsolete pre-epoch checkpoints via `git warp repair --repo <repo> --lane <graph> --action materialization` ([Prepare a bounded basis](#prepare-a-bounded-basis), `GitCheckpointRebuild`). No CLI command or public package-entrypoint API exposes internal cone-derivation services yet (pending [#1052](https://github.com/git-stunts/git-warp/issues/1052)); to recover a clone holding unreleased pre-epoch or witness-less cone refs today, archive the prior derived refs and rebuild the lane head from authoritative writer history (as in [A cone write refuses with `E_CONE_LAYOUT_UNSUPPORTED`](#a-cone-write-refuses-with-e_cone_layout_unsupported), re-pinning any pins that refuse with `E_RETAINED_MANIFEST_MISMATCH`). Internally, the recovery substrate enforces five invariants:

- **Immutable frontier-relative derivation (`refs/warp/<graph>/cone/derivations/<id>`):** `FrontierDerivationService` validates `[0..H]` from genesis (ignoring unverified checkpoints), anchors the derived tree under `refs/warp/<graph>/cone/derivations/<id>`, and extends `H -> H'` boundedly over uncovered writer deltas without holding native OS writer locks.
- **Archive-first single-ref CAS promotion:** `GitConeDerivationPromoter` archives the prior `cone/head` under `refs/warp-local/<graph>/basis-archive/*` (while `refs/warp/<graph>/cone/retained` keeps bounded captured bases) before updating `cone/head` in one atomic compare-and-swap. Over a verified existing `cone/head`, dominated (`H < H_current`) and incomparable (`H || H_current`) candidates are refused without regressing `cone/head` (resolve incomparable frontiers by extending a witnessed derivation at `H_current` to the join target `H_current ⊔ H`); when the existing head is pre-epoch (`E_DERIVED_BASIS_REBUILD_REQUIRED`), the promoter treats that admission failure as an absent verified basis, archives the pre-epoch ref, and publishes the verified candidate via CAS without frontier comparison against the unverified head.
- **Current-read bracketing and noninterfering retry budgets:** Current Optic reads enumerate `refs/warp/<graph>/writers/*` strictly (refusing nested or malformed refs with `E_INVALID_WRITER_REF_NAMESPACE`), enforce two-pass monotone bracketing (`T_1 === T_2`), and refuse vanished writer refs with `E_WRITER_REF_DELETED` (reads remain unavailable and repeating the read does not restore the ref; recover by restoring the deleted writer ref, for example by fetching from a peer holding that writer chain; materialization repair does not restore a writer ref, so the next current read refuses again). Retries and incremental extensions share one cumulative `AcquisitionAndExtensionGuard` budget that stays completely isolated from `OpticReceipt.records` and `OpticReceipt.bytes`, preserving observer-relative noninterference.
- **Declared `O(1)` retained historical reads:** Historical reads by retained `Coordinate` or `derivationId` resolve directly from retained cone objects in `O(1)` without running `for-each-ref` or falling back to `[0..H]` replay. Raw lane-revision lookups (`target.kind === 'revision'`) verify lane provenance by scanning `refs/warp/<graph>/cone/` (`O(|cone refs|)` via `for-each-ref`) without falling back to `[0..H]` replay. Missing, evicted, or unproven historical bases fail closed with `E_HISTORICAL_BASIS_UNAVAILABLE` and zero charges.
- **GC envelope and layout cutover:** Keep all derivation, archive, and retained refs inside the [Git GC maintenance envelope](#git-gc-maintenance-envelope). The current layout (the bounded directories of [#1347](https://github.com/git-stunts/git-warp/issues/1347), the persisted whole-basis `witness` blob of [#1501](https://github.com/git-stunts/git-warp/issues/1501), the edge posting lists of [#1437](https://github.com/git-stunts/git-warp/issues/1437), and the presence blocks of [#1293](https://github.com/git-stunts/git-warp/issues/1293)) rebuilds unsupported older cone layouts in a single deterministic genesis derivation pass without mutating writer refs.

**A host state-snapshot cache keeps its pre-epoch snapshots.** `git warp repair --repo <repo> --lane <graph> --action materialization` does not open or clear a state-snapshot cache that a host configures (a `WarpStateCachePort` given by the host or its storage provider; the default Git storage has none). A runtime with such a cache reads the cached snapshot first: `createCheckpoint()` uses the snapshot at the exact frontier, and checkpoint loading uses the cached checkpoint head. A pre-epoch snapshot in either place refuses with `E_DERIVED_BASIS_REBUILD_REQUIRED` again after the repair (`src/domain/services/controllers/CheckpointController.ts`). git-warp has no operation that empties the cache: `WarpStateCachePort` has no delete operation, and `pruneEvictable()` keeps pinned snapshots, which include every checkpoint head. Before you retry `createCheckpoint()`, close the runtime and empty the cache store with the tools of the host that owns it. Then reopen the runtime and retry.

**Deleting `refs/warp/<graph>/cone/retained` drops raw-revision historical reads.** A raw lane-revision read (`target.kind === 'revision'`) proves that the revision belongs to the lane through `cone/head`, a derivation ref, or the retained ref (`src/infrastructure/adapters/GitCasRepositoryAdapter.ts`, `_verifyLaneRevision`). After the retained ref is deleted, a read of a revision that only the retained ref named fails closed with `E_HISTORICAL_BASIS_UNAVAILABLE` (reason `unproven-lane-revision`) and zero charges. A later capture retains only new revisions, so a new capture does not make the deleted entries readable again. This is a different refusal from `E_RETAINED_MANIFEST_MISMATCH`, which a manifest pin made under another layout gives (see [Upgrade and recovery](../topics/retained-manifests.md#upgrade-and-recovery)).

### A cone write or read reports `cone_directory_capacity`

The fold found a selection-directory record or an edge posting record that would exceed a codec limit. It returns `E_CONE_DIRECTORY_CAPACITY` and publishes nothing. The lane cone stays at its last basis. The writer chain keeps the patch named in the obstruction.

Layouts 8 and later split the directory into bounded buckets and branches, and layouts 9 and later store each edge posting list in the same way. Gaps in writer counters and growth in the total number of entries do not bring a supported history to the single-record ceiling from layout 7. If this guard fires, keep the writer history and the last published lane head. Report the lane, basis, and patch named by the obstruction so the fold can be diagnosed. Repeating the same fold against the same input can produce the same refusal. See [Directory capacity](../topics/retained-manifests.md#selection-blocks).

### A traversal fails with `traversal-physical-guard-exceeded`

One page of a positive-depth traversal opened 100,000 cone records ([#1437](https://github.com/git-stunts/git-warp/issues/1437)). The read fails and publishes nothing. The limit is internal: no option sets it, and no receipt reports how many records a page opened.

The grant's budget is charged for readings only, so a page can do storage work that the budget does not count. An edge to a removed node costs two record reads and gives no reading. A request with many labels opens one list for each label, direction and expanded node.

Ask for a smaller page, fewer labels or a smaller depth. If a small page of a plain request still fails, report the lane, the origin, the request and the basis so the lists can be diagnosed. Do not rebuild the cone for this failure: a rebuild writes the same lists.

### A selection fails with `selection-physical-guard-exceeded`

One page of `nodesWith` or `edgesWith` opened 100,000 cone records ([#816](https://github.com/git-stunts/git-warp/issues/816)). The read fails and does not complete. Readings that the page gave before the failure are not a whole answer. No option sets the limit, and no receipt reports the count.

A page walks the marked positions until it has its nodes and one more. At each position it probes one block for each key, and it reads the address pages of every add of a node that it finds. A graph with very many writers or nodes, and keys that few nodes share, can use the limit before the page is full. A smaller page does not help in that case, because the walk to the next node stays the same. It helps only when a page returns tens of thousands of nodes.

Nodes that were added again in turn can also use the limit. A page keeps what it decided about recent nodes, up to 65,536 adds together. When the nodes in turn hold more adds than that, the page reads and scans their records again. A page over 5,000 nodes that were each added 24 times in turn reached the limit. Two nodes with 33,000 adds each, in turn, stayed below it but took 27 seconds. An edge is met once for each writer that added it. When one writer adds an edge again, that costs nothing more, but edges that many writers added in turn have the same effect. A page over 5,000 edges that 24 writers each added reached the limit; with 12 writers it completed.

An `edgesWith` page that names only a label opens the record of each removed edge with that label. It also reads the nodes of each edge that it meets. So tens of thousands of removed edges, or of edges that lost a node, between two present ones can use the limit. A property key or `content` in the selection skips the removed edges, but not the edges that lost a node.

Report the lane, the request and the basis. Do not rebuild the cone for this failure: a rebuild writes the same blocks.

### A read reports `cone_shared_dot`, `cone_recovery`, or `cone_writer_diverged`

A failed Optic read gives the cause of a cone obstruction and no storage instruction. The same obstruction on a write gives the cause and a repair hint. Use the cause to find the entry below.

- **`cone_shared_dot`:** several elements share a dot that a remove names, so the lane cone cannot advance. No supported duplicate-dot repair exists. A retry gives the same result. The v21 migration guide describes the lane state under [Collateral deletion](../migrations/v21/README.md).
- **`cone_recovery`:** a value that the lane evicted could not be recovered from its patch. The obstruction has two causes, and the read reports both with this one reason:
  - The patch history is unavailable. Check that the writer chain of the lane resolves to its tip. If it does not, restore that patch history, for example with a fetch from a peer that holds the writer chain, then retry. A historical read reports this condition as `E_HISTORICAL_PATCH_UNAVAILABLE`.
  - The patch is available, but it does not match the evidence that the lane recorded for the evicted value. Fetching the same patch does not change the result, and a retry gives the same obstruction. Keep the writer refs and the last published lane head, and report the lane and the read so the cause can be diagnosed.
- **`cone_writer_diverged`:** a writer chain no longer extends what this clone folded. Delete the clone-local cone head ref of the lane so that the lane folds again from the writer chains. Keep the writer refs. Close every open `Warp` handle on the repository, reopen it, and then retry. A retry on an open handle can reuse the cached fold and repeat the obstruction. Follow [Prepare a bounded basis](#prepare-a-bounded-basis) and keep the refs inside the [Git GC maintenance envelope](#git-gc-maintenance-envelope).

The read receipt does not name the writer, commit, dot, or patch of the obstruction. For each obstructed read, the logger given to the `Warp` gets one record at warn level with the message `A read was obstructed` ([#1520](https://github.com/git-stunts/git-warp/issues/1520)). Its `cause` is the cause on the receipt, and its `detail` names the instance: for example the writer id and commit ids, or the dot and the patch. The record also names the graph, observer, purpose, and question. A host that sends its logs off the machine sends these identifiers too. If no logger is configured, the detail is not recorded.

### A removed element is alive again after sync

Use this procedure when all of these are true:

- The host received patches through `syncWith`. Sync writes no writer ref, so those patches are not in the host's writer refs.
- On that host a removed node or edge reads as alive, while a host that holds every writer ref reads it as removed.
- An earlier version (v20.0.0, or a v21 build before [#1153](https://github.com/git-stunts/git-warp/issues/1153)) ran `materialize()` on the host after the sync, and stored a state without the tombstone in a retained materialization or a checkpoint. This is true whether that materialize ran before or after the add arrived.

The procedure is verified on Git storage in the default configuration, for nodes and for edges:

1. Close the runtime hosts that use the repository.
2. From a peer that has them, fetch the writer refs of every writer whose patches this host received through `syncWith`. For example: `git fetch <peer> 'refs/warp/<graph>/writers/*:refs/warp/<graph>/writers/*'`.
3. Reopen the hosts and run `materialize()`. The remove replays from history, so `materialize()` and `hasNode` report the element removed. The next `createCheckpoint()` stores the tombstone.

You do not need to delete `refs/warp/<graph>/checkpoints/head` or `refs/cas/caches/git-warp/materializations`. Do not use the [#1119](https://github.com/git-stunts/git-warp/issues/1119) procedure (delete those two refs, then materialize) on such a host: it rebuilds the state from the writer refs, which do not hold a patch that arrived only through sync, so the element stays alive. Custom state-snapshot caches and HTTP sync were not tested. The CHANGELOG entries for #1119 and #1153 give the background.

## Bun and Deno test image ownership

The Bun and Deno test images (`docker/Dockerfile.bun` and `docker/Dockerfile.deno`) run their tests as an unprivileged user, `warp` and `deno`. That user and its group own every path under `/app`. The images do not use a recursive `chown` for this: the user owns `/app` before the first copy, each copy into `/app` names the owner (`COPY --chown=warp:warp` or `COPY --chown=deno:deno`), and each `RUN` after that runs as the user. The last build step searches `/app` for a path with another owner; if it finds one, the build fails and the message names the path. When you add a build step that writes under `/app`, put it after the `USER` line. A recursive `chown` at the end of the build took 21 s in each image in CI and stored `node_modules` in a second image layer. `test/unit/scripts/docker-source-context.test.ts` pins the rule and runs the ownership check against a directory tree.

## Deno consumer smoke

Run `npm run test:deno:smoke` for one installed public consumer in the COPY-based Deno image. The command builds the current npm tarball, installs it outside the checkout inside the container, then imports the public API, writes a node, prepares its materialization through the installed CLI, observes it from a fresh Deno Runtime and closes both Runtimes. Import, admission, observation or cleanup failures return a nonzero exit. No host repository or Git directory is mounted. The first image build and dependency installation still take time; this selects a small smoke operation rather than the full `npm run test:deno` matrix.

## Docker jobs on hosted runners

`scripts/RunDockerTestContainer.sh` leaves the test image in place when it ends on a GitHub-hosted runner: when `RUNNER_ENVIRONMENT` is `github-hosted`, it calls `docker compose down --timeout 10`, and not `docker compose down --timeout 10 --rmi local`. GitHub deletes the runner when the job ends, and the removal of the 3 GB image took about 11 s in each of the 12 calls of a CI run. On any other runner the script removes the image, as before. `test/unit/scripts/docker-artifact-export.test.ts` holds the cases.

Each CI job that builds the test image sets up Buildx with `cleanup: false` (`.github/workflows/ci.yml` and `.github/workflows/scale.yml`). The default post step of `docker/setup-buildx-action` removes the builder, which took 10 to 13 s in each of the 10 Docker jobs of a CI run. GitHub deletes a hosted runner when its job ends, so the removal has no effect there. If you move one of these jobs to a self-hosted runner, set `cleanup: true` for that job: on a runner that outlives the job, each run would leave a BuildKit container behind. `test/unit/scripts/docker-gha-cache.test.ts` pins the setting and the hosted runner together.

In `.github/workflows/ci.yml` the same steps name the `docker` Buildx driver. The Docker Engine of the hosted runner uses the containerd image store (`docker info` reports `driver-type: io.containerd.snapshotter.v1`). With that store, the engine's own builder reads the Actions layer cache and builds into the daemon's image store. The default `docker-container` builder is pulled and booted in each job, and it hands each built image to the daemon as a tarball: 10 s and 24 s for the 3 GB test image. Two builds keep the container builder. `type-firewall-docker` keeps it on a push to `main`, because it writes the layer cache there and no pull request run can test that write. `.github/workflows/scale.yml` keeps it because it runs on a schedule only. If a Docker job fails with a cache backend error, the runner image no longer has the containerd image store: remove `driver: docker` from the steps.

## Self-hosted macOS admission runner

The macOS job of `.github/workflows/cross-platform-admission.yml` runs Node, Bun and Deno in sequence on one self-hosted runner with the labels `self-hosted`, `macOS` and `mac-node` when the event is trusted. Trusted events are `push`, `merge_group`, `workflow_dispatch`, and a `pull_request` whose head branch is in this repository and whose author is an `OWNER`, `MEMBER` or `COLLABORATOR`. Every other event, including every fork pull request, uses GitHub's hosted `macos-latest` runner. The `runs-on` expression makes this choice from event data only, so no step of a pull request can change it. A fork pull request can still edit the workflow file; the repository requires approval for workflow runs from all external contributors (`approval_policy: all_external_contributors`), and that approval is the control for that case. The workflow keeps `permissions: contents: read` and does not use `pull_request_target`. Two ephemeral runners serve these jobs, `mac-node` and `mac-node-2`, and each runner executes a single job at any moment, because agents also run Docker on the same host. A macOS job waits when both runners are busy. A job on a self-hosted runner does not restore or save the Actions npm cache: the `cache` and `package-manager-cache` inputs of `setup-node` are on only when `runner.environment` is `github-hosted`. Each runner keeps the npm cache of its user between jobs, so `npm ci` reads packages from the local disk and still checks each one against `package-lock.json`. With the Actions cache on, each job downloaded and unpacked an archive of that whole directory (2.4 GB when measured on 2026-12-22), which took 112 to 211 s and kept one CPU core of the host busy. To stop using the self-hosted runners, remove both from the repository settings: queued trusted jobs then wait for a runner with those labels, so also revert the `runs-on` expression. `test/unit/scripts/admission-runner-policy.test.ts` pins the expression and the trust rule.

## Where each check runs

A pull request needs one full CI run for each head. The `CI` workflow starts when a pull request to `main` opens, reopens or gets a new commit. An edit of the title or body starts only `Pull Request Body` and `PR Issue Reference`. Do not add the `edited` event to `CI`, and do not skip its jobs on that event: GitHub counts a skipped required job as passed. `test/unit/scripts/ci-workflow-events.test.ts` pins these rules. GitHub sends the same `edited` event when the base branch of a pull request changes, so a pull request that you retarget to `main` has no required checks until you push a commit, or close and reopen it. If gate 4k failed only because of the body, edit the body and choose **Re-run failed jobs** on the `CI` run.

| Place | Checks |
| --- | --- |
| pre-commit | scan of the staged files for machine-local paths, ESLint of the staged files, TypeScript policy check |
| pre-push | scan of the outgoing objects for machine-local paths |
| each pull request | static gates, unit tests with coverage, touched-line gate, integration, BATS, Bun, Deno, packed package and its size, links, issue reference, body gates, Axio observation |
| a pull request that changes their inputs | performance comparison, platform matrix |
| merge queue | the full CI, links, platform matrix |
| each push to `main` | the full CI without the touched-line gate, links, platform matrix, performance comparison |
| nightly | scale tests |
| release | the full CI on the tag, the release preflight, and a successful performance comparison of the exact `main` commit |

_Table 1. The place of each check._

Three workflows are not required checks and cost runner time on each pull request. Their place comes from the runs up to 2026-12-30:

| Workflow | Measured | Place |
| --- | --- | --- |
| `performance.yml` | About 5 min in one job; 5 failures in 1,622 runs. The latest was a heap ratio of 1.254 against a limit of 1.250. Run 50985013710 failed because `scripts/` did not compile. | Push to `main`, by hand, and pull requests that change the measurement, its limits or corpus, or the locked dependencies. No later push cancels a run on `main`, because a release needs the result of its exact commit. |
| `cross-platform-admission.yml` | Until #1662, 9 jobs of 28 to 105 s, median 5 min for the run; now 3 jobs, one for each operating system. 24 failures in 373 runs. In 8 of the 9 failures that were examined, a macOS cell for the self-hosted runner was cancelled before its first step. Run 50985013759 failed because `scripts/` did not compile. | Push to `main`, merge queue, by hand, and pull requests that change an infrastructure adapter, the verifier or the locked dependencies. |
| `axio-shadow.yml` | About 1 min; it only observes. | Each new head and each submitted or dismissed review, not an edit. |

_Table 2. Workflows that are not required checks._

The two compile errors are of the same head, and its `CI` run was green, because the compiler step in `type-firewall-static` had `continue-on-error`. Gates 1 and 1b now compile the source, the scripts and the tests, and a type error fails `type-firewall`. No step of `CI` may use `continue-on-error`.

## Time of a full CI run

The goal is less than 5 minutes from the start of a run to its last required check ([#1662](https://github.com/git-stunts/git-warp/issues/1662)). Measure the time to each required result, including the wait for a runner. A slow coverage shard delays the merge of all reports.

- The integration, BATS, runtime and coverage jobs each run `.github/actions/plan-ci-tests` on the event checkout. A failed plan fails the job. On a full run the coverage shards then switch to the exact commit they measure. On a docs-only run `test-docs-units` waits for `changes` to name the selected tests. `test-node (22)` and `coverage-threshold` read the plan of `changes`.
- The coverage and integration shards are planned from measured file times. [Coverage runs and threshold updates](coverage.md#measure-the-test-weights-again) tells how to measure again.
- A job that starts one test container builds only the system tools as an image. A second container installs the dependencies and builds the source at the same time, in a volume that becomes `/app` of the test container. Docker takes longer to pack them into image layers. The installed dependencies come from an archive in the Actions cache; `coverage-shard (1)` writes a new one when an input of the installation changes.
- `type-firewall-docker` builds one test image for the generated SDK and the v19 acceptance gates. The v19 step writes the layer cache on pushes to main.
- `type-firewall-packed` runs in parallel. It builds the distribution from the same checkout in its own container and installs the packed artifact in a clean consumer. The required `type-firewall` check requires both jobs to succeed, including on documentation changes.
- Bun and Deno run in one job, `test-runtimes`, because each more job can wait for a runner. The required checks `test-bun` and `test-deno` report its result. Its log names the runtime that failed.
- Of the coverage jobs, only `coverage-shard (1)` builds `dist/`, because only the tests of that shard read it.
- `coverage-threshold` merges the reports without the test image, because it runs no test.
- `npm run build` emits the JavaScript and the declarations at the same time. The declaration pass checks the types.

The account runs at most 20 hosted jobs at the same time, and all runs of all its repositories share them. One full CI run makes 20 jobs eligible to start at once, eight of them coverage shards and five of them integration shards, with two workers in each. So a second run at the same time waits for runners, and its time includes that wait. When you measure a run, report the wait of each job, which is the time from its creation to its start.

## Superseded CI runs

A new push to a pull request cancels the older CI run of that pull request, and the new run waits until the cancelled run has ended. A cancelled run ends only when none of its jobs still has to run. For this reason no job in `.github/workflows/ci.yml` uses `always()`: such a job also runs in a cancelled run, and it first waits for a runner. The aggregate jobs `type-firewall`, `test-node (22)`, `test-bun`, `test-deno` and `coverage-threshold` use `!cancelled()`. They run, and fail, when a job they need failed or was skipped. In a cancelled run they end at once with the conclusion `cancelled`, which does not pass a required check. Before this rule, a cancelled run kept the next run waiting for 114 s on average and 474 s at most (22 cancelled runs among 100 pull request runs, measured on 2026-12-22), and for 10 min 30 s in run 50985421466. `test/unit/scripts/ci-test-lanes.test.ts` pins the rule.

## See also

- [Locked dependency audit and reviewed tooling pins](dependency-audit.md)
- [Locked Bun test-image dependencies](bun-dependencies.md)
- [Coverage runs and threshold updates](coverage.md)
- [Mermaid validation lifecycle](mermaid-validation.md)
- [npm package payload contract](package-payload.md)
- [Public capability guard and shrinking legacy inventory](public-surface.md)
- [Scale-verification lane for full-scale test witnesses](scale-verification.md)
- [CLI](../topics/cli.md)
- [Git substrate](../topics/git-substrate.md)
- [Troubleshooting](../topics/troubleshooting.md)
- [v18-to-v19 migration](../migrations/v19/public-api.md)
