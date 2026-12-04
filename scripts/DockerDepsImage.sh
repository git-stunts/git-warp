#!/usr/bin/env bash
# Prints the tag of the shared dependency image, git-warp-deps:<hash>, and builds it
# first if this host does not have it. The image is the `deps` stage of
# docker/Dockerfile.node22-slim: toolchain and installed dependencies, no project
# source. <hash> covers exactly the files that stage copies, so a change to any of
# them selects a new image, and every other change reuses the existing one.
#
# The inputs are copied into a private build context first. <hash> is computed from
# those copies and the build reads the same copies, so an input that changes in the
# worktree later (while this job waits for the lock, for example) can never enter an
# image under this tag.
#
# Concurrent callers (agents in other worktrees) wait on one host lock instead of
# building the same image at once. A stale lock (its owner process is gone) stops the
# run with the command that removes it; no job removes another job's lock. Every wait
# is bounded. This script never deletes the image; jobs share it.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
lock_root=${GIT_WARP_DEPS_LOCK_DIR:-/tmp}
lock_wait=${GIT_WARP_DEPS_LOCK_WAIT:-1800}
[[ "$lock_wait" =~ ^[0-9]+$ ]] || { echo "GIT_WARP_DEPS_LOCK_WAIT is not a whole number of seconds" >&2; exit 1; }
lock_wait=$((10#$lock_wait))
# A lock directory with no owner file is a lock whose creator died between mkdir and the
# owner write. Once it is older than this many minutes, it is stale like a dead owner's.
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

context=$(mktemp -d)
lock=''
release() {
  local status=$?
  rm -rf "$context"
  # Only this job's own lock is removed. No other job removes it, so it cannot have been
  # replaced since this job wrote its owner.
  if [[ -n "$lock" && -f "$lock/owner" && "$(cat "$lock/owner" 2>/dev/null)" == "$$" ]]; then rm -rf "$lock"; fi
  exit "$status"
}
trap release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

manifest=''
for path in "${inputs[@]}"; do
  [[ -f "$ROOT/$path" && ! -L "$ROOT/$path" ]] || { echo "Missing dependency input: $path" >&2; exit 1; }
  mkdir -p "$context/$(dirname "$path")"
  cp "$ROOT/$path" "$context/$path"
  object=$(git hash-object --no-filters -- "$context/$path")
  manifest+="$object $path"$'\n'
done
hash=$(printf '%s' "$manifest" | git hash-object --stdin)
image="git-warp-deps:${hash:0:16}"

if docker image inspect "$image" >/dev/null 2>&1; then
  printf '%s\n' "$image"
  exit 0
fi

lock="$lock_root/git-warp-deps-${hash:0:16}.lock"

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

# No job ever removes another job's lock. A directory lock has no atomic compare-and-swap, so
# any automatic takeover can delete a lock that a live job created in the gap between its
# check and its removal. A stale lock (its owner has ended, or it has had no owner for longer
# than ownerless_minutes) therefore stops the run at once, and the operator removes it. The
# owner can end between the read and the check, so a stale verdict is confirmed by a second
# read of the same owner before the run stops.
waited=0
until mkdir "$lock" 2>/dev/null; do
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  if lock_is_stale "$owner" && [[ "$(cat "$lock/owner" 2>/dev/null || true)" == "$owner" && -d "$lock" ]]; then
    if [[ -n "$owner" ]]; then reason="its owner process $owner has ended"; else reason="it has had no owner for over $ownerless_minutes minute"; fi
    echo "The dependency image lock $lock is stale: $reason." >&2
    echo "If no DockerDepsImage.sh job is running, remove it with: rm -r '$lock'" >&2
    exit 1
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
  echo "Building shared dependency image $image" >&2
  docker build --target deps --tag "$image" \
    --file "$context/docker/Dockerfile.node22-slim" "$context" >&2
fi
printf '%s\n' "$image"
