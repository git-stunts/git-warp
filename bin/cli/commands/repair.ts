import { z } from 'zod';
import DerivedBasisRebuildRequiredError from '../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';

import { parseCommandArgs } from '../infrastructure.ts';
import type { CliOptions } from '../types.ts';
import { openRequiredLane, requireLaneName, withRuntime } from '../v19/V19Runtime.ts';
import { stableStringify } from '../../presenters/json.ts';
import prepareMaterialization, { rebuildObsoleteCheckpoint, type MaterializationRepairPayload } from './MaterializationRepair.ts';

const REPAIR_OPTIONS = {
  action: { type: 'string' },
};

const REPAIR_SCHEMA = z.object({
  action: z.literal('materialization'),
});

export default async function handleRepair({
  options,
  args,
}: {
  readonly options: CliOptions;
  readonly args: string[];
}): Promise<{
  readonly payload: object;
  readonly human: string;
  readonly exitCode: number;
}> {
  parseCommandArgs(args, REPAIR_OPTIONS, REPAIR_SCHEMA);
  return await withRuntime(options, async (runtime, storage) => {
    const name = requireLaneName(options.lane);
    let payload: MaterializationRepairPayload;
    try {
      await openRequiredLane(runtime, name);
      payload = await prepareMaterialization(options, name);
    } catch (error) {
      if (!(error instanceof DerivedBasisRebuildRequiredError)) {
        throw error;
      }
      payload = await rebuildObsoleteCheckpoint(storage, name);
    }
    return {
      payload,
      human: stableStringify(payload),
      exitCode: 0,
    };
  });
}
