import LocalWarpAccessAdapter from '../infrastructure/adapters/LocalWarpAccessAdapter.ts';
import { parseWarpLocalOptions, type WarpLocalOptions } from './WarpLocalOptions.ts';
import { composeWarpWrites, type WarpWrites } from './WarpWriteComposition.ts';

/** Opens a local graph with explicit local OS-process authority (#1454). */
export async function openLocalWarp(
  graph: string,
  options: WarpLocalOptions = {},
): Promise<WarpWrites> {
  const parsed = parseWarpLocalOptions(graph, options);
  const access = new LocalWarpAccessAdapter({
    readBudget: parsed.readBudget,
    writeBudget: parsed.writeBudget,
  });
  return await composeWarpWrites({
    address: parsed.address,
    access,
    logger: parsed.logger,
    replicaIsolation: true,
    ...(parsed.retention === undefined ? {} : { retention: parsed.retention }),
  });
}
