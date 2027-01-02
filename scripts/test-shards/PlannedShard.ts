// SPDX-License-Identifier: Apache-2.0

import { relative } from 'node:path';
import type { TestSpecification } from 'vitest/node';
import type ShardSelection from './ShardSelection.ts';
import TestShardPlan, { type FirstShardFiles } from './TestShardPlan.ts';

/** How to partition the specifications of a lane. */
export type PlannedShardOptions = {
  /** The Vitest root; plan paths and weight keys are relative to it. */
  readonly root: string;
  readonly selection: ShardSelection;
  readonly workersPerShard: number;
  readonly weights: ReadonlyMap<string, number>;
  readonly defaultWeight: number;
  readonly firstShard?: FirstShardFiles;
};

/** The test specifications of one shard of a lane, in run order, from a `TestShardPlan` of the whole lane. */
export default class PlannedShard {
  readonly selection: ShardSelection;
  /** Every specification of the lane. */
  readonly laneSize: number;
  readonly specifications: readonly TestSpecification[];

  private constructor(selection: ShardSelection, laneSize: number, specifications: readonly TestSpecification[]) {
    this.selection = selection;
    this.laneSize = laneSize;
    this.specifications = Object.freeze([...specifications]);
    Object.freeze(this);
  }

  static select(lane: readonly TestSpecification[], options: PlannedShardOptions): PlannedShard {
    const byPath = new Map(lane.map((specification) => [relative(options.root, specification.moduleId), specification]));
    if (byPath.size !== lane.length) throw new Error('planned-shard: the lane holds a test file more than once');
    const plan = TestShardPlan.partition({
      paths: [...byPath.keys()],
      count: options.selection.count,
      workersPerShard: options.workersPerShard,
      weights: options.weights,
      defaultWeight: options.defaultWeight,
      ...(options.firstShard === undefined ? {} : { firstShard: options.firstShard }),
    });
    const specifications: TestSpecification[] = [];
    for (const path of plan.filesOf(options.selection)) {
      const specification = byPath.get(path);
      if (specification !== undefined) specifications.push(specification);
    }
    return new PlannedShard(options.selection, lane.length, specifications);
  }

  /** The absolute module IDs of the shard, which `Vitest.start` takes as filters. */
  get moduleIds(): readonly string[] {
    return this.specifications.map((specification) => specification.moduleId);
  }
}
