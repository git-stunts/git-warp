# Security Model

@git-stunts/git-warp is designed with security-by-default principles, treating the underlying Git binary as an untrusted subsystem through the `@git-stunts/plumbing` layer.

## 🛡️ Security Through Plumbing

This library inherits all security protections from `@git-stunts/plumbing`:

- **Command Sanitization**: All Git commands are validated through a strict whitelist
- **Argument Injection Prevention**: Refs are validated against strict patterns to prevent command injection
- **No Arbitrary Commands**: Only safe Git plumbing commands are permitted
- **Environment Isolation**: Git processes run in a clean environment with minimal variables

## 🚫 Ref Validation

The `GitGraphAdapter` validates all ref arguments to prevent injection attacks:

- Refs must match the pattern: `^[a-zA-Z0-9._/-]+((~\d*|\^\d*|\.\.[a-zA-Z0-9._/-]+)*)$`
- Refs cannot start with `-` or `--` to prevent option injection
- Invalid refs throw an error immediately

## 🌊 Resource Protection

- **Streaming-First**: Large graph traversals use async generators to prevent OOM
- **Bitmap Indexing**: Sharded Roaring Bitmap indexes enable O(1) lookups without loading entire graphs
- **Bitmap Shard Validation**: Every serialized Roaring bitmap is validated before the bitmap library reads it. The boundary refuses a stored value that is not a byte string, checks the portable format structure, container headers, offsets, and container contents, and rejects one bitmap above 34,086,920 bytes with `RoaringShardRejectedError`. An alive bitmap (the live nodes of one meta shard) is also rejected above 2^24 values, which is all that one meta shard can address. An edge bitmap (the neighbours of one node) is bounded by bytes and by structure, not by cardinality, because neighbours come from every meta shard. No write is refused: the boundary checks a bitmap only when it is read. The bitmap class that the loader returns wraps the library class and exposes only the declared bitmap members, so no library member loads bytes without the boundary ([#1159](https://github.com/git-stunts/git-warp/issues/1159)). Every index shard file is bounded at 16 MiB and 2,000,000 CBOR items (`INDEX_SHARD_LIMITS`), for its writers and its readers alike, so the 34,086,920-byte bound cannot fire for a stored bitmap. The byte bound applies to one bitmap. One index shard file holds many bitmaps, and memory still grows with the number of bitmaps in that file. No in-process read expands an edge bitmap into an array: a neighbour read iterates the bitmap, or tests the nodes that the index knows for membership when the bitmap names more ids, so its memory follows the smaller of the two ([#1159](https://github.com/git-stunts/git-warp/issues/1159)). A checkpoint neighbourhood page visits at most 4 × `limit` + 256 stored candidates. This bound applies only to stored-candidate visits; it does not bound total page work or guarantee cursor completion. Complete shards are decoded before candidate selection, and index-shard readers refuse shard files above 16 MiB. Under [Accepted Risks](#accepted-risks), this boundary closes the `roaring-wasm` row, and #1159 closes the row for the read expansion and the shard size that writers and readers did not share
- **Delimiter Safety**: Uses ASCII Record Separator (`\x1E`) to prevent message collision

## Sync Authentication (SHIELD)

### Overview

The HTTP sync protocol supports optional HMAC-SHA256 request signing with replay protection. When enabled, every sync request must carry a valid signature computed over a canonical payload that includes the request body, timestamp, and a unique nonce.

### Threat Model

**Protected against:**
- Unauthorized sync requests from unknown peers
- Replay attacks in enforce mode (signed freshness plus durable nonce reservations)
- Request body tampering (HMAC covers body SHA-256)
- Timing attacks on signature comparison (`timingSafeEqual`)

**Not protected against:**
- Compromised shared secrets (rotate keys immediately if leaked)
- Denial-of-service from many socket addresses (body size limits and the [peer admission limit](#peer-admission-limit) bound the parse and authentication work that one IPv4 address or one IPv6 /64 prefix can cause; they do not bound the body read, and they do not bound a flood from many addresses)
- Man-in-the-middle without TLS (use HTTPS in production)

### Authentication Flow

1. Client computes SHA-256 of request body
2. Client reads epoch milliseconds through its injected clock and builds the canonical payload: `warp-v3|shared-secret-hmac-sha256|KEY_ID|METHOD|PATH|TIMESTAMP|NONCE|CONTENT_TYPE|BODY_SHA256`
3. Client computes HMAC-SHA256 of canonical payload using shared secret
4. Client sends six auth headers: `x-warp-auth-scheme`, `x-warp-sig-version`, `x-warp-key-id`, `x-warp-timestamp`, `x-warp-nonce`, `x-warp-signature`
5. Server applies the [peer admission limit](#peer-admission-limit) to the socket peer, before it parses the body, and then validates header formats (cheap checks first)
6. Server resolves the key by key-id, recomputes HMAC, and compares with constant-time equality
7. Server checks the signed timestamp against its injected clock (inclusive five-minute skew allowance)
8. Server reserves the nonce atomically and durably (prevents replay)
9. Server checks freshness again after reservation completes, on the replay store's time and on its injected clock; enforce mode refuses an expired request and its nonce remains reserved
10. Server applies the configured per-key rate limit before graph work

### Enforcement Modes

- **`enforce`** (default): Rejects requests that fail authentication with appropriate HTTP status codes (400/401/403). No request details leak in error responses.
- **`log-only`**: Logs authentication failures but allows requests through. Use during rollout to identify issues before enforcing. Retired signature versions are still refused before authentication.

### Error Response Hygiene

External error responses use coarse status codes and generic reason strings:
- `400` — Malformed headers (version, timestamp, nonce, signature format)
- `401` — Missing auth headers, unknown key-id, invalid signature
- `403` — Expired timestamp, replayed nonce
- `429` — `PEER_RATE_LIMITED` (the socket peer is over its admission limit; the response has a `Retry-After` header) or `RATE_LIMITED` (the key-id is over its configured limit)

Detailed authentication diagnostics (exact failure reason, key-id) are sent to the structured logger only. A peer admission refusal logs the peer key and the `Retry-After` value to the server's structured logger, when the runtime has a logger; see [Peer Admission Limit](#peer-admission-limit).

### Nonce Cache and Restart Semantics

Signature v3 binds an epoch-millisecond wall-clock timestamp and nonce to the request HMAC. The verifier uses an injected clock and accepts a timestamp only when its distance from the server clock is at most **300,000 ms (five minutes)**, in either direction. A timestamp outside this inclusive interval returns `403 EXPIRED`. Signature v2 used a Lamport counter and is refused with `400 SIG_VERSION_RETIRED` before graph work in every mode, including `log-only` and explicit unauthenticated localhost operation.

The Git runtime reserves each graph/key-id/nonce identity durably through git-cas before admitting the request. Reservations use a **600,001 ms retention interval**, with expiry calculated from the clock snapshot at reservation entry. A request accepted five minutes early can remain valid for ten minutes, and the extra millisecond keeps its nonce reserved at the inclusive freshness boundary. git-cas preserves millisecond expiry and treats a marker as expired when its expiry is at or before the current time.

The runtime's `ClockPort` signs requests and gives the early refusal. The final freshness verdict and nonce retention both use the replay store's own time, which is host time in the Git runtime. Each reservation reports two readings of store time: one on entry, which sets the marker expiry, and one after the store answers. In enforce mode the server admits a reserved request only when its signed timestamp is at most 300,000 ms after the entry reading and at most 300,000 ms before the completion reading, both inclusive. Otherwise it returns `403 EXPIRED` and the nonce stays reserved. A marker expires 600,001 ms after its entry reading; from then on the completion bound refuses every timestamp that the entry bound accepted. A caller-supplied runtime clock therefore cannot reopen the replay window. A request must be fresh on both clocks, so a runtime clock that disagrees with store time can refuse valid requests.

In enforce mode, a server restart preserves nonce refusal during the 600,001 ms retention interval. Once the reservation expires and is swept, the signed timestamp is already outside the accepted interval. The server checks freshness again after the asynchronous reservation. In enforce mode, crossing expiry while storage is awaited returns `403 EXPIRED` before graph work. A nonce reserved during that wait remains reserved on refusal. Storage failure returns `503 REPLAY_STORE_UNAVAILABLE`. Expired markers can be swept; no permanent nonce history is required.

Keep host clocks synchronized. These guarantees assume clocks progress normally; they do not provide protection against arbitrary wall-clock rollback. Local `log-only` and explicit unauthenticated modes deliberately permit unauthenticated traffic; they still refuse retired signature v2. Use enforce mode and TLS for protected sync. See the [v21 sync authentication migration](../docs/migrations/v21/README.md#http-sync-authentication) before upgrading peers.

### Peer Admission Limit

The sync server limits the request rate of each socket peer before it parses the request body and before it does authentication work. The limit is on by default. It applies in `enforce` mode, in `log-only` mode, and on an explicitly unauthenticated localhost server. The per-key `auth.rateLimit` is a separate limit and is unchanged.

- **Key.** The key comes from the peer address of the connected socket, as the runtime reports it: `socket.remoteAddress` on Node, `server.requestIP()` on Bun, and `info.remoteAddr` on Deno. The server does not read `X-Forwarded-For`, `Forwarded`, `X-Real-IP`, or any other header to find the peer. A custom `HttpServerPort` adapter must set `HttpRequest.peerAddress` from the connected socket and never from a header.
- **Address forms.** The server limits a host per IPv4 address and per IPv6 /64 prefix. An IPv4-mapped IPv6 address such as `::ffff:203.0.113.10` keys as its IPv4 address, `203.0.113.10`. Any other IPv6 address keys by its /64 prefix (its first 64 bits), without a zone identifier, so all addresses in one /64 share one budget. An IPv4 address, and any text that is not an IP address, keys as itself. A host that connects over IPv4 and over a native IPv6 address has two budgets.
- **No peer address.** Requests for which the transport reports no peer address share one budget. That budget counts toward the peer table bound.
- **Order.** The content type, route, method, retired signature version, and body size checks run first. A request that they refuse gets their response and spends no peer budget. Each request that passes them spends one token, whether authentication later accepts the request or not. A refused request causes no JSON parse, no SHA-256, no HMAC, and no nonce reservation.
- **Refusal.** The server returns `429` with the body `{"error":"PEER_RATE_LIMITED"}` and a `Retry-After` header. The header gives the whole seconds until the peer's budget holds one token again, calculated from the server's injected clock.
- **Default.** Each peer has a burst of 60 requests and a refill of 10 requests per second. The server tracks at most 4096 peers.
- **Configuration.** Set `peerRateLimit: { capacity, refillTokensPerSecond, maxTrackedPeers }` in the options of `serve()` or of `HttpSyncServer`. `capacity` and `maxTrackedPeers` must be integers from 1 to 1,000,000. `refillTokensPerSecond` must be a finite number of at least 1/86,400, so `Retry-After` is never more than 86,400 seconds. The server refuses a value outside these ranges and refuses any other key. There is no switch that disables the limit.
- **Trace.** When the runtime has a logger, each refusal logs one warning, `sync server: peer rate limit exceeded`, with the fields `peer` (the peer key, or `null` for the shared no-address budget) and `retryAfterSeconds`. Without a logger, nothing is logged. The server logs every refusal, so a flood of refused requests gives one warning for each request. The first request without a peer address that passes the earlier checks also logs one warning for each server instance. A caller that constructs `HttpSyncServer` directly can read the refusal count as `HttpSyncServer.getMetrics().peerRateLimitRejects`; `serve()` returns only `{ url, close }` and exposes no metrics.
- **Peer table.** When a new peer makes the table larger than `maxTrackedPeers`, the server evicts the peer that it saw least recently. A refused request counts as recent use. Thus a peer that continues to send keeps its spent budget, unless at least `maxTrackedPeers` other peer keys send between two of its requests. An evicted peer starts again with a full burst.
- **Time.** The limiter reads time only from the server's `clock` (`ClockPort`). `serve()` passes the runtime's clock; a caller that constructs `HttpSyncServer` directly supplies one.

The default comes from the measured cost of one rejected request. The measurement is `test/benchmark/SyncRejectionCost.benchmark.ts`, run in the Docker test image (Node.js 22.23.4, linux arm64) against the server's request handler in process, without a socket. The figures do not include reading the body from the socket, which every request costs, refused or not, and the refused-request figure does not include writing the log line, because the benchmark server has no logger. Each row has 5 warm-up requests and then 300 measured requests (40 for the 4 MiB body). The values are wall-clock milliseconds as p50 / p99.

| Rejected request | 37-byte body | 64 KiB body | 4 MiB body (default maximum) |
| --- | --- | --- | --- |
| Malformed JSON (`400`) | 0.005 / 0.010 | 0.092 / 0.893 | 6.4 / 7.7 |
| Unknown key-id (`401`) | 0.006 / 0.016 | 0.091 / 0.261 | 8.3 / 10.6 |
| Known key-id, bad signature (`401`) | 0.011 / 0.017 | 0.117 / 0.338 | 9.9 / 18.1 |
| Refused by the peer limit (`429`) | 0.002 / 0.011 | 0.002 / 0.005 | 0.002 / 0.004 |

At the default refill of 10 requests per second, one peer that sends rejected 4 MiB requests without pause uses approximately 10% of one CPU core at the p50 cost and 18% at the p99 cost. One burst of 60 such requests uses approximately 0.6 to 1.1 seconds of CPU time. One `syncWith` call sends one request for each attempt, so the default admits ten clients behind one address that each sync one time per second. The numbers are from one machine; measure again on your hardware before you change the default.

The limit does not do these things:

- It does not separate clients that share a peer key. Clients behind one NAT gateway or one reverse proxy, or in one IPv6 /64, share one budget, and one of them can use all of it. The per-key limit does not make a shared address fair. This includes IPv4 clients that reach an IPv6 server through a NAT64 translator with the prefix `64:ff9b::/96`: all of them have the key `64:ff9b:0:0::/64` and share one budget. Clients of one Teredo server share a key in the same way. For such clients, set `peerRateLimit` large enough for their total traffic, or limit the rate at the translator.
- It does not replace a rate limit at a reverse proxy. Behind a reverse proxy, every request has the address of the proxy. Limit the rate at the proxy, and set `peerRateLimit` large enough for the total traffic of the proxy.
- It is not a distributed limiter. Each server process has its own peer table, and a restart clears the table.
- It is not a global flood bound. Each peer key has its own budget. An attacker that sends from more distinct IPv4 addresses and IPv6 /64 prefixes than `maxTrackedPeers` is not limited by this gate, because the table evicts each key before that key sends again. A network with an IPv6 /48 has 65,536 /64 prefixes.
- It does not bound the read of the request body. The Node, Bun and Deno adapters read each request body, up to their fixed limit of 10 MiB (`MAX_BODY_BYTES`, 10,485,760 bytes), before the limiter sees the request. A body larger than the server's `maxRequestBytes` (4 MiB by default) is read in full, answered `413`, and spends no peer token.

Under [Accepted Risks](#accepted-risks), this limit closes the "No rate limiting on sync endpoint" row. The global-flood gap above has its own row, which the maintainer accepted on 2026-11-11.

### Key Rotation

Key management uses a key-id system for zero-downtime rotation:

1. Add the new key-id and secret to the server's `keys` map
2. Deploy the server
3. Update clients to use the new key-id
4. Remove the old key-id from the server's `keys` map
5. Deploy again

Multiple key-ids can coexist indefinitely.

### Configuration

**Server (`serve()`):**
```js
await graph.serve({
  port: 3000,
  httpPort: new NodeHttpAdapter(),
  auth: {
    keys: { default: SyncSecret.fromString('your-shared-secret') },
    mode: 'enforce', // or 'log-only'
  },
});
```

**Client (`syncWith()`):**
```js
await graph.syncWith('http://peer:3000', {
  auth: {
    secret: SyncSecret.fromString('your-shared-secret'),
    keyId: 'default',
  },
});
```

## Dependency Risk Assessment

| Package | Type | Risk | Notes |
|---|---|---|---|
| `@flyingrobots/bijou` | CLI | Low | Terminal presentation primitives; graph-derived strings require terminal-safe rendering |
| `@flyingrobots/bijou-node` | CLI | Medium | Node terminal and I/O adapters used by CLI presentation |
| `@flyingrobots/bijou-tui` | CLI | Medium | Interactive terminal UI; handles user input and graph-derived presentation data |
| `@git-stunts/git-cas` | Runtime | Medium | Git content-addressed storage, caches, and index pages; persisted data crosses a decoding and validation boundary |
| `@noble/hashes` | Runtime | Medium | Hash primitives used for content identity; correctness is security-sensitive |
| `@git-stunts/plumbing` | Runtime | Low | Internal package, spawns git processes with strict whitelist |
| `@git-stunts/alfred` | Runtime | Low | Retry/backoff utility, no I/O |
| `@git-stunts/trailer-codec` | Runtime | Low | Pure string encoding, no I/O |
| `cbor-x` | Runtime | Medium | Binary parser for repository blobs (patches, checkpoints, index shards, and the asset manifests, bundle descriptors and trust records that git-cas stores). Peers replicate these blobs through Git, so they are untrusted input. HTTP sync bodies are JSON and do not reach cbor-x. `requireBoundedCbor` in `src/infrastructure/codecs/CborCodec.ts` refuses a blob above 5 MiB and checks depth, item counts and tags before cbor-x reads it, both for git-warp's own codec and for the codec that git-warp gives git-cas. Index shards are decoded under their own bound, 16 MiB, 2,000,000 items and depth 34 (`INDEX_SHARD_LIMITS`), with the same checks. The v18-to-v19 checkpoint migration uses wider limits (see Accepted Risks). See CBOR input limits in `docs/topics/sync.md` |
| `roaring-wasm` | Runtime | Low-Medium | WebAssembly build of CRoaring. Synced peer-controlled graph data influences bitmap construction, and retained index shards are deserialized by bitmap readers. WASM memory isolation does not establish input trust or prevent wrong results, traps, or resource exhaustion. git-warp validates and bounds each serialized bitmap before the library reads it (see Bitmap Shard Validation) |
| `zod` | Runtime | Low | Schema validation, pure JS |


## Accepted Risks

On 2026-11-08 the maintainer decided in [#1032](https://github.com/git-stunts/git-warp/issues/1032) that v21.0.0 does not ship until the four risks whose acceptance expired on 2026-08-01 are eliminated in code. Each of the four is now closed by a merged remediation; the evidence column names the source that holds it, and `test/unit/scripts/security-accepted-risks.test.ts` compares the limits that each closed row states with the code. Two narrower exposures remain from those risks. Each has an open issue. On 2026-11-11 the maintainer accepted both at the severity shown. Each acceptance expires on 2027-02-16, with reassessment required before v21.0.0 ships if earlier, unless its issue closes first.

| Risk | Severity | Owner | Status | Expiry | Evidence |
|---|---|---|---|---|---|
| `roaring-wasm` bitmap faults could corrupt results or exhaust resources | Medium | @flyingrobots | **CLOSED** by [#1087](https://github.com/git-stunts/git-warp/issues/1087) (PR #1128) | Not applicable: closed | Each serialized bitmap, including peer-controlled index data, is checked before `roaring-wasm` reads it. `boundRoaringConstructor` (`src/infrastructure/adapters/BoundedRoaringConstructor.ts`) wraps every `deserialize` and `deserializeAlive` call. `inspectPortableRoaringShard` (`src/infrastructure/adapters/PortableRoaringShardInspector.ts`) validates the portable format, container headers, offsets and container contents. `RoaringShardBounds` (`src/infrastructure/adapters/RoaringShardBounds.ts`) refuses one bitmap above `MAX_BYTES` (34,086,920 bytes) and an alive bitmap above `MAX_ALIVE_CARDINALITY` (2^24 values). `requireRoaringShardBytes` (`src/domain/artifacts/RoaringShardBytes.ts`) refuses a stored value that is not a byte string. `neighborhoodCandidateBudget` (`src/domain/services/optic/NeighborhoodPageCursor.ts`) bounds stored-candidate visits for one checkpoint neighbourhood page. A refusal is a `RoaringShardRejectedError`. The remaining read expansion is the #1159 row |
| `cbor-x` parser handles untrusted sync payloads | Medium | @flyingrobots | **CLOSED** by [#1088](https://github.com/git-stunts/git-warp/issues/1088) (PR #1148) and [#1186](https://github.com/git-stunts/git-warp/issues/1186) (PR #1187) | Not applicable: closed | cbor-x reads repository blobs that peers replicate through Git; HTTP sync bodies are JSON and do not reach it. Two codecs decode these blobs at runtime, and both apply the same check before cbor-x reads a blob. git-warp's own codec, `decode` in `src/infrastructure/codecs/CborCodec.ts`, decodes patches and checkpoints (#1088); index shards are decoded with `decodeWithin` under the index-shard bound, 16 MiB and 2,000,000 items, with the same structural and tag checks (#1159). `BoundedGitCasCborCodec` (`src/infrastructure/adapters/BoundedGitCasCborCodec.ts`) is the codec that `GitCasRepositoryAdapter` (`src/infrastructure/adapters/GitCasRepositoryAdapter.ts`) gives git-cas, and it decodes asset manifests, Merkle sub-manifests, bundle descriptors and trust records (#1186). The check, `requireBoundedCbor`, refuses a blob above `MAX_CBOR_DECODE_BYTES` (5 MiB), and `validateGenericBoundedCbor` (`src/infrastructure/adapters/BoundedCborValidation.ts`) refuses nesting deeper than 32, more than 1,000,000 items or container entries, indefinite lengths, truncated values, and every tag outside `ALLOWED_TAG_CONTENT` (tags 0, 1, 2, 3 and 64). Shared-reference tags are refused, so a blob cannot build a cycle. A refusal has code `E_CBOR_DECODE_BOUNDS`. `GitCasManifestShapeGuard` (`src/infrastructure/adapters/GitCasManifestShapeGuard.ts`) also validates each Merkle root manifest before git-cas reads its sub-manifests. The v18-to-v19 patch migrator uses `BoundedGitCasCborCodec` too. One documented migration exception remains: the v18-to-v19 checkpoint migration decoder (`scripts/v18-to-v19/V18CheckpointMigrationCodec.ts`) reads v18 checkpoint state, which v18 stored as one artifact, with wider limits: `V18_CHECKPOINT_MAX_DECODE_BYTES` (64 MiB), 20,000,000 items and 4,000,000 container entries. Its depth limit of 32, definite-length check and tag allow-list are the same. An operator runs this migration once, on the operator's own v18 repository; the runtime does not use this decoder. A cbor-x defect on input that passes these checks stays a dependency risk (see Dependency Risk Assessment) |
| Nonce cache lost on restart allows replay within clock skew window | Low | @flyingrobots | **CLOSED** by [#1089](https://github.com/git-stunts/git-warp/issues/1089) (PR #1149) | Not applicable: closed | Signature v3 signs a wall-clock timestamp. `SyncAuthService` (`src/domain/services/sync/SyncAuthService.ts`) refuses to start without durable replay protection and reserves each graph, key-id and nonce identity before it admits a request; no in-memory nonce cache remains. `GitCasSyncReplayProtectionAdapter` (`src/infrastructure/adapters/GitCasSyncReplayProtectionAdapter.ts`) stores each reservation in a git-cas expiring set, so it survives a restart, for `SYNC_REPLAY_ACCEPTANCE_WINDOW_MS` (600,001 ms). `isFreshOnStoreTime` (`src/domain/services/sync/SyncRequestFreshness.ts`) applies the two-bound check on store time, so a request whose reservation has expired is no longer fresh. The guarantee assumes clocks that do not run backwards (see Nonce Cache and Restart Semantics). [#1152](https://github.com/git-stunts/git-warp/issues/1152) made the adapter's clock a required option with no host-time default, and `GitCasRepositoryAdapter` (`src/infrastructure/adapters/GitCasRepositoryAdapter.ts`) gives the adapter and the git-cas store one clock |
| No rate limiting on sync endpoint | Low | @flyingrobots | **CLOSED** by [#1090](https://github.com/git-stunts/git-warp/issues/1090) (PR #1162) | Not applicable: closed | `SyncPeerRateLimiter` (`src/domain/services/sync/SyncPeerRateLimiter.ts`) limits each socket peer before body parse and authentication, in every auth mode, and has no switch that turns it off. Its default, `DEFAULT_SYNC_PEER_RATE_LIMIT`, is a burst of 60, a refill of 10 requests per second, and 4096 tracked peers; a refused request gets `429 PEER_RATE_LIMITED`. The per-key limit, `SyncRateLimiter` (`src/domain/services/sync/SyncRateLimiter.ts`), is required on every host that is not local: `validateNonLocalRateLimit` (`src/domain/services/sync/HttpSyncServerHelpers.ts`) refuses an `enforce` configuration without `auth.rateLimit`. One key covers an IPv4 address with its IPv4-mapped IPv6 form, or one IPv6 /64 prefix. The global-flood gap is the #1164 row |
| One admitted edge bitmap can be expanded in full on some in-process reads, and a writer can store an index shard file that the default codec refuses to read | Medium | @flyingrobots | **CLOSED** by [#1159](https://github.com/git-stunts/git-warp/issues/1159) (PR #1214) | Not applicable: closed | An edge bitmap stays bounded by bytes and structure and can hold the full unsigned 32-bit ID space: a run-encoded bitmap of 2^32 values passes the boundary in 925,700 bytes. No in-process read expands it. `BitmapIndexReader` (`src/domain/services/index/BitmapIndexReader.ts`) tests the nodes of the meta shards it scans for membership in the neighbour bitmaps (`orderedByFirstBitmap` keeps the order). `LogicalIndex` reads (`neighbourGlobalIds` in `src/domain/services/index/logicalIndexHelpers.ts`) iterate the bitmap, or test the known nodes when the bitmap names more ids, and the incremental purge of a removed node in `IndexNodeUpdater` (`src/domain/services/index/IndexNodeUpdater.ts`) iterates its peers. Measured in Docker: a read of a 2^32-value bitmap against a small graph completes with about 155 MiB of resident memory, also in a 1 GiB container; before, the read allocated about 2.5 GiB, and a 1 GiB container killed the process. One bound applies to every index shard writer and reader: `INDEX_SHARD_LIMITS` (`src/domain/materialization/IndexShardLimits.ts`), 16 MiB and 2,000,000 CBOR items at depth 34, which holds every property value that the patch codec reads back. `decodeIndexShard` (`src/infrastructure/adapters/IndexShardBound.ts`) checks it before the codec decodes a shard with `decodeWithin`. A writer refuses a shard above it with `E_INDEX_SHARD_TOO_LARGE` or `E_INDEX_SHARD_MALFORMED`. The index store and in-memory view readers refuse one with the same codes. The checkpoint neighbourhood reader, and the checkpoint fact reader for node lifecycle shards, call `decodeWithin` directly and refuse one with `E_CBOR_DECODE_BOUNDS`; the fact reader reports an index-store `E_INDEX_SHARD_MALFORMED` for meta and property shards as `QueryError` `E_OPTIC_NO_BOUNDED_BASIS` (reason `checkpoint-shard-invalid`). `BitmapIndexReader` reports a refused shard as `ShardCorruptionError` (reason `decode_error`) in strict mode, and logs it and reads the shard as empty in lenient mode. Other repository blobs keep the 5 MiB default. Measured decode memory for one file: about 66 MiB of heap for 17.6 MB of bitmap entries (782,385 items), and about 205 MiB for 19.4 MB of 2.58 million small items; a file within the bound holds at most 2,000,000 items. A checkpoint neighbourhood page still decodes each complete shard before it selects candidates |
| A sender with more distinct peer keys (IPv4 addresses and IPv6 /64 prefixes) than `maxTrackedPeers` is not limited by the peer admission limit, and the server has no global bound on unauthenticated work | Low | @flyingrobots | Open: [#1164](https://github.com/git-stunts/git-warp/issues/1164); accepted by the maintainer on 2026-11-11 | 2027-02-16 | Remains from the "No rate limiting on sync endpoint" row. The peer limit evicts the least recently seen peer key when the table is full, so a sender that rotates through more keys than the table holds is not limited. No limit bounds the total unauthenticated work of all peers (#1164), and each adapter reads a request body of up to 10 MiB (`MAX_BODY_BYTES`) before the limiter sees it. In the Peer Admission Limit measurements, the most expensive rejected request (4 MiB body, known key-id, bad signature) costs 9.9 ms p50 and 18.1 ms p99 of handler time, before the body read. Until a fix lands, limit traffic at a reverse proxy or firewall. Severity Low, the severity of the original row |

## Threat Model Boundaries

| Category | In Scope | Out of Scope |
|---|---|---|
| **Data integrity** | CRDT convergence, CAS ref updates, patch ordering | Filesystem corruption, disk failure |
| **Authentication** | HMAC-SHA256 sync auth, key rotation, replay protection | User identity management, OAuth/OIDC |
| **Authorization** | None for sync: any valid sync key reads every writer's patches, and the sync server accepts no writes. `allowedWriters` only refuses a requester that reports an unlisted writer (see Writer Authorization) | Role-based access control, per-node ACLs, per-writer read or write limits |
| **Transport** | Body signing, tamper detection | TLS termination (delegated to reverse proxy) |
| **Availability** | Body size limits, the peer admission limit before authentication, the per-key rate limit (required on hosts that are not local), streaming for large graphs | DDoS protection and a global bound on traffic from many addresses ([#1164](https://github.com/git-stunts/git-warp/issues/1164)); provide these at a reverse proxy or firewall |
| **Supply chain** | `npm audit` in CI, pinned dependencies via lockfile | Runtime SCA scanning, SBOM generation |

## Writer Authorization

The built-in sync server supports an optional writer list, `allowedWriters`. A sync request carries the frontier of the requester (writer ID to tip SHA), not patches; the server sends patches in its response and does not apply patches from a request. The server refuses a request whose frontier names a writer ID that is not in the list.

The list does not limit what the server sends. A peer with a valid key that sends an empty frontier, or leaves unlisted writers out of its frontier, receives the patches of every writer, listed or not. The list is therefore not an access control for reads or for writes. To limit who can read a graph, limit who holds its sync keys.

No package entry point exposes `serve()` in v19.0.0, v20.0.0 or v21.0.0.

### Configuration

```js
await graph.serve({
  port: 3000,
  httpPort: new NodeHttpAdapter(),
  auth: {
    keys: { default: SyncSecret.fromString('your-shared-secret') },
    mode: 'enforce',
  },
  allowedWriters: ['alice', 'bob', 'node-1'],
});
```

### Rules

- Writer ID matching is **case-sensitive**. Each listed ID must match `[A-Za-z0-9._-]+`, have 1–64 characters and not contain `..`
- A non-empty list requires `auth`; without it `serve()` refuses to start. With `auth`, `serve()` refuses to start if a listed ID is invalid (`E_INVALID_WRITER_ID`) or the list is empty (`E_SYNC_AUTH_EMPTY_ALLOWED_WRITERS`)
- When `allowedWriters` is not set (default), the frontier is not checked
- When set, a request whose frontier names an unlisted writer receives HTTP 403 (`FORBIDDEN_WRITER`) in `enforce` mode. In `log-only` mode the server answers the request and, if the runtime has a logger, logs a warning. Without a logger, and because `serve()` does not expose the metric, `log-only` gives no signal
- A request with an empty frontier names no writer, so this check passes it
- The sync auth service counts each frontier that fails the check in its `forbiddenWriterRejects` metric, in both modes. `serve()` does not expose this metric
- Before v21.0.0, `serve()` did not pass `allowedWriters` to the server, so the list had no effect ([#1163](https://github.com/git-stunts/git-warp/issues/1163))

## Reporting a Vulnerability

If you discover a security vulnerability, please send an e-mail to [james@flyingrobots.dev](mailto:james@flyingrobots.dev).
