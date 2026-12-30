---
title: Sync WARP refs
summary: Guides operators through safely fetching and pushing per-writer WARP refs across clones and shared Git remotes without pruning or forcing.
type: how-to
visibility: public
created: 2026-06-24T08:00:16-07:00
---

# Sync WARP refs

Use this page when Runtime history must travel between clones or machines through a shared Git remote (a hub).

## The rule

Source branches and WARP history are separate ref families. Source code usually lives under `refs/heads/*`; Runtime writer chains live under `refs/warp/<lane>/writers/<writerId>`.

Each clone publishes only the writer chain it owns and receives other writers' chains without pruning or forcing. Do not move a whole `refs/warp/<lane>/*` wildcard in either direction:

- A wildcard fetch follows Git's prune policy. With `fetch.prune` or `remote.<name>.prune` enabled, it deletes local refs that the hub does not have yet, including this clone's unpublished writer chain.
- A wildcard push publishes refs this clone does not own, such as its derived checkpoint head.
- In-flight `Warp` state lives under `refs/warp-local/<graph>/`: write attempts in `write-attempts/` and support under construction in `observations/construction/`. Each of these refs names a reservation in this clone's ledger under `refs/cas/`, so it has meaning only beside that ledger. A `refs/warp/*` lane wildcard does not copy these refs. A copy of every ref, such as a mirror clone or a full backup, carries them together with the ledger, and a `Warp` that writes on that copy sweeps them as its own unfinished attempts. Do not copy `refs/warp-local/` refs into a clone that has its own ledger, for example with a `refs/*` fetch into an existing clone: the sweep of that clone would treat the attempts of another clone as its own.
- The outcome ledger `refs/warp-local/<graph>/write-outcomes` is permanent clone-local evidence: it keeps the final outcome of each finalized write attempt of this clone, so that `reconcile` answers the same on every ask. A `refs/warp/*` lane wildcard does not copy it. A copy of every ref, such as a mirror clone or a full backup, carries it together with the custody ledger, as it should. Otherwise do not fetch it, copy it into another clone, or delete it. A copy from another clone replaces this clone's kept outcomes with outcomes that this clone's custody ledger does not hold, and `reconcile` then refuses them or answers indeterminate. Deleting it loses every kept outcome. Reading it is not free of effects: the first granted `attempts` or `reconcile` of a `Warp` runs a sweep that can finalize unfinished attempts, which adds outcomes and can evict the oldest one.
- A clone that ran a pre-release build of `main` can hold in-flight refs at the old location under `refs/warp/<graph>/`, and a lane wildcard still copies those. See [Finish in-flight refs from pre-release builds](#finish-in-flight-refs-from-pre-release-builds).
- Never add `+` to a WARP refspec. A forced update can move another writer's chain backward.

## Finish in-flight refs from pre-release builds

Use this procedure only for a clone that ran a build of `main` from before the `refs/warp-local/` layout ([#1078](https://github.com/git-stunts/git-warp/issues/1078)). No release wrote the old location, so a clone that ran only released versions has nothing to do.

Those builds saved each unfinished write attempt at `refs/warp/<graph>/write-attempts/<attempt>` and support under construction at `refs/warp/<graph>/observations/construction/<attempt>`. This build does not read either location:

- The recovery sweep does not see an attempt record there.
- `warp.as(writer).reconcile(attempt)` returns `null` for it, although the record still exists. In this case `null` does not mean that the attempt was answered.
- No error names the ref. `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED` is raised only for a record under `refs/warp-local/`.

List the refs:

```bash
git for-each-ref --format='%(refname)' refs/warp/ \
  | grep -E '/(write-attempts|observations/construction)/[0-9a-f]{32}$'
```

Do not use a glob such as `refs/warp/*/write-attempts/` in its place: `git for-each-ref` matches nothing with it. No output from the listing means that the clone holds no such ref.

> Warning: `git update-ref -d` on a `write-attempts` ref that you have not finished or moved abandons the answer of that attempt. This cannot be undone. The write may have published; a patch that it published stays on the chain of its writer. Its receipt is lost, and its reservation stays charged in the ledger, which is harmless at the current unlimited retention capacity. Delete such a ref only when you accept that loss.

For each `write-attempts` ref, finish the attempt before you delete anything. Use one of these two ways:

- Run `reconcile` for the attempt with the build that wrote it.
- Move the ref to the new location. Run both commands in the repository that holds the graph, with your graph name in place of `todos` and the attempt id from the listing in place of the example id:

  ```bash
  git update-ref refs/warp-local/todos/write-attempts/0123456789abcdef0123456789abcdef \
    refs/warp/todos/write-attempts/0123456789abcdef0123456789abcdef
  git update-ref -d refs/warp/todos/write-attempts/0123456789abcdef0123456789abcdef
  ```

  The first command points the new ref at the same record. The second deletes only the old ref, which loses nothing, because the new ref now holds the record. Quote a ref whose graph name holds characters that your shell interprets. After the move, this build treats the attempt like any other unfinished attempt: a sweep resolves one that nobody holds a receipt for, and `reconcile` answers the writer that holds one. If the moved record has layout 1, `reconcile` rejects with `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED`: only the build that wrote it can finish it. The error message prints the command that deletes that ref, and the warning above applies to it.

An old `observations/construction` ref holds only support that was under construction. Recovery does not read it. Delete each one with `git update-ref -d` and the ref from the listing.

To verify, run the listing again. It prints nothing when no old ref remains.

## Ownership and transport

Ownership says who may advance a ref. Transport says whether the ref travels between clones. They are separate decisions.

| Ref under `refs/warp/<lane>/` | Owner | Transport |
| --- | --- | --- |
| `writers/<writerId>` | The one clone that writes as `<writerId>` | Owner pushes; everyone else fetches, fast-forward only |
| `substrate-version` | Shared, content-addressed marker | Pushed and fetched by name; identical on every clone |
| `checkpoints/head`, `coverage/head`, `allocation/*` | Each clone, derived locally | Never transferred; each clone rebuilds its own |
| `strands/<strand-id>/*` | The clone that created the strand | Clone-local; transfer rules are tracked in [#999](https://github.com/git-stunts/git-warp/issues/999) |
| `intents/*`, `audit/*`, `trust/records` | Writer or operator | Clone-local; transfer rules are tracked in [#999](https://github.com/git-stunts/git-warp/issues/999) |

A checkpoint head is replaced, not fast-forwarded, whenever its clone checkpoints. Two clones' heads therefore never share a fast-forward history. Transferring one would either fail as a non-fast-forward or need a forced update. A receiver instead rebuilds its own checkpoint from the received writer chains.

Saved Coordinates are values, not refs. Nothing is published or fetched for them, so they cannot collide across clones. A Coordinate names its clone's checkpoint, which the clone may replace, so treat a Coordinate as local to the clone that captured it.

Git object support travels with the refs: fetching a writer chain transfers its patch commits and every object they reference, including content attachments. Configuring routine transfer for public attachments is tracked in [#955](https://github.com/git-stunts/git-warp/issues/955).

Fetched writer chains count toward the limit of 4,096 writers for one graph. A clone that holds more after a fetch keeps writing; only a new writer ID is refused there. The capacity limit that remains is the size of one stored frontier: 4,194,304 encoded bytes. Past it, every write is refused explicitly and history is kept. As examples, that holds about 36,800 to 72,300 writer chains with SHA-1 object IDs, and about 30,400 to 51,100 with SHA-256; the count depends on the writer ID length and other encoded fields. See [Getting started](getting-started.md).

## Publish this writer

Set `LANE` and `WRITER` to the Lane and to the writer identity this clone writes as. Push only that chain and the Lane's substrate marker:

```bash
git push --atomic origin \
  "refs/warp/$LANE/writers/$WRITER:refs/warp/$LANE/writers/$WRITER" \
  "refs/warp/$LANE/substrate-version:refs/warp/$LANE/substrate-version"
```

Without `+`, Git accepts only a fast-forward. If another clone already published a different chain under the same writer identity, the push is rejected and the hub is unchanged. Give each clone its own writer identity. `--atomic` updates both refs or neither, so a hub holding a different substrate marker never receives this chain.

## Receive other writers

Check the hub's substrate marker, fetch every other writer's chain explicitly without pruning, then rebuild this clone's checkpoint. Save the recipe as a script and run it with `sh` so it stops at the first failure:

```bash
set -e
marker="refs/warp/$LANE/substrate-version"
hub_marker=$(git ls-remote origin "$marker" | cut -f1)
local_marker=$(git rev-parse -q --verify "$marker" || true)
if [ -z "$hub_marker" ] || { [ -n "$local_marker" ] && [ "$hub_marker" != "$local_marker" ]; }; then
  echo "The hub's substrate marker is missing or differs; migrate the hub first." >&2
  exit 1
fi
git fetch --no-prune --no-tags origin \
  "$marker:$marker" \
  "refs/warp/$LANE/writers/*:refs/warp/$LANE/writers/*" \
  "^refs/warp/$LANE/writers/$WRITER"
git warp repair --repo . --lane "$LANE" --writer "$WRITER" --action materialization
```

- The marker check runs before any ref changes. Git updates refs that point at blobs, such as the marker, without a fast-forward check even when the refspec has no `+`, so the recipe compares object IDs first. A hub with a missing or different marker is refused; migrate it before receiving from it. A fresh receiver adopts the hub's marker.
- `--no-prune` overrides `fetch.prune` and `remote.<name>.prune`, so refs the hub does not have yet stay unchanged.
- The `^` negative refspec (Git 2.29 or later) excludes this clone's own chain, which only this clone advances.
- Without `+`, a stale hub cannot move a newer local writer chain backward: Git rejects that update, leaves the local ref unchanged and exits non-zero.
- The repair step rebuilds this clone's checkpoint head from the received chains; no checkpoint travels between clones.

After receiving, close and reopen affected Runtime resources before observing.

## v19 boundary

v19 does not publish the former graph sync/serve commands or an embedded sync server. Those capabilities are not compatibility aliases. Network sync must earn a separately reviewed public boundary.

The supported transport today is Git's ref/object transfer, using the recipes above.

## CBOR input limits

Treat received repository blobs as untrusted. The shared CBOR decoder checks each blob before the general decoder interprets its contents:

| Limit | Maximum |
| --- | --- |
| Encoded blob | 5 MiB (5,242,880 bytes) |
| Nesting depth | 32, with the top-level value at depth zero |
| Total items, including container keys and tagged contents | 1,000,000 |
| Entries declared by one container | 1,000,000 |

Only tags 0 and 1 (dates), 2 and 3 (big integers), and 64 (`Uint8Array`) are accepted over supported content encodings. Tag 1 accepts smaller integer and floating epoch encodings. Eight-byte integer representations under tag 1 are refused before the full decoder; untagged eight-byte integers are unchanged. These checks do not establish the semantic validity of every Date value. Other tags, including regular expressions, sets, explicit maps, records, and shared references, are refused before they can construct objects or cycles. Ordinary untagged maps remain supported. Indefinite lengths and truncated values are also refused.

The existing limits remain unchanged. The fixture measurements recorded in [#1088](https://github.com/git-stunts/git-warp/issues/1088#issuecomment-6726313391) reached 201,753 encoded bytes, depth 10, 11,268 total items, and 1,023 entries in one container. These measurements describe that corpus, not every possible repository. The tag-focused fixture check finds no new tag refusals in released fixture blobs; it does not prove that every previously accepted blob still decodes.

Index shards, the files of the bitmap, node lifecycle and property indexes that checkpoints and materialization retain, have one wider bound of their own that their writers and readers share ([#1159](https://github.com/git-stunts/git-warp/issues/1159)): 16 MiB (16,777,216 bytes), 2,000,000 total items and depth 34, with the same container entry and tag checks. The depth holds every property value that a patch can carry: a patch is read at depth 32 and adds 3 levels around a property value, and a property shard adds 5 levels around it (`IndexShardLimits.ts` derives the depth from these constants). A writer refuses a shard above the bound with `E_INDEX_SHARD_TOO_LARGE` above the byte limit and `E_INDEX_SHARD_MALFORMED` above a structure limit. The index store and the in-memory view index refuse one with the same codes. The checkpoint neighbourhood reader, and the checkpoint fact reader for node lifecycle shards, decode shard bytes themselves at the same bound and refuse one with `E_CBOR_DECODE_BOUNDS`. The fact reader reads meta and property shards through the index store and reports `E_INDEX_SHARD_MALFORMED` there as `QueryError` `E_OPTIC_NO_BOUNDED_BASIS` (reason `checkpoint-shard-invalid`). The legacy `BitmapIndexReader` reports a refused shard as `ShardCorruptionError` (reason `decode_error`) in strict mode, and logs it and reads the shard as empty in lenient mode. Measured decode memory for one file: about 66 MiB of heap for 17.6 MB of bitmap entries (782,385 items), and about 205 MiB for 19.4 MB of 2.58 million small items. A file within the bound holds at most 2,000,000 items.

A structural preflight refusal from the shared decoder has code `E_CBOR_DECODE_BOUNDS` and a `reason` in its context. Preserve the offending object and its identity when diagnosing a refusal; do not remove the checks to read it. HTTP JSON body limits are separate from these repository-blob limits.

The same limits apply to the asset manifests, Merkle sub-manifests, bundle descriptors and trust records that git-cas stores for git-warp ([#1186](https://github.com/git-stunts/git-warp/issues/1186)). The check runs when git-warp decodes a blob, not when Git transfers it. A refused blob stays in the repository, and every read that needs it fails again. A refused manifest, sub-manifest or trust record fails with `E_CBOR_DECODE_BOUNDS`. A Merkle root manifest must also list at most 10,000 sub-manifests, with unique object IDs, contiguous chunk ranges from index 0, and at most 1,000 chunks each; otherwise the read fails with `E_CAS_MANIFEST_SHAPE` before git-cas reads a sub-manifest. git-warp limits one stored asset to 1,048,576 chunks, at least 64 GiB at git-cas's smallest chunk size of 64 KiB: a write of a larger asset fails with `E_ASSET_TOO_LARGE`, and a read of a Merkle root manifest that lists more chunks fails with `E_CAS_MANIFEST_SHAPE`. An asset of more than 1,048,576 chunks that an earlier version stored can no longer be read; read or copy it with v20 before you upgrade. A refused bundle descriptor fails with a git-cas `BUNDLE_CORRUPT` error whose `meta.originalError` is the `E_CBOR_DECODE_BOUNDS` error. git-warp does not write a trust record that these limits refuse: the write fails with a `TrustError` whose code is `E_TRUST_RECORD_OUT_OF_BOUNDS`, and whose context holds the `recordId` and the `reason`, before git-warp stores the record or moves the trust ref ([#1188](https://github.com/git-stunts/git-warp/issues/1188)). If the tip of a graph's trust chain is refused, appending a new trust record to that chain also fails. Do not delete or move the trust ref to get past the refusal. Keep the record and its commit, and do not fetch from that peer again until you know why it sent the record.

## HTTP sync response limit

v21.0.0 has no public HTTP sync client or server (see [v19 boundary](#v19-boundary)). Inside the package, the HTTP sync client that `syncWith` uses accepts a response body of at most 512 MiB (536,870,912 bytes) ([#1135](https://github.com/git-stunts/git-warp/issues/1135)). The limit is `DEFAULT_MAX_SYNC_RESPONSE_BYTES` in `src/infrastructure/adapters/FetchSyncHttpClientAdapter.ts`. No `syncWith` option changes it.

The client checks the size before it parses the response:

1. When the response has a decimal `Content-Length` over the limit, the client refuses the response and reads no chunk of the body. The platform can already have received some body bytes. The client cancels the body.
2. In all other cases, the client counts the body bytes chunk by chunk as they arrive. It can count a chunk only after it has received the whole chunk. When a chunk makes the count pass the limit, the client discards that chunk and the chunks that it kept, cancels the body, and parses nothing. This count also applies when `Content-Length` is absent or smaller than the body.

A refused response makes `syncWith` reject with a `SyncError` whose code is `E_SYNC_RESPONSE_TOO_LARGE`. Its context holds the HTTP `status` and the `maxBytes` limit. `syncWith` does not retry the refusal, because the same request gets the same response. The limit applies to bytes, not to time: `timeoutMs` stops when the response headers arrive, so it does not limit the body read.

The limit bounds the body bytes that the client keeps and parses, not the bytes that it receives. A refused streamed response can pass the limit by up to one chunk, and the platform sets the chunk size. The platform can also buffer bytes that the client never reads. Peak memory while the client decodes an accepted response can be several times the response size, so size the process heap for the largest response that you accept.

### Basis for the limit

A sync server sends every patch that the request frontier does not have in one response, so an honest response has no bound of its own. These sizes were measured on main `dd75d0d5f` in COPY-based Docker on Node 22, through `serve()` with `NodeHttpAdapter` and a peer with an empty frontier. Each patch has 50 operations:

| History | Response bytes | Bytes per patch |
| --- | ---: | ---: |
| 120 patches, values of about 30 characters | 914,616 | 7,622 |
| 1,200 patches, values of about 30 characters | 9,320,898 | 7,767 |
| 120 patches, values of 1 KiB | 4,511,916 | 37,599 |

- The size increases linearly with the patch count and with the value size.
- The Node server sends the response chunked, without `Content-Length`.
- `syncWith` applies received patches in memory and does not move the local writer refs. The next call names the same frontier, so it receives the same history again: a second request after a sync of the 1,200 patches received the same 9,320,898 bytes.

Before this limit, the only bound was the JavaScript string limit. On Node 22 a string holds at most 536,870,888 UTF-16 code units. The server encodes the response as one string and answers `500` above that size, and a Node client decodes the body as one string. The 512 MiB limit is at that ceiling, so it refuses no response of ASCII JSON that a Node client can decode. Text outside ASCII takes two or three bytes for each UTF-16 code unit, so such a response can pass the limit before it reaches the string ceiling.

This basis is the Node 22 string limit. Bun has a higher ceiling: on Bun 1.2 a string holds at most 2,147,483,647 code units, about 2 GiB. On Bun, the 512 MiB limit is therefore stricter than the runtime needs.

A lower limit refuses honest syncs of large histories. For example, 64 MiB holds about 8,600 patches with short values, or about 1,800 patches with 1 KiB values. Paging the sync protocol, so that one response holds a bounded part of the history, is the route to a lower limit.

## Sync timeout

Inside the package, `syncWith` waits at most `timeoutMs` milliseconds for a peer to answer one attempt. The default is 10,000 (10 seconds), for an HTTP peer and for a direct peer in the same process ([#1429](https://github.com/git-stunts/git-warp/issues/1429)). With the default operation policy, a peer that does not answer in time causes a `SyncError` whose code is `E_SYNC_TIMEOUT`.

- For an HTTP peer, the wait ends when the response headers arrive. `syncWith` retries a timeout, up to its `retries` option. If you give the HTTP client an operation policy that retries, the error is a `SyncError` with the code `E_SYNC_NETWORK` instead.
- For a direct peer, the wait ends when the peer returns its response. The default operation policy asks the peer once. An injected policy that retries asks the peer again; each attempt has its own `timeoutMs`. If the last attempt times out, the error is `E_SYNC_TIMEOUT` with both policies, and its `cause` is the error of the policy. If the work of the peer fails first, also with a timeout of its own, you get the error of the peer. `syncWith` cannot stop the work of the peer; it discards an answer that arrives late. Set a larger `timeoutMs` for a peer that needs more than 10 seconds to read its history.

Known limits for a direct peer with an injected operation policy:

- `OperationPolicyPort` lets a policy start an attempt without an abort signal. `syncWith` then cannot see that the time limit passed, and you get the timeout error of the policy, not `E_SYNC_TIMEOUT`.
- The retries of the injected policy do not cause a `retrying` status event.

## Verify

Run bounded diagnostics against the same Lane on both clones:

```text
git warp doctor --repo ./clone-a --lane users
git warp doctor --repo ./clone-b --lane users
git warp audit --repo ./clone-a --lane users
git warp audit --repo ./clone-b --lane users
```

If a writer is missing, inspect the refspec first. If refs and objects match but the same Observer differs, preserve both repositories and treat the result as a Runtime defect.

## See also

- [Getting started](getting-started.md)
- [CLI](cli.md)
- [Git substrate](git-substrate.md)
- [Troubleshooting](troubleshooting.md)
