import { z } from 'zod';

/** Categories whose names start with this prefix are selection-plane records. */
export const PLANE_PREFIX = 'selection';

/** A representative workload gates the net stop rule; a worst-case witness is a diagnostic. */
export type WorkloadRole = 'representative' | 'worst-case';

const BYTES = z.number().finite().nonnegative();

export const WORKLOAD_COST_WIRE = z.object({
  workload: z.string().min(1),
  role: z.enum(['representative', 'worst-case']),
  writes: z.number().int().positive(),
  total: BYTES,
  plane: BYTES,
  nonPlane: BYTES,
  p95: BYTES,
  p99: BYTES,
  max: BYTES,
  categories: z.record(z.string().min(1), BYTES),
}).strict();

type WorkloadCostFields = z.infer<typeof WORKLOAD_COST_WIRE>;

/** Tolerance for the floating sums of means that a report carries. */
const SUM_TOLERANCE = 1e-6;

/** The nearest-rank percentile of an ascending list: the smallest value with at least `fraction` of the list at or below it. */
export function nearestRank(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0 || !(fraction > 0 && fraction <= 1)) {
    throw new RangeError('A percentile needs at least one value and a fraction in (0, 1]');
  }
  return sorted[Math.ceil(fraction * sorted.length) - 1] ?? 0;
}

function isPlane(category: string): boolean {
  return category.startsWith(PLANE_PREFIX);
}

/**
 * The cost of one workload's measured writes: mean bytes per write in total,
 * in the selection plane and outside it, the tail of the total write, and the
 * mean bytes per write of each record category.
 */
export default class WorkloadCost {
  readonly workload: string;
  readonly role: WorkloadRole;
  readonly writes: number;
  readonly total: number;
  readonly plane: number;
  readonly nonPlane: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly categories: ReadonlyMap<string, number>;

  constructor(fields: WorkloadCostFields) {
    const valid = WORKLOAD_COST_WIRE.parse(fields);
    const planeSum = Object.entries(valid.categories).filter(([name]) => isPlane(name)).reduce((sum, [, bytes]) => sum + bytes, 0);
    const allSum = Object.values(valid.categories).reduce((sum, bytes) => sum + bytes, 0);
    if (Math.abs(valid.plane + valid.nonPlane - valid.total) > SUM_TOLERANCE
      || Math.abs(planeSum - valid.plane) > SUM_TOLERANCE || Math.abs(allSum - valid.total) > SUM_TOLERANCE) {
      throw new RangeError(`The costs of ${valid.workload} do not add up to its categories`);
    }
    if (!(valid.p95 <= valid.p99 && valid.p99 <= valid.max)) {
      throw new RangeError(`The tail of ${valid.workload} is not ordered p95 <= p99 <= max`);
    }
    this.workload = valid.workload;
    this.role = valid.role;
    this.writes = valid.writes;
    this.total = valid.total;
    this.plane = valid.plane;
    this.nonPlane = valid.nonPlane;
    this.p95 = valid.p95;
    this.p99 = valid.p99;
    this.max = valid.max;
    this.categories = new Map(Object.entries(valid.categories).sort(([left], [right]) => left.localeCompare(right)));
    Object.freeze(this);
  }

  /** The cost of the given writes, each a map from record category to the bytes that write stored. */
  static fromWrites(workload: string, role: WorkloadRole, writes: ReadonlyArray<ReadonlyMap<string, number>>): WorkloadCost {
    if (writes.length === 0) {
      throw new RangeError(`Workload ${workload} measured no writes`);
    }
    const sums = new Map<string, number>();
    const totals: number[] = [];
    for (const write of writes) {
      let total = 0;
      for (const [category, bytes] of write) {
        sums.set(category, (sums.get(category) ?? 0) + bytes);
        total += bytes;
      }
      totals.push(total);
    }
    const categories = Object.fromEntries([...sums].map(([category, bytes]) => [category, bytes / writes.length]));
    const sorted = [...totals].sort((left, right) => left - right);
    const plane = Object.entries(categories).filter(([name]) => isPlane(name)).reduce((sum, [, bytes]) => sum + bytes, 0);
    const total = Object.values(categories).reduce((sum, bytes) => sum + bytes, 0);
    return new WorkloadCost({
      workload, role, writes: writes.length, total, plane, nonPlane: total - plane,
      p95: nearestRank(sorted, 0.95), p99: nearestRank(sorted, 0.99), max: nearestRank(sorted, 1), categories,
    });
  }

  /** The plain fields of this cost, for a measurement run to print. */
  toJSON(): WorkloadCostFields {
    return {
      workload: this.workload, role: this.role, writes: this.writes, total: this.total, plane: this.plane,
      nonPlane: this.nonPlane, p95: this.p95, p99: this.p99, max: this.max, categories: Object.fromEntries(this.categories),
    };
  }
}
