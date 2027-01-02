#!/usr/bin/env bash
# Merges the blob reports of an N-shard coverage run (npm run test:coverage:shard -- k/N)
# from coverage-shards/ into coverage/, and applies the coverage threshold (#1327).
#
# --installed-dependencies: do not build the test image. The merge runs no test, so a plain
# Node.js container with a copy of this tree and of its dependencies is sufficient. They come from
# the archive of the test container that CI restored, or else from the node_modules/ of a Linux host
# where `npm ci` just ran, as in the coverage-threshold job (#1662).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
count=${1:-}
route=${2:-image}
if [[ ! "$count" =~ ^[1-9][0-9]*$ || ! "$route" =~ ^(image|--installed-dependencies)$ ]]; then
  echo 'Usage: run-coverage-merge.sh <shard count> [--installed-dependencies]' >&2
  exit 2
fi
expected=()
for ((index = 1; index <= count; index++)); do
  expected+=("coverage-shards/blob-${index}-${count}.json")
done

# Shards are artifacts, so the source copy must not contain this tree.
tracked_shards=$(git -C "$ROOT" ls-files -- ':(icase,literal)coverage-shards')
if [[ -n "$tracked_shards" || -L "$ROOT/coverage-shards" ]]; then
  echo 'Invalid or tracked Docker artifact path: coverage-shards' >&2
  exit 1
fi
# Check the whole host directory before Docker copies only the declared inputs.
shopt -s dotglob nullglob
for entry in "$ROOT"/coverage-shards/*; do
  for blob in "${expected[@]}"; do
    if [[ "$entry" == "$ROOT/$blob" ]]; then
      continue 2
    fi
  done
  echo "run-coverage-merge: incomplete shard set of ${count}; unexpected coverage-shards/${entry##*/}" >&2
  exit 1
done

imports=()
entries=(directory:coverage)
for blob in "${expected[@]}"; do
  if [[ -L "$ROOT/$blob" ]]; then
    echo "Refusing symlink in coverage shard: $blob" >&2
    exit 1
  fi
  if [[ ! -f "$ROOT/$blob" ]]; then
    echo "run-coverage-merge: incomplete shard set of ${count}; missing ${blob}" >&2
    exit 1
  fi
  imports+=(--import-file "$blob")
  entries+=("input:$blob")
done
if [[ "$route" == image ]]; then
  exec bash "$ROOT/scripts/run-in-docker.sh" "${imports[@]}" --export-directory coverage -- \
    node scripts/RunCoverageTests.ts merge "$count"
fi

exec bash "$ROOT/scripts/RunDockerTestContainer.sh" --installed-dependencies 0 0 \
  "${#entries[@]}" "${entries[@]}" -- node scripts/RunCoverageTests.ts merge "$count"
