/**
 * GCPolicy - Garbage collection policy for WARP V5.
 */

import WarpError from '../errors/WarpError.js';

/**
 * @typedef {Object} GCPolicy
 * @property {boolean} enabled - Whether automatic GC is enabled (default: false)
 * @property {number} tombstoneRatioThreshold - Ratio of tombstones that triggers GC (0.0-1.0)
 * @property {number} entryCountThreshold - Total entries that triggers GC
 * @property {number} minPatchesSinceCompaction - Minimum patches between GCs
 * @property {number} maxTimeSinceCompaction - Maximum time (ms) between GCs
 * @property {boolean} compactOnCheckpoint - Whether to auto-compact on checkpoint
 */

/**
 * @typedef {Object} GCShouldRunResult
 * @property {boolean} shouldRun - Whether GC should run
 * @property {string[]} reasons - Reasons for running (or not)
 */

/**
 * @typedef {Object} GCExecuteResult
 * @property {number} nodesCompacted - Number of node entries compacted (always 0 on 16.x since v16.0.2)
 * @property {number} edgesCompacted - Number of edge entries compacted (always 0 on 16.x since v16.0.2)
 * @property {number} tombstonesRemoved - Total tombstones removed (always 0 on 16.x since v16.0.2)
 * @property {number} propertiesPruned - Property registers dropped (always 0 on 16.x since v16.0.2)
 * @property {number} durationMs - Time taken in milliseconds
 */

/**
 * @typedef {Object} GCInputMetrics
 * @property {number} tombstoneRatio - Current tombstone ratio
 * @property {number} totalEntries - Total entries in state
 * @property {number} patchesSinceCompaction - Patches applied since last GC
 * @property {number} timeSinceCompaction - Time (ms) since last GC
 */

/** @type {Readonly<GCPolicy>} */
export const DEFAULT_GC_POLICY = Object.freeze({
  enabled: false, // Must opt-in to automatic GC
  tombstoneRatioThreshold: 0.3, // 30% tombstones triggers GC
  entryCountThreshold: 50000, // 50K entries triggers GC
  minPatchesSinceCompaction: 1000, // Min patches between GCs
  maxTimeSinceCompaction: 86400000, // 24 hours max between GCs
  compactOnCheckpoint: true, // Auto-compact on checkpoint
});

/**
 * Determines if GC should run based on metrics and policy.
 * @param {GCInputMetrics} metrics
 * @param {GCPolicy} policy
 * @returns {GCShouldRunResult}
 */
export function shouldRunGC(metrics, policy) {
  const reasons = [];

  // Check tombstone ratio threshold
  if (metrics.tombstoneRatio > policy.tombstoneRatioThreshold) {
    reasons.push(
      `Tombstone ratio ${(metrics.tombstoneRatio * 100).toFixed(1)}% exceeds threshold ${(policy.tombstoneRatioThreshold * 100).toFixed(1)}%`
    );
  }

  // Check entry count threshold
  if (metrics.totalEntries > policy.entryCountThreshold) {
    reasons.push(
      `Entry count ${metrics.totalEntries} exceeds threshold ${policy.entryCountThreshold}`
    );
  }

  // Check patches since compaction
  if (metrics.patchesSinceCompaction > policy.minPatchesSinceCompaction) {
    reasons.push(
      `Patches since compaction ${metrics.patchesSinceCompaction} exceeds minimum ${policy.minPatchesSinceCompaction}`
    );
  }

  // Check time since compaction
  if (metrics.timeSinceCompaction > policy.maxTimeSinceCompaction) {
    reasons.push(
      `Time since compaction ${metrics.timeSinceCompaction}ms exceeds maximum ${policy.maxTimeSinceCompaction}ms`
    );
  }

  return {
    shouldRun: reasons.length > 0,
    reasons,
  };
}

/**
 * Executes GC on state under the v16.0.2 retention containment (#1031).
 *
 * GC on this line reclaims nothing. Every removal leaves causal evidence that
 * later joins still depend on:
 *
 * - Tombstoned membership dots. Retiring a removed dot lets a stale state that
 *   still carries the original addition resurrect the removed node or edge
 *   after a join (#911).
 * - Property registers of dead nodes and edges. A property written after a
 *   removal reappears when the element is re-added, so deleting it makes a
 *   swept replica disagree with an unswept one.
 * - Edge birth events of dead edges. The birth event hides properties from an
 *   earlier incarnation; deleting it lets a delayed, older property become
 *   visible after a concurrent re-add.
 *
 * v16.0.1 deleted all three at the applied frontier, which can diverge
 * replicas. Until a safe retirement protocol exists, this line keeps the
 * evidence and gives up reclamation. The result keeps its published shape and
 * reports zero for every reclamation count.
 *
 * Does not mutate state, so callers that clone-then-swap keep working.
 *
 * @param {import('./JoinReducer.js').WarpStateV5} _state - State to collect (retained unchanged)
 * @param {import('../crdt/VersionVector.js').VersionVector} appliedVV - Version vector cutoff
 * @returns {GCExecuteResult}
 * @throws {WarpError} E_GC_INVALID_VV if appliedVV is not a Map
 */
export function executeGC(_state, appliedVV) {
  if (!(appliedVV instanceof Map)) {
    throw new WarpError(
      'executeGC requires appliedVV to be a Map (VersionVector)',
      'E_GC_INVALID_VV',
    );
  }

  return {
    nodesCompacted: 0,
    edgesCompacted: 0,
    tombstonesRemoved: 0,
    propertiesPruned: 0,
    durationMs: 0,
  };
}
