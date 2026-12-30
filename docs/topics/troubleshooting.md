---
title: Troubleshooting
summary: Helps operators diagnose observable git-warp failures from symptoms using bounded checks and receipt inspection.
type: troubleshooting
visibility: public
created: 2026-06-24T12:41:25-07:00
---

# Troubleshooting

Use this page when an observable v19 behavior is wrong and you need the next bounded check.

## An Observation has no Readings

Run the same generated Observer with `--json` or `--jsonl` and inspect the Observation Receipt:

```bash
git warp observe \
  --repo ./team-repo \
  --lane users \
  --observer users.exists \
  --reading '{"kind":"node.exists","subject":"user:alice"}' \
  --json
```

An empty accepted Observation is different from an obstructed Observation. The Receipt records that distinction.

## A bounded basis is unavailable

`E_OPTIC_NO_BOUNDED_BASIS` means the Runtime could not prove the bounded basis needed by the Observer. It is not a missing-value result.

Prepare the local materialization basis explicitly:

```bash
git warp repair \
  --repo ./team-repo \
  --lane users \
  --action materialization
```

Then retry the Observation. Use `git warp doctor --lane users` if repair fails.

## Fetched changes are missing

Normal branch fetches do not always include WARP refs. Receive other writers' chains with the no-prune, unforced recipe in [Sync WARP refs](sync.md#receive-other-writers), then reopen the Runtime and check the Lane:

```bash
git warp doctor --repo ./team-repo --lane users
git warp audit --repo ./team-repo --lane users
```

Do not fetch a whole `refs/warp/<lane>/*` wildcard: with `fetch.prune` enabled it deletes this clone's unpublished writer chain.

If refs are present but the same bounded Observer still differs, preserve the repository before attempting any repair.

## A Lane reports a missing substrate marker

`E_SUBSTRATE_MARKER_MISSING` means the Lane has WARP refs but no `refs/warp/<lane>/substrate-version` marker, and its writer heads are current patch commits or show no patch evidence. This usually means writer chains were fetched without the marker. Receive them again with the recipe in [Sync WARP refs](sync.md#receive-other-writers), which fetches the marker with the chains and refuses a hub whose marker is missing or different. git-warp does not create a marker over existing refs.

`E_SUBSTRATE_MIGRATION_REQUIRED` is different: a writer head is a v18 patch commit, so run the one-shot [v18-to-v19 migration](../migrations/v19/public-api.md#migrate-retained-v18-state-first). `E_SUBSTRATE_VERSION_UNSUPPORTED` means a marker exists but is not the current one.

## State differs across clones

Compare the same Lane, WARP refs, visible writers, and audit posture:

```bash
git warp doctor --repo ./clone-a --lane users
git warp doctor --repo ./clone-b --lane users
git warp audit --repo ./clone-a --lane users
git warp audit --repo ./clone-b --lane users
```

Do not rewrite authoritative writer refs as a diagnostic shortcut.

## A strand cannot reopen

v21 removed public strands, including `Runtime.strand` and the CLI `--strand` option ([#1054](https://github.com/git-stunts/git-warp/issues/1054)), so no v21 package entry point or `git warp` command reopens a strand or raises `E_WARP_WORLDLINE_STRAND_COORDINATE_UNAVAILABLE`. Coordinate-derived strands are planned in [#1053](https://github.com/git-stunts/git-warp/issues/1053). See the [v21 migration guide](../migrations/v21/README.md#api-changes).

## A saved Settlement artifact cannot be applied

v21 removed settlement, including the `git warp settle` command ([#1054](https://github.com/git-stunts/git-warp/issues/1054)). v21 has no replacement, so a plan artifact saved by v20 cannot be applied. See the [v21 migration guide](../migrations/v21/README.md#api-changes).

## CAS content cannot be restored

Missing content bytes are a git-cas/storage problem, not an Observer problem. Repair may remove invalid derived entries, but it cannot recreate missing authoritative bytes. Preserve history and repair the storage boundary first.

## The CLI cannot find a Lane

Pass the Lane explicitly when a repository contains more than one:

```bash
git warp doctor --repo ./team-repo --lane users
```

Also confirm that `--repo` identifies the Git repository that owns the WARP refs.

## See also

- [CLI](cli.md)
- [Strands](strands.md)
- [Git substrate](git-substrate.md)
- [Content and CAS](content-and-cas.md)
