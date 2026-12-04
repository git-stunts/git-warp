#!/usr/bin/env bash
# Prints the tag of the shared dependency image, git-warp-deps:<hash>, and builds it
# first if this host does not have it. The image is the `deps` stage of
# docker/Dockerfile.node22-slim: toolchain and installed dependencies, no project
# source. <hash> covers exactly the files that stage copies, so a change to any of
# them selects a new image, and every other change reuses the existing one.
#
# Concurrent callers (agents in other worktrees) wait on one host lock instead of
# building the same image at once. A lock whose owner process is gone is taken over.
# This script never deletes the image; jobs share it.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
lock_root=${GIT_WARP_DEPS_LOCK_DIR:-/tmp}
lock_wait=${GIT_WARP_DEPS_LOCK_WAIT:-1800}
[[ "$lock_wait" =~ ^[0-9]+$ ]] || { echo "GIT_WARP_DEPS_LOCK_WAIT is not a whole number of seconds" >&2; exit 1; }
lock_wait=$((10#$lock_wait))
# A lock directory with no owner file is a lock whose creator died between mkdir and the
# owner write. Once it is older than this many minutes, it is taken over like a dead owner's.
ownerless_minutes=1

# The inputs of the `deps` stage. Keep in step with its COPY lines. patches/ comes from the
# index, like the test context, so untracked or ignored files never enter the shared image.
inputs=(docker/Dockerfile.node22-slim package.json package-lock.json
  scripts/TrailerCodecDeclarationInstaller.ts scripts/setup-hooks.ts
  test/fixtures/v20-reader/package.json test/fixtures/v20-reader/package-lock.json)
patch_list=$(mktemp)
git -C "$ROOT" ls-files -z --cached -- patches > "$patch_list" || { rm -f "$patch_list"; exit 1; }
while IFS= read -r -d '' path; do inputs+=("$path"); done < "$patch_list"
rm -f "$patch_list"

manifest=$(for path in "${inputs[@]}"; do
  [[ -f "$ROOT/$path" && ! -L "$ROOT/$path" ]] || { echo "Missing dependency input: $path" >&2; exit 1; }
  printf '%s %s\n' "$(git hash-object --no-filters -- "$ROOT/$path")" "$path"
done)
hash=$(printf '%s\n' "$manifest" | git hash-object --stdin)
image="git-warp-deps:${hash:0:16}"

if docker image inspect "$image" >/dev/null 2>&1; then
  printf '%s\n' "$image"
  exit 0
fi

lock="$lock_root/git-warp-deps-${hash:0:16}.lock"
context=''
release() {
  local status=$?
  [[ -z "$context" ]] || rm -rf "$context"
  if [[ -f "$lock/owner" && "$(cat "$lock/owner" 2>/dev/null)" == "$$" ]]; then rm -rf "$lock"; fi
  exit "$status"
}
trap release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Succeeds when the lock is stale: its owner process has ended, or it has had no owner for
# longer than ownerless_minutes.
lock_is_stale() {
  local owner=$1
  if [[ "$owner" =~ ^[0-9]+$ ]]; then
    # kill -0 also fails for a live process that this user may not signal; ps sees it.
    if kill -0 "$owner" 2>/dev/null || ps -p "$owner" >/dev/null 2>&1; then return 1; fi
    return 0
  else
    [[ -z "$owner" && -n "$(find "$lock" -maxdepth 0 -mmin +"$ownerless_minutes" 2>/dev/null)" ]]
  fi
}

# Moves a stale lock aside and removes it. Rename, then confirm that the renamed lock is
# still the stale one, so a lock that another waiter took over in between is put back.
# Two waiters can still both take over one stale lock and build once each; both builds
# produce the same tag from the same inputs, so the cost is time, not correctness.
take_over() {
  local owner=$1 stale="$lock.stale.$$"
  mv "$lock" "$stale" 2>/dev/null || return 1
  if [[ "$(cat "$stale/owner" 2>/dev/null || true)" == "$owner" ]]; then
    echo "Took over the dependency image lock of ${owner:+ended process }${owner:-a creator that never recorded its owner}" >&2
    rm -rf "$stale"
    return 0
  fi
  mv "$stale" "$lock" 2>/dev/null || rm -rf "$stale"
  return 1
}

waited=0
until mkdir "$lock" 2>/dev/null; do
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  # A takeover that fails (the lock cannot be renamed, or changed hands) falls through to
  # the bounded wait below, so the loop never spins without counting.
  if lock_is_stale "$owner" && take_over "$owner"; then
    continue
  fi
  if (( waited >= lock_wait )); then
    echo "Timed out after ${lock_wait}s waiting for the dependency image lock $lock" >&2
    exit 1
  fi
  if (( waited % 30 == 0 )); then echo "Waiting for another job to build $image" >&2; fi
  sleep 1
  waited=$((waited + 1))
done
printf '%s\n' "$$" > "$lock/owner"

# Another job may have built it while this one waited.
if ! docker image inspect "$image" >/dev/null 2>&1; then
  context=$(mktemp -d)
  for path in "${inputs[@]}"; do
    mkdir -p "$context/$(dirname "$path")"
    cp "$ROOT/$path" "$context/$path"
  done
  echo "Building shared dependency image $image" >&2
  docker build --target deps --tag "$image" \
    --file "$context/docker/Dockerfile.node22-slim" "$context" >&2
fi
printf '%s\n' "$image"
