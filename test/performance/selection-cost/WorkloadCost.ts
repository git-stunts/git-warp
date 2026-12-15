import { z } from 'zod';
import itemAt from './ListItem.ts';
import RootCost, { ROOT_COST_WIRE } from './RootCost.ts';
import type WriteSample from './WriteSample.ts';

/** Categories whose names start with this prefix are selection-plane records. */
export const PLANE_PREFIX = 'selection';
/** Plane categories that hold one of these markers are directory records (pages before #1292; leaves and roots after): the reorganization overhead, apart from index blocks. */
const DIRECTORY_MARKERS = [':SelectionDirectoryPage:', ':SelectionDirectoryLeaf:', ':SelectionDirectoryRoot:', ':SelectionDirectoryBucket:', ':SelectionDirectoryBranch:'];
/** Plane categories that hold this marker are directory roots (#1292), accounted apart from leaves. */
const ROOT_MARKERS = [':SelectionDirectoryRoot:', ':SelectionDirectoryBucket:root:', ':SelectionDirectoryBranch:root:'];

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
  directoryPages: z.object({ mean: BYTES, max: z.number().int().nonnegative() }).strict(),
  latencyMs: z.object({ mean: BYTES, p99: BYTES, max: BYTES }).strict(),
  operations: z.record(z.string().min(1), z.object({ writes: z.number().int().positive(), mean: BYTES }).strict()),
  roots: ROOT_COST_WIRE,
}).strict();

type WorkloadCostFields = z.infer<typeof WORKLOAD_COST_WIRE>;

/** Tolerance for the floating sums of means that a report carries. */
const SUM_TOLERANCE = 1e-6;

/** The nearest-rank percentile of an ascending list: the smallest value with at least `fraction` of the list at or below it. */
export function nearestRank(sorted: readonly number[], fraction: number): number {
  if (!(fraction > 0 && fraction <= 1)) {
    throw new RangeError('A percentile needs a fraction in (0, 1]');
  }
  return itemAt(sorted, Math.ceil(fraction * sorted.length) - 1);
}

function isPlane(category: string): boolean {
  return category.startsWith(PLANE_PREFIX);
}

function ascending(values: readonly number[]): number[] {
  return [...values].sort((left, right) => left - right);
}

