import PatchError from '../errors/PatchError.ts';
import type Patch from '../types/Patch.ts';
import EdgeAdd from '../types/ops/EdgeAdd.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';

/** Checks writer ownership after a history boundary hydrates the operations. */
export default function requireAddDotOwnership(patch: Patch): void {
  for (const [operationIndex, operation] of patch.ops.entries()) {
    if (!(operation instanceof NodeAdd || operation instanceof EdgeAdd)) {
      continue;
    }
    if (operation.dot.writerId !== patch.writer) {
      throw new PatchError('An add dot must belong to the writer of its patch', {
        code: 'E_PATCH_FOREIGN_ADD_DOT',
        context: {
          writerId: patch.writer,
          dotWriterId: operation.dot.writerId,
          operationIndex,
          operationType: operation.type,
        },
      });
    }
  }
}
