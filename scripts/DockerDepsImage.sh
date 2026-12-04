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
# building the same image at once. A lock whose owner process is gone is taken over
# (see take_over). Every wait is bounded. This script never deletes the image; jobs
# share it.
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

context=$(mktemp -d)
lock=''
guard=''
holding_guard=0
release() {
  local status=$?
  rm -rf "$context"
  if [[ "$holding_guard" == 1 ]]; then rmdir "$guard" 2>/dev/null || true; fi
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
guard="$lock.takeover"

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

# Removes a stale lock. Only the holder of the takeover guard (the mkdir lock $lock.takeover)
# removes another job's lock, and it reads the owner and judges the lock stale again while it
# holds the guard. From then until the removal, nobody else can remove or replace the lock:
# other takers need the guard, an ended owner never releases it, and nobody can create the
# lock while it exists. A lock that is live when the guard is taken is therefore never
# removed, and a lock that one taker removed and another job then created is judged afresh.
# A taker that dies while it holds the guard (SIGKILL; other exits give it back) leaves the
# guard behind: later jobs then cannot take over, and wait until their bound.
take_over() {
  local owner
  mkdir "$guard" 2>/dev/null || return 1
  holding_guard=1
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  if lock_is_stale "$owner" && rm -rf "$lock" 2>/dev/null; then
    rmdir "$guard"
    holding_guard=0
    echo "Took over the dependency image lock of ${owner:+ended process }${owner:-a creator that never recorded its owner}" >&2
    return 0
  fi
  rmdir "$guard"
  holding_guard=0
  return 1
}

waited=0
until mkdir "$lock" 2>/dev/null; do
  owner=$(cat "$lock/owner" 2>/dev/null || true)
  # A takeover that fails (the guard is held, the lock is no longer stale, or it cannot be
  # removed) falls through to the bounded wait below, so the loop never spins without counting.
  if lock_is_stale "$owner" && take_over; then
    continue
  fi
  if (( waited >= lock_wait )); then
    echo "Timed out after ${lock_wait}s waiting for the dependency image lock $lock" >&2
    if [[ -d "$guard" ]]; then
      echo "The takeover guard $guard exists. If no job is taking the lock over, remove both directories." >&2
    fi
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