/**
 * The cost of one workload's measured writes: mean bytes per write in total,
 * in the selection plane and outside it, the tail of the total write, the
 * mean bytes per write of each record category, the directory pages each
 * write rewrote, and the write latency.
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
  readonly directoryPages: Readonly<{ mean: number; max: number }>;
  readonly latencyMs: Readonly<{ mean: number; p99: number; max: number }>;
  /** Mean bytes per write of each labelled operation, by label. */
  readonly operations: ReadonlyMap<string, Readonly<{ writes: number; mean: number }>>;
  /** Mean directory-root costs per write (#1292); zero for a layout without roots. */
  readonly roots: RootCost;

  constructor(fields: WorkloadCostFields) {
    const valid = WORKLOAD_COST_WIRE.parse(fields);
    const planeSum = Object.entries(valid.categories).filter(([name]) => isPlane(name)).reduce((sum, [, bytes]) => sum + bytes, 0);
    const allSum = Object.values(valid.categories).reduce((sum, bytes) => sum + bytes, 0);
    if (Math.abs(valid.plane + valid.nonPlane - valid.total) > SUM_TOLERANCE
      || Math.abs(planeSum - valid.plane) > SUM_TOLERANCE || Math.abs(allSum - valid.total) > SUM_TOLERANCE) {
      throw new RangeError(`The costs of ${valid.workload} do not add up to its categories`);
    }
    if (!(valid.p95 <= valid.p99 && valid.p99 <= valid.max)
      || !(valid.latencyMs.p99 <= valid.latencyMs.max) || !(valid.directoryPages.mean <= valid.directoryPages.max)) {
      throw new RangeError(`The tail of ${valid.workload} is not ordered`);
    }
    if (Object.values(valid.operations).reduce((sum, operation) => sum + operation.writes, 0) > valid.writes) {
      throw new RangeError(`The costs of ${valid.workload} label more operations than writes`);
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
    this.directoryPages = Object.freeze({ ...valid.directoryPages });
    this.latencyMs = Object.freeze({ ...valid.latencyMs });
    this.operations = new Map(Object.entries(valid.operations).sort(([left], [right]) => left.localeCompare(right))
      .map(([name, operation]) => [name, Object.freeze({ ...operation })]));
    this.roots = new RootCost(valid.roots);
    Object.freeze(this);
  }

  /** The cost of the given measured writes. */
  static fromWrites(workload: string, role: WorkloadRole, writes: readonly WriteSample[]): WorkloadCost {
    if (writes.length === 0) {
      throw new RangeError(`Workload ${workload} measured no writes`);
    }
    const sums = new Map<string, number>();
    const totals: number[] = [];
    const byOperation = new Map<string, { writes: number; bytes: number }>();
    for (const write of writes) {
      let total = 0;
      for (const [category, bytes] of write.bytes) {
        sums.set(category, (sums.get(category) ?? 0) + bytes);
        total += bytes;
      }
      totals.push(total);
      if (write.operation !== null) {
        const group = byOperation.get(write.operation) ?? { writes: 0, bytes: 0 };
        byOperation.set(write.operation, { writes: group.writes + 1, bytes: group.bytes + total });
      }
    }
    const operations = Object.fromEntries([...byOperation].map(([name, group]) => [name, { writes: group.writes, mean: group.bytes / group.writes }]));
    const categories = Object.fromEntries([...sums].map(([category, bytes]) => [category, bytes / writes.length]));
    const sorted = ascending(totals);
    const latency = ascending(writes.map((write) => write.latencyMs));
    const pages = writes.map((write) => write.directoryPages);
    const plane = Object.entries(categories).filter(([name]) => isPlane(name)).reduce((sum, [, bytes]) => sum + bytes, 0);
    const total = Object.values(categories).reduce((sum, bytes) => sum + bytes, 0);
    return new WorkloadCost({
      workload, role, writes: writes.length, total, plane, nonPlane: total - plane,
      p95: nearestRank(sorted, 0.95), p99: nearestRank(sorted, 0.99), max: nearestRank(sorted, 1), categories,
      directoryPages: { mean: pages.reduce((sum, count) => sum + count, 0) / writes.length, max: Math.max(...pages) },
      latencyMs: { mean: latency.reduce((sum, value) => sum + value, 0) / writes.length, p99: nearestRank(latency, 0.99), max: nearestRank(latency, 1) },
      operations, roots: RootCost.mean(writes.map((write) => write.roots)).toJSON(),
    });
  }

  /** Mean bytes per write of selection directory records, roots included: the directory-reorganization overhead. */
  get directoryBytes(): number {
    return [...this.categories].filter(([name]) => DIRECTORY_MARKERS.some((marker) => name.includes(marker))).reduce((sum, [, bytes]) => sum + bytes, 0);
  }

  /** Mean bytes per write of selection directory roots (#1292), apart from leaves. */
  get rootBytes(): number {
    return [...this.categories].filter(([name]) => ROOT_MARKERS.some((marker) => name.includes(marker))).reduce((sum, [, bytes]) => sum + bytes, 0);
  }

  /** Mean bytes per write of selection index blocks: the per-index cost. */
  get blockBytes(): number {
    return this.plane - this.directoryBytes;
  }

  /** Every byte the measured writes stored, for the cumulative cost of a window. */
  get windowTotal(): number {
    return this.total * this.writes;
  }

  /** The plain fields of this cost, for a measurement run to print. */
  toJSON(): WorkloadCostFields {
    return {
      workload: this.workload, role: this.role, writes: this.writes, total: this.total, plane: this.plane,
      nonPlane: this.nonPlane, p95: this.p95, p99: this.p99, max: this.max, categories: Object.fromEntries(this.categories),
      directoryPages: { ...this.directoryPages }, latencyMs: { ...this.latencyMs },
      operations: Object.fromEntries([...this.operations].map(([name, operation]) => [name, { ...operation }])),
      roots: this.roots.toJSON(),
    };
  }
}
