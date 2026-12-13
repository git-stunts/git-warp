#!/usr/bin/env bash
# Fast cached local harness for reproducing all 14 Spike #1435 experiments inside Docker.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
exec bash "$ROOT/scripts/run-in-docker.sh" npx vitest run --reporter=verbose \
  test/integration/application/Spike.frontierRelativeRecovery.core.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.differential.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.challenges.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.exp14.integration.test.ts \
  test/integration/application/Spike.frontierRelativeRecovery.exp15.integration.test.ts
