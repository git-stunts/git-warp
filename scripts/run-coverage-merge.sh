#!/usr/bin/env bash
# Merges the blob reports of an N-shard coverage run (npm run test:coverage:shard -- k/N)
# from coverage-shards/ into coverage/, and applies the coverage threshold (#1327).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
count=${1:-}
if [[ ! "$count" =~ ^[1-9][0-9]*$ ]]; then
  echo 'Usage: run-coverage-merge.sh <shard count>' >&2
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
exec bash "$ROOT/scripts/run-in-docker.sh" "${imports[@]}" --export-directory coverage -- \
  node scripts/RunCoverageTests.ts merge "$count"
