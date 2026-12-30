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
};

/** A path with its weight. */
type WeightedPath = { readonly path: string; readonly weight: number };

/** The modeled load of one shard while the plan is made. */
class ShardLoad {
  readonly paths: string[] = [];
  readonly #workers: number[];
  #total = 0;

  constructor(workers: number) {
    this.#workers = Array.from({ length: workers }, () => 0);
  }

  /** Whether the next file starts earlier here than in `other`, or at the same time in the less loaded shard. */
  startsBefore(other: ShardLoad): boolean {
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
 * worker, so each shard gets a file before a shard gets its second one. Within a shard, files
 * are ordered heaviest first, which is the order the runner hands them to Vitest. With equal
 * weights and one worker per shard, the plan deals the files out in path order.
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
    const { paths, count, workersPerShard, weights, defaultWeight } = options;
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(workersPerShard) || workersPerShard < 1) {
      throw new Error('test-shard-plan: the shard and worker counts must be positive integers');
    }
    const weighted = TestShardPlan.weighted(paths, weights, defaultWeight);
    if (weighted.length < count) {
      throw new Error(`test-shard-plan: ${String(weighted.length)} files cannot fill ${String(count)} shards`);
    }
    const shards = Array.from({ length: count }, () => new ShardLoad(workersPerShard));
    for (const entry of weighted) {
      shards.reduce((best, shard) => (shard.startsBefore(best) ? shard : best)).add(entry);
    }
    const plan = new TestShardPlan(shards.map((shard) => shard.paths));
    plan.verifyCovers(paths);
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
