import type WorkloadCost from './WorkloadCost.ts';

/** The amended #816 stop rule: a net regression above this share of the matched baseline's write stops the slice. */
export const NET_STOP_RATIO = 0.1;

/**
 * One line of the cost displacement ledger: what a candidate's selection
 * plane adds, what non-plane cost it eliminates, and the net change of the
 * whole write against a matched baseline. Net = added - eliminated.
 */
export default class CostDisplacement {
  readonly baseline: WorkloadCost;
  readonly candidate: WorkloadCost;
  /** Selection-plane bytes per write the candidate adds over the baseline (negative when it removes some). */
  readonly addedPlane: number;
  /** Non-plane bytes per write the candidate no longer writes (negative when it writes more). */
  readonly eliminatedNonPlane: number;
  /** Change of the whole mean write, candidate minus baseline. */
  readonly net: number;
  /** The net change as a share of the baseline's mean write. */
  readonly netRatio: number;

  constructor(baseline: WorkloadCost, candidate: WorkloadCost) {
    if (baseline.workload !== candidate.workload || baseline.role !== candidate.role || baseline.writes !== candidate.writes) {
      throw new RangeError(`Workload ${candidate.workload} has no matched baseline: the name, role or write count differ`);
    }
    if (baseline.total === 0) {
      throw new RangeError(`The baseline of ${baseline.workload} writes no bytes`);
    }
    this.baseline = baseline;
    this.candidate = candidate;
    this.addedPlane = candidate.plane - baseline.plane;
    this.eliminatedNonPlane = baseline.nonPlane - candidate.nonPlane;
    this.net = candidate.total - baseline.total;
    this.netRatio = this.net / baseline.total;
    Object.freeze(this);
  }

  get workload(): string {
    return this.candidate.workload;
  }

  /** True when this is a representative workload whose net regression exceeds the stop ratio. */
  get stops(): boolean {
    return this.candidate.role === 'representative' && this.netRatio > NET_STOP_RATIO;
  }
}
