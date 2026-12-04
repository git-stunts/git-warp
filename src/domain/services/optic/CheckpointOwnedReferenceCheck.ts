import type OwnedReferenceStateObstruction from '../OwnedReferenceStateObstruction.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import CheckpointTailAdmissionBinding from './CheckpointTailAdmissionBinding.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';

/** The checked checkpoint of one source, and the verdict of its admission. */
type CheckedCheckpoint = {
  readonly checkpointSha: string;
  readonly admission: ReferenceAdmissionPolicy;
  readonly verdict: Promise<OwnedReferenceStateObstruction | null>;
};

/**
 * Refuses the checkpoint basis of a bounded checkpoint-tail read when the
 * checkpoint state holds an owned graph reference fact while owned admission
 * is closed (#1310, F-28 of PR #1272).
 *
 * The bounded basis has no owned-fact mark, so the check loads the full
 * checkpoint state once for each checkpoint SHA of a source and keeps the
 * verdict (ruling on #1310, issuecomment-7414903894). Later reads of the
 * same SHA load no full state. Each source keeps only the verdict of its
 * latest checkpoint, so the cache stays bounded. An open gate admits every
 * fact, so it loads nothing. A failed load keeps no verdict, and the next
 * read loads again. This path is legacy; #814 deletes it.
 */
export default class CheckpointOwnedReferenceCheck {
  static readonly #checked = new WeakMap<CheckpointTailOpticSource, CheckedCheckpoint>();

  /** Throws `E_GRAPH_REFERENCE_ADMISSION_CLOSED` when the admission of `source` refuses the state of `checkpointSha`. */
  static async require(source: CheckpointTailOpticSource, checkpointSha: string): Promise<void> {
    const admission = CheckpointTailAdmissionBinding.of(source);
    if (admission.isOpen) {
      return;
    }
    const obstruction = await CheckpointOwnedReferenceCheck.#verdict(source, checkpointSha, admission);
    if (obstruction !== null) {
      throw obstruction.toError();
    }
  }

  static async #verdict(
    source: CheckpointTailOpticSource,
    checkpointSha: string,
    admission: ReferenceAdmissionPolicy,
  ): Promise<OwnedReferenceStateObstruction | null> {
    const checked = CheckpointOwnedReferenceCheck.#checked.get(source);
    if (checked !== undefined && checked.checkpointSha === checkpointSha && checked.admission === admission) {
      return await checked.verdict;
    }
    const verdict = loadVerdict(source, checkpointSha, admission);
    CheckpointOwnedReferenceCheck.#checked.set(source, { checkpointSha, admission, verdict });
    try {
      return await verdict;
    } catch (error) {
      CheckpointOwnedReferenceCheck.#forget(source, verdict);
      throw error;
    }
  }

  /** Drops the kept verdict of `source` when it still is `verdict`; a newer checkpoint's verdict stays. */
  static #forget(source: CheckpointTailOpticSource, verdict: Promise<OwnedReferenceStateObstruction | null>): void {
    if (CheckpointOwnedReferenceCheck.#checked.get(source)?.verdict === verdict) {
      CheckpointOwnedReferenceCheck.#checked.delete(source);
    }
  }
}

/** Loads the full state of `checkpointSha` once and decides whether `admission` refuses it. */
async function loadVerdict(
  source: CheckpointTailOpticSource,
  checkpointSha: string,
  admission: ReferenceAdmissionPolicy,
): Promise<OwnedReferenceStateObstruction | null> {
  const checkpoint = await source._checkpointStore.loadCheckpoint(checkpointSha, source.graphName);
  return admission.stateObstruction(checkpoint.state.references);
}
