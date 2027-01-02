// SPDX-License-Identifier: Apache-2.0

import type ShardSelection from './ShardSelection.ts';

/** The inputs of a shard plan. */
export type TestShardPlanOptions = {
  /** Every test file of the lane, by repository-relative path. */
  readonly paths: readonly string[];
  /** The number of shards. */
  readonly count: number;
  /** The number of Vitest workers that each shard runs. */
  readonly workersPerShard: number;
  /** Measured weights (for example seconds) by path; a key that is not in `paths` does not count. */
  readonly weights: ReadonlyMap<string, number>;
  /** The weight of a path that `weights` does not name. */
  readonly defaultWeight: number;
  /** The files that only the first shard can run, if any. */
  readonly firstShard?: FirstShardFiles;
};

/** Files that need a preparation that only the first shard does. */
export type FirstShardFiles = {
  readonly paths: ReadonlySet<string>;
  /** How much later the first shard starts when it has one of `paths`, in the unit of the weights. */
  readonly preparation: number;
};

/** A path with its weight. */
type WeightedPath = { readonly path: string; readonly weight: number };

/** The modeled load of one shard while the plan is made. */
class ShardLoad {
  readonly paths: string[] = [];
  readonly #workers: number[];
  #total = 0;

  constructor(workers: number, start: number) {
    this.#workers = Array.from({ length: workers }, () => start);
  }

  /** Whether the next file goes here and not to `other`: to an empty shard, then to the earlier start, then to the lower load. */
  startsBefore(other: ShardLoad): boolean {
    if ((this.paths.length === 0) !== (other.paths.length === 0)) return this.paths.length === 0;
    const difference = Math.min(...this.#workers) - Math.min(...other.#workers);
    return difference < 0 || (difference === 0 && this.#total < other.#total);
  }

  add({ path, weight }: WeightedPath): void {
    const worker = this.#workers.indexOf(Math.min(...this.#workers));
    this.#workers[worker] = (this.#workers[worker] ?? 0) + weight;
    this.#total += weight;
    this.paths.push(path);
  }
}

/**
 * A partition of the test files of one CI lane into shards, each file in exactly one shard.
 *
 * The plan is a deterministic longest-processing-time schedule. It models each shard as
 * `workersPerShard` workers and gives each file, heaviest first, to the worker with the
 * least load. A tie goes to the shard with the least total load, then to the lowest shard and
 * worker, so each shard gets a file before a shard gets its second one. Within a shard, the
 * files without a measured weight come first and then the others, heaviest first. Vitest gets them in
 * this order. A new file can be slow: at the end it would run beside idle workers. With equal
 * weights and one worker per shard, the plan deals the files out in path order. Shard 1 gets each
 * file of `firstShard`, and fewer other files, because its workers start after the preparation.
 *
 * The plan refuses a duplicate path, a non-positive weight, and fewer files than shards. A weight
 * for a path that `paths` does not hold does not count: a filtered run plans only the files
 * it selected. The unit tests of each weight table check that its keys name current files.
 */
export default class TestShardPlan {
  readonly shards: readonly (readonly string[])[];

  private constructor(shards: readonly (readonly string[])[]) {
    this.shards = Object.freeze(shards.map((shard) => Object.freeze([...shard])));
    Object.freeze(this);
  }

  static partition(options: TestShardPlanOptions): TestShardPlan {
    const { paths, count, workersPerShard, weights, defaultWeight, firstShard } = options;
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(workersPerShard) || workersPerShard < 1) {
      throw new Error('test-shard-plan: the shard and worker counts must be positive integers');
    }
    const weighted = TestShardPlan.weighted(paths, weights, defaultWeight);
    if (weighted.length < count) {
      throw new Error(`test-shard-plan: ${String(weighted.length)} files cannot fill ${String(count)} shards`);
    }
    const prepared = firstShard !== undefined && paths.some((path) => firstShard.paths.has(path));
    const first = new ShardLoad(workersPerShard, prepared ? firstShard.preparation : 0);
    const shards = [first, ...Array.from({ length: count - 1 }, () => new ShardLoad(workersPerShard, 0))];
    for (const entry of weighted) {
      const free = shards.reduce((best, shard) => (shard.startsBefore(best) ? shard : best));
      (firstShard?.paths.has(entry.path) === true ? first : free).add(entry);
    }
    const plan = new TestShardPlan(shards.map(({ paths: files }) => [
      ...files.filter((path) => !weights.has(path)),
      ...files.filter((path) => weights.has(path)),
    ]));
    plan.verifyCovers(paths);
    plan.verifyFilled();
    return plan;
  }

  /** The files of `selection`, in run order. */
  filesOf(selection: ShardSelection): readonly string[] {
    const files = this.shards[selection.index - 1];
    if (selection.count !== this.shards.length || files === undefined) {
      throw new Error(`test-shard-plan: shard ${selection.toString()} does not match a plan of ${String(this.shards.length)} shards`);
    }
    return files;
  }

  /** Every path of the lane is in exactly one shard. */
  private verifyCovers(paths: readonly string[]): void {
    const planned = this.shards.flat();
    const expected = new Set(paths);
    if (planned.length !== expected.size || !planned.every((path) => expected.delete(path)) || expected.size > 0) {
      throw new Error('test-shard-plan: the shards do not hold every file exactly once');
    }
  }

  /** A runner without a filter runs the whole suite, so a shard must not be empty. */
  private verifyFilled(): void {
    const empty = this.shards.findIndex((shard) => shard.length === 0);
    if (empty >= 0) throw new Error(`test-shard-plan: shard ${String(empty + 1)} has no file; plan fewer shards`);
  }

  /** The paths with their weights, heaviest first, then in path order. */
  private static weighted(paths: readonly string[], weights: ReadonlyMap<string, number>, defaultWeight: number): readonly WeightedPath[] {
    const unique = new Set(paths);
    if (unique.size !== paths.length) throw new Error('test-shard-plan: a path occurs more than once');
    const entries = paths.map((path) => ({ path, weight: weights.get(path) ?? defaultWeight }));
    if (!entries.every((entry) => Number.isFinite(entry.weight) && entry.weight > 0)) {
      throw new Error('test-shard-plan: every weight must be a positive number');
    }
    return entries.sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
}
