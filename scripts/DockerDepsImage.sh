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
[[ "$lock_wait" =~ ^[0-9]+$ ]]

# The inputs of the `deps` stage. Keep in step with its COPY lines.
inputs=(docker/Dockerfile.node22-slim package.json package-lock.json
  scripts/TrailerCodecDeclarationInstaller.ts scripts/setup-hooks.ts
  test/fixtures/v20-reader/package.json test/fixtures/v20-reader/package-lock.json)
while IFS= read -r -d '' path; do inputs+=("${path#"$ROOT"/}"); done \
  < <(find "$ROOT/patches" -type f -print0 | LC_ALL=C sort -z)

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

waited=0
until mkdir "$lock" 2>/dev/null; do
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  if [[ "$owner" =~ ^[0-9]+$ ]] && ! kill -0 "$owner" 2>/dev/null; then
    # Rename, then confirm the renamed lock is the stale one: a plain rm could remove
    # a lock that another waiter took over between the owner read and the removal.
    stale="$lock.stale.$$"
    if mv "$lock" "$stale" 2>/dev/null; then
      if [[ "$(cat "$stale/owner" 2>/dev/null || true)" == "$owner" ]]; then
        echo "Took over the dependency image lock of ended process $owner" >&2
        rm -rf "$stale"
      else
        mv "$stale" "$lock" 2>/dev/null || rm -rf "$stale"
      fi
    fi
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
