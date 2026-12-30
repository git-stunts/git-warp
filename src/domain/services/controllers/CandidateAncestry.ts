import ShallowHistoryError from '../../errors/ShallowHistoryError.ts';
import type PatchCollector from '../../capabilities/PatchCollector.ts';

/**
 * Whether a saved basis can serve a target: the tip it was made at is proven to be an ancestor
 * of the target tip. In a shallow clone the cut can hide the answer (#1677). That is no proof,
 * so the basis is passed over and the next one, or the patches themselves, must serve. Any
 * other failure rejects.
 */
export default async function isProvenPredecessor(
  patches: Pick<PatchCollector, 'isAncestor'>,
  candidateTip: string,
  targetTip: string,
): Promise<boolean> {
  if (typeof patches.isAncestor !== 'function') {
    return false;
  }
  try {
    return await patches.isAncestor(candidateTip, targetTip);
  } catch (error) {
    if (error instanceof ShallowHistoryError) {
      return false;
    }
    throw error;
  }
}
