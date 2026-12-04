#!/usr/bin/env bash
# COPY-only cost displacement ledger for the selection plane (#816).
# Usage: scripts/RunSelectionCostLedger.sh <baseline-ref> [f1 patches]
# Measures every ledger workload twice in one image built from the committed
# tree of HEAD: once on HEAD's src/ (the candidate), and once with src/
# replaced by the baseline ref's src/ (the matched baseline: same workloads,
# same measurement code). Then it prints the ledger, and exits 1 when a
# representative workload's net write regresses past the stop ratio. A dirty
# working tree is refused, so the evidence names exactly the commits it measured.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [[ $# -lt 1 ]]; then
  echo 'usage: scripts/RunSelectionCostLedger.sh <baseline-ref> [f1 patches]' >&2
  exit 2
fi
if [[ -n "$(git -C "$ROOT" status --porcelain --untracked-files=normal)" ]]; then
  echo 'RunSelectionCostLedger: refusing a dirty working tree; commit the changes first, so the evidence names what it measured' >&2
  exit 2
fi
head=$(git -C "$ROOT" rev-parse HEAD)
base=$(git -C "$ROOT" rev-parse --verify "$1^{commit}")
patches=${2:-30000}
image="git-warp-selection-cost:run-$$"
evidence="$ROOT/.ratchet/selection-cost/${head:0:9}-vs-${base:0:9}-$$"
mkdir -p "$evidence"
cleanup() {
  status=$?
  trap - EXIT
  if docker image inspect "$image" >/dev/null 2>&1; then
    docker image rm "$image" >/dev/null || status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$ROOT" archive --format=tar "$head" |
  docker build --file docker/Dockerfile.node22-slim --tag "$image" - >"$evidence/build.log" 2>&1
docker run --rm "$image" node test/performance/selection-write-cost.ts "$patches" >"$evidence/candidate.json"
git -C "$ROOT" archive --format=tar "$base" src |
  docker run --rm -i "$image" sh -c \
    'rm -rf src && tar -x && exec node test/performance/selection-write-cost.ts "$0"' "$patches" >"$evidence/baseline.json"
status=0
{
  printf '{"baseline":'
  cat "$evidence/baseline.json"
  printf ',"candidate":'
  cat "$evidence/candidate.json"
  printf '}\n'
} | docker run --rm -i "$image" node test/performance/selection-cost-ledger.ts | tee "$evidence/ledger.md" || status=$?
printf 'Candidate %s, baseline %s\nEvidence: %s\n' "$head" "$base" "${evidence#"$ROOT/"}"
exit "$status"
