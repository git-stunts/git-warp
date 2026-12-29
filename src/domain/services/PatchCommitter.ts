/**
 * PatchCommitter — persistence pipeline for committing a built patch.
 *
 * Extracted from PatchBuilder to keep file sizes under 500 LOC.
 * Handles: CAS race detection, lamport resolution, blob persistence,
 * tree construction, commit creation, ref update, and success callback.
 *
 * @module domain/services/PatchCommitter
 */

import VersionVector from '../crdt/VersionVector.ts';
import Patch from '../types/Patch.ts';
import type { PatchCommitResult } from '../types/PatchCommitResult.ts';
import { lowerCanonicalOp } from './OpNormalizer.ts';
import { buildWriterRef } from '../utils/RefLayout.ts';
import WriterError from '../errors/WriterError.ts';
import PatchError from '../errors/PatchError.ts';
import PersistenceError from '../errors/PersistenceError.ts';
import PatchPublicationConflictError from '../errors/PatchPublicationConflictError.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import PropSet from '../types/ops/PropSet.ts';
import type ObservedWriteFrontier from '../types/ObservedWriteFrontier.ts';
import type WarpKernelPort from '../../ports/WarpKernelPort.ts';
import type PatchJournalPort from '../../ports/PatchJournalPort.ts';
import type { PublishedPatch } from '../../ports/PatchJournalPort.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import type CommitMessageCodecPort from '../../ports/CommitMessageCodecPort.ts';
import type AssetHandle from '../storage/AssetHandle.ts';
import type EntityAdmissionBoundary from '../types/EntityAdmissionBoundary.ts';

export type CommitState = {
  persistence: WarpKernelPort;
  graphName: string;
  writerId: string;
  lamport: number;
  vv: VersionVector;
  ops: PatchOp[];
  observedOperands: Set<string>;
  writes: Set<string>;
  entityAdmissions?: readonly EntityAdmissionBoundary[];
  observedFrontier?: ObservedWriteFrontier | undefined;
  hasEdgeProps: boolean;
  expectedParentSha: string | null;
  targetRefPath: string | null;
  contentAssets: AssetHandle[];
  patchJournal: PatchJournalPort | null;
  commitMessageCodec: CommitMessageCodecPort;
  logger: LoggerPort;
  onCommitSuccess: ((result: PatchCommitResult) => void | Promise<void>) | null;
  publicationAttempt?: string | undefined;
};

/**
 * Commits a patch built by PatchBuilder to the Git object store.
 *
 * Steps: CAS check → lamport resolution → build Patch → persist blob →
 * build tree → create commit → update ref → invoke callback.
 */
export async function commitPatch(state: CommitState): Promise<PatchCommitResult> {
  if (state.ops.length === 0) {
    throw new PatchError('Cannot commit empty patch: no operations added', { code: 'E_PATCH_EMPTY' });
  }

  // CAS: check if writer ref has advanced since builder creation
  const writerRef = (state.targetRefPath !== null && state.targetRefPath !== '')
    ? state.targetRefPath
    : buildWriterRef(state.graphName, state.writerId);
  const currentRefSha = await readWriterTip(state.persistence, writerRef);

  if (currentRefSha !== state.expectedParentSha) {
    throw buildWriterCasConflict(state.expectedParentSha, currentRefSha);
  }

  // Lamport resolution from parent chain
  let {lamport} = state;
  let parentCommit: string | null = null;

  if (currentRefSha !== null && currentRefSha !== undefined && currentRefSha !== '') {
    parentCommit = currentRefSha;
    const commitMessage = await state.persistence.showNode(currentRefSha);
    const kind = state.commitMessageCodec.detectKind(commitMessage);

    if (kind === 'patch') {
      let patchInfo;
      try {
        patchInfo = state.commitMessageCodec.decodePatch(commitMessage);
      } catch (err) {
        throw new PatchError(
          `Failed to parse lamport from writer ref ${writerRef}: ` +
          `commit ${currentRefSha} has invalid patch message format`,
          {
            code: 'E_PATCH_LAMPORT_PARSE',
            context: { writerRef, currentRefSha, cause: err instanceof Error ? err.message : String(err) },
          },
        );
      }
      lamport = Math.max(state.lamport, patchInfo.lamport + 1);
    }
  }

  // Build Patch
  const schema = state.hasEdgeProps ? 3 : 2;
  const rawOps = state.ops.map((op) => op instanceof PropSet ? op : lowerCanonicalOp(op));
  const patch = new Patch({
    schema,
    writer: state.writerId,
    lamport,
    context: VersionVector.serialize(state.vv),
    ops: rawOps,
    reads: [...state.observedOperands].sort(),
    writes: [...state.writes].sort(),
    entityAdmissions: state.entityAdmissions,
    observedFrontier: state.observedFrontier,
  });

  // Publish one storage-owned bundle rooted by the causal writer ref.
  if (state.patchJournal === null || state.patchJournal === undefined) {
    throw new PersistenceError('patchJournal is required for committing patches', 'E_MISSING_JOURNAL');
  }
  const published = await publishPatch(
    state,
    state.patchJournal,
    writerRef,
    parentCommit,
    patch,
  );
  const result: PatchCommitResult = Object.freeze({ patch, ...published });

  // Invoke success callback
  if (state.onCommitSuccess) {
    try {
      await state.onCommitSuccess(result);
    } catch (err) {
      const errValue = err instanceof Error ? err : String(err);
      state.logger.warn(`[warp] onCommitSuccess callback failed (sha=${result.sha}):`, { error: errValue });
    }
  }

  return result;
}

async function publishPatch(
  state: CommitState,
  patchJournal: PatchJournalPort,
  writerRef: string,
  parentCommit: string | null,
  patch: Patch,
): Promise<PublishedPatch> {
  try {
    return await patchJournal.appendPatch({
      patch,
      graph: state.graphName,
      writer: state.writerId,
      targetRef: writerRef,
      expectedHead: state.expectedParentSha,
      parent: parentCommit,
      attachments: state.contentAssets,
      ...(state.publicationAttempt === undefined ? {} : { publicationAttempt: state.publicationAttempt }),
    });
  } catch (error) {
    const actualSha = await readWriterTip(state.persistence, writerRef);
    if (actualSha !== state.expectedParentSha
      || error instanceof PatchPublicationConflictError) {
      throw buildWriterCasConflict(state.expectedParentSha, actualSha);
    }
    throw error;
  }
}

/** Reads the writer tip. An empty reply is a missing ref, the same as null (#1434). */
async function readWriterTip(persistence: WarpKernelPort, writerRef: string): Promise<string | null> {
  const reply = await persistence.readRef(writerRef);
  return reply === '' ? null : reply;
}

/** Builds a WriterError that preserves expected and actual writer-ref heads. */
function buildWriterCasConflict(expectedSha: string | null, actualSha: string | null): WriterError {
  const err = new WriterError(
    'Commit failed: writer ref was updated by another process. Re-materialize and retry.',
    { code: 'WRITER_CAS_CONFLICT' },
  );
  err.expectedSha = expectedSha;
  err.actualSha = actualSha;
  return err;
}
