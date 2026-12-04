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
imports=()
for ((index = 1; index <= count; index++)); do
  blob="coverage-shards/blob-${index}-${count}.json"
  if [[ ! -f "$ROOT/$blob" ]]; then
    echo "run-coverage-merge: incomplete shard set of ${count}; missing ${blob}" >&2
    exit 1
  fi
  imports+=(--import-file "$blob")
done
exec bash "$ROOT/scripts/run-in-docker.sh" "${imports[@]}" --export-directory coverage -- \
  node scripts/RunCoverageTests.ts merge "$count"
