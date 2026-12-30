import { encodeDot } from '../../crdt/Dot.ts';
import WarpError from '../../errors/WarpError.ts';
import NodeAdd from '../../types/ops/NodeAdd.ts';
import type Patch from '../../types/Patch.ts';
import type { EventId } from '../../utils/EventId.ts';
import { normalizeRawOp } from '../OpNormalizer.ts';
import CheckpointTailNodeScan from './CheckpointTailNodeScan.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';
import type { CheckpointTailPatchEntry } from './CheckpointTailOpticSource.ts';
import CheckpointTailPatchBinding, { type CheckpointTailPatchReader } from './CheckpointTailPatchBinding.ts';

type CheckpointNodeBirthDotRequest = Readonly<{
  source: CheckpointTailOpticSource;
  nodeId: string;
  /** Whether the node is live at the checkpoint. */
  baseAlive: boolean;
  /** The checkpoint's record of the latest add of the node. */
  birth: EventId | null;
  tailEntries: readonly CheckpointTailPatchEntry[];
}>;

/**
 * The dot of the latest checkpoint add of a node, or null when the read does
 * not need it or cannot get it (#1648).
 *
 * A remove deletes the dots that it lists, whichever node it names, and the
 * checkpoint index does not list the dots of a live node. It does record the
 * event of the node's latest add. That event names one patch, so one patch
 * read gives one dot of the node. When the tail did not remove that dot, the
 * node is still live, whatever other dots it has. The read is needed only
 * when the node is live at the checkpoint and the tail removes a node dot.
 *
 * A patch that this runtime cannot read, for example one that a retired
 * format wrote, gives null: the caller then refuses and does not guess.
 */
export async function readCheckpointNodeBirthDot(request: CheckpointNodeBirthDotRequest): Promise<string | null> {
  const reader = CheckpointTailPatchBinding.of(request.source);
  if (request.birth === null || reader === null || !needsBirthDot(request)) {
    return null;
  }
  const patch = await readPatchOrNull(reader, request.birth.patchSha);
  return patch === null ? null : addedDot(patch, request.birth.opIndex, request.nodeId);
}

function needsBirthDot({ baseAlive, nodeId, tailEntries }: CheckpointNodeBirthDotRequest): boolean {
  return baseAlive && CheckpointTailNodeScan.scan(tailEntries, nodeId).removesDots();
}

/** The dot that the operation adds to the node, or null when it is not an add of the node. */
function addedDot(patch: Patch, opIndex: number, nodeId: string): string | null {
  const rawOp = patch.ops[opIndex];
  const op = rawOp === undefined ? null : normalizeRawOp(rawOp);
  return op instanceof NodeAdd && op.node === nodeId ? encodeDot(op.dot) : null;
}

async function readPatchOrNull(reader: CheckpointTailPatchReader, sha: string): Promise<Patch | null> {
  try {
    return await reader(sha);
  } catch (error) {
    if (error instanceof WarpError) {
      return null;
    }
    throw error;
  }
}
