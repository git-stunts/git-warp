// SPDX-License-Identifier: Apache-2.0

import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * The Vitest sequencer class that starts the files of a shard in plan order, heaviest first.
 * With more than one worker, a slow file that starts last would run alone at the end.
 */
export function plannedOrderSequencer(moduleIds: readonly string[]): typeof BaseSequencer {
  const order = new Map(moduleIds.map((moduleId, rank) => [moduleId, rank]));
  const rankOf = (specification: TestSpecification): number => order.get(specification.moduleId) ?? order.size;
  return class PlannedOrderSequencer extends BaseSequencer {
    override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
      return await Promise.resolve([...files].sort((a, b) => rankOf(a) - rankOf(b)));
    }
  };
}
