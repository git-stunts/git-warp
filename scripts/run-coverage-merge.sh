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
for blob in "${expected[@]}"; do
  if [[ ! -f "$ROOT/$blob" ]]; then
    echo "run-coverage-merge: incomplete shard set of ${count}; missing ${blob}" >&2
    exit 1
  fi
  imports+=(--import-file "$blob")
done
if [[ "$route" == image ]]; then
  exec bash "$ROOT/scripts/run-in-docker.sh" "${imports[@]}" --export-directory coverage -- \
    node scripts/RunCoverageTests.ts merge "$count"
fi

archive="$ROOT/.test-container/dependencies.tar.zst"
[[ -s "$archive" || -d "$ROOT/node_modules" && ! -L "$ROOT/node_modules" ]] || {
  echo 'run-coverage-merge: --installed-dependencies needs the node_modules directory that npm ci made' >&2
  exit 1
}
# The reports name each source by its path in the test image, so the tree goes to /app here too.
container=$(docker create --init --workdir /app node:22-slim sleep infinity)
# GitHub deletes a hosted runner with its job, so there is no container to remove.
if [[ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then trap 'docker rm --force "$container" >/dev/null' EXIT; fi
docker start "$container" >/dev/null
cd "$ROOT"
if [[ -s "$archive" ]]; then
  zstd --decompress --stdout "$archive" | docker exec --interactive "$container" tar --no-same-owner -C /app -xf -
  dependencies=()
else
  dependencies=(node_modules)
fi
{ git ls-files -z; printf '%s\0' ${dependencies[@]+"${dependencies[@]}"} "${expected[@]}"; } \
  | tar --null -T - -cf - | docker exec --interactive "$container" tar --no-same-owner -C /app -xf -
echo 'run-coverage-merge: the container holds the tree, its dependencies and the shard reports'
docker exec "$container" node scripts/RunCoverageTests.ts merge "$count"
docker exec "$container" tar -C /app -cf - coverage | tar -xf -
