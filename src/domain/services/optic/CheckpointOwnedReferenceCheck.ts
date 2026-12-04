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
 * Refuses the checkpoint basis of a legacy checkpoint-tail read when the
 * checkpoint state holds an owned graph reference fact while owned admission
 * is closed (#1310, F-28 of PR #1272).
 *
 * WHOLE-STATE, LEGACY-ONLY CHECK. The checkpoint basis has no owned-fact
 * mark, so this check loads the whole checkpoint state into memory (ruling on
 * #1310, issuecomment-7414903894). It is not bounded: its memory and work
 * grow with the checkpoint state, and the per-SHA verdict cache only avoids
 * repeating that load; a cache does not turn an unbounded computation into a
 * bounded one. Until git-stunts/git-warp#814 removes this path, checkpoint
 * bases do not meet the bounded-memory contract.
 *
 * Only `CheckpointTailBasisLoader`, the legacy checkpoint-tail path, calls
 * it. No cone read and no cone-backed Optic read reaches it; the
 * reachability test `CheckpointOwnedReferenceCheck.reachability.test.ts`
 * holds that. Cone bases carry an owned-reference mark instead.
 *
 * The check loads the state once for each checkpoint SHA of a source and
 * keeps the verdict; each source keeps only the verdict of its latest
 * checkpoint. An open gate admits every fact, so it loads nothing. A failed
 * load keeps no verdict, and the next read loads again.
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
