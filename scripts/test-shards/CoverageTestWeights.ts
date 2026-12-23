// SPDX-License-Identifier: Apache-2.0

/**
 * Measured durations, in whole seconds, of the slowest files of the coverage suite that
 * `scripts/RunCoverageTests.ts` partitions. Each value is the median Vitest file duration,
 * rounded up, that the four `coverage-shard` jobs reported for the file in 24 CI runs
 * (50914305422 to 50974607150, 2026-12-21 and 2026-12-22). The table holds each file whose
 * median was 2 s or more: 70 of about 1,270 files, which held 85 % of the test time.
 *
 * A file that the table does not name gets `DEFAULT_COVERAGE_WEIGHT`. A key that names no
 * current file has no effect on a plan, so a rename or a deletion does not have to update
 * the table; a unit test fails when more than one key in five is stale. Remeasure from the
 * job logs when the shards drift out of balance.
 */
export const COVERAGE_TEST_WEIGHTS: ReadonlyMap<string, number> = new Map([
  ['test/unit/scripts/coverage-runner.test.ts', 73],
  ['test/unit/scripts/public-surface-scanner.test.ts', 70],
  ['test/unit/domain/services/cone/ConeHubNewcomer.fixture.test.ts', 49],
  ['test/unit/domain/services/cone/ConeEquivalence.oracle.test.ts', 38],
  ['test/unit/domain/services/cone/ConeSelection.oracle.test.ts', 34],
  ['test/unit/scripts/release-artifact-command.test.ts', 33],
  ['test/unit/scripts/test-wall-clock-guard.test.ts', 28],
  ['test/unit/domain/services/read/TraversalNoninterferenceSpike.test.ts', 26],
  ['test/unit/benchmark/selectionCostWorkloads.test.ts', 25],
  ['test/unit/domain/properties/RemoveReplayOrder.property.test.ts', 24],
  ['test/unit/scripts/prune-private-declarations.test.ts', 22],
  ['test/unit/scripts/public-surface-coordinate-alias.test.ts', 22],
  ['test/unit/scripts/type-import-hygiene-shape.test.ts', 22],
  ['test/unit/scripts/public-surface-coordinate.test.ts', 21],
  ['test/unit/scripts/run-stable-unit-tests.test.ts', 18],
  ['test/unit/scripts/public-surface-coordinate-reexport.test.ts', 17],
  ['test/unit/domain/services/cone/ConeSelectionRepresentatives.test.ts', 16],
  ['test/unit/scripts/v18-migration-cli-docs.test.ts', 14],
  ['test/unit/application/SessionSeedTombstone.test.ts', 12],
  ['test/unit/cli/commands/retained-read-path.test.ts', 12],
  ['test/unit/scripts/mermaid-shutdown.test.ts', 12],
  ['test/unit/domain/retained/RetainedOrdinal.property.test.ts', 10],
  ['test/unit/scripts/compute-npm-dist-tag.test.ts', 10],
  ['test/unit/application/Warp.reads.retention.test.ts', 9],
  ['test/unit/scripts/public-surface-construction.test.ts', 9],
  ['test/unit/scripts/public-surface-package.test.ts', 9],
  ['test/integration/application/Runtime.entityAdmissionInventory.integration.test.ts', 8],
  ['test/unit/scripts/coverage-runner.shards.test.ts', 8],
  ['test/unit/scripts/dependency-glob-compatibility.test.ts', 8],
  ['test/unit/scripts/docker-watch-lifecycle.test.ts', 7],
  ['test/unit/scripts/machine-local-path-policy.test.ts', 7],
  ['test/unit/scripts/package-payload-dependencies.test.ts', 7],
  ['test/unit/scripts/packed-workspace-consumer.test.ts', 7],
  ['test/unit/scripts/pre-commit-hook.test.ts', 7],
  ['test/unit/scripts/v20-to-v21-migration.test.ts', 7],
  ['test/unit/scripts/v21-dot-repair.test.ts', 7],
  ['test/unit/application/WarpWriteComposition.test.ts', 6],
  ['test/unit/benchmark/coneShowcaseScaleRun.test.ts', 6],
  ['test/unit/domain/IntentSequence.test.ts', 6],
  ['test/unit/infrastructure/adapters/GitWriteOutcomeLedger.test.ts', 6],
  ['test/unit/scripts/MermaidNativeOwnership.test.ts', 6],
  ['test/unit/scripts/storage-ownership-boundary.test.ts', 6],
  ['test/unit/scripts/v18-v17-fixture-wet-run-harness.test.ts', 6],
  ['test/unit/application/RetainedConeRead.settlementRace.test.ts', 5],
  ['test/unit/domain/services/cone/ConeStrandOverlay.oracle.test.ts', 5],
  ['test/unit/domain/services/write/WriteRaceRetention.test.ts', 5],
  ['test/unit/infrastructure/adapters/GitConeRecordStoreAdapter.test.ts', 5],
  ['test/unit/scripts/MermaidRenderSupervisor.test.ts', 5],
  ['test/unit/scripts/v18-to-v19-finalization.test.ts', 5],
  ['test/unit/application/CheckpointTailEarlyRemove.test.ts', 4],
  ['test/unit/cli/commands/mcp.test.ts', 4],
  ['test/unit/domain/services/controllers/SyncServerLauncher.test.ts', 4],
  ['test/unit/domain/services/read/ConeNeighbourhoodPager.test.ts', 4],
  ['test/unit/infrastructure/adapters/GitReplicaIdentityAdapter.test.ts', 4],
  ['test/unit/scripts/StandaloneRuntimeOpeners.test.ts', 4],
  ['test/unit/scripts/v16-to-v17-upgrade.test.ts', 4],
  ['test/unit/scripts/v18-graph-model-migration-command-cli.test.ts', 4],
  ['test/unit/scripts/v20-to-v21-resume.test.ts', 4],
  ['test/unit/application/MaterializeReceiptsAgreement.test.ts', 3],
  ['test/unit/application/RetainedConeRead.test.ts', 3],
  ['test/unit/application/Warp.readsAfterClose.test.ts', 3],
  ['test/unit/benchmark/coneShowcaseRefusedRead.test.ts', 3],
  ['test/unit/benchmark/coneShowcaseScaleWorker.test.ts', 3],
  ['test/unit/boundary/domain-default-port-modules.test.ts', 3],
  ['test/unit/domain/AtomicDescriptorByteBudgetReader.test.ts', 3],
  ['test/unit/domain/WarpGraph.noCoordination.test.ts', 3],
  ['test/unit/domain/WarpGraph.watch.test.ts', 3],
  ['test/unit/scripts/coverage-docker-route.test.ts', 3],
  ['test/unit/scripts/v18-migration-cli.test.ts', 3],
  ['test/unit/scripts/v18-to-v19-scratch.test.ts', 3],
]);

/**
 * The weight of a file that the table does not name. The 1,200 files below the table's
 * limit took 0.1 s of tests each (mean) plus their share of the import and transform time.
 */
export const DEFAULT_COVERAGE_WEIGHT = 1;
