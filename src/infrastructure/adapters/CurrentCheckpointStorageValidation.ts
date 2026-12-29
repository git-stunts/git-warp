import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../domain/services/state/DerivedBasisAdmissionEpoch.ts';
import type MaterializationRoot from '../../domain/materialization/MaterializationRoot.ts';
import MessageCodecError from '../../domain/errors/MessageCodecError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import type BundleHandle from '../../domain/storage/BundleHandle.ts';
import {
  CURRENT_CHECKPOINT_SCHEMA,
  isCurrentCheckpointSchema,
} from '../../domain/services/state/checkpointHelpers.ts';
import {
  CHECKPOINT_STORAGE_FORMAT,
  type default as CommitMessageCodecPort,
} from '../../ports/CommitMessageCodecPort.ts';

export function retainedRootHandle(
  root: MaterializationRoot,
): BundleHandle | null {
  return root.status === 'retained' ? root.handle : null;
}

/**
 * Decodes the message of a checkpoint commit. A commit that is not a checkpoint, or lacks its
 * trailers, is refused as checkpoint storage this build cannot read: a checkpoint is derived, so
 * a bare codec error would read as corrupt patch history (#1111). A defect stays a defect.
 */
export function decodedCheckpoint(
  checkpointSha: string,
  codec: Pick<CommitMessageCodecPort, 'decodeCheckpoint'>,
  message: string,
): ReturnType<CommitMessageCodecPort['decodeCheckpoint']> {
  try {
    return codec.decodeCheckpoint(message);
  } catch (error) {
    if (error instanceof MessageCodecError) {
      throw new PersistenceError(
        `Checkpoint ${checkpointSha} does not decode as a checkpoint: ${error.message}`,
        'E_CHECKPOINT_UNSUPPORTED_STORAGE',
        { cause: error, context: { checkpointSha } },
      );
    }
    throw error;
  }
}

export function requireCurrentCheckpointBundle(
  checkpointSha: string,
  metadata: ReturnType<CommitMessageCodecPort['decodeCheckpoint']>,
): BundleHandle {
  if (metadata.checkpointVersion !== CHECKPOINT_STORAGE_FORMAT) {
    throw new PersistenceError(
      `Checkpoint ${checkpointSha} uses unsupported storage: `
        + `${metadata.checkpointVersion ?? '(unspecified)'}`,
      'E_CHECKPOINT_UNSUPPORTED_STORAGE',
      {
        context: {
          checkpointSha,
          storageVersion: metadata.checkpointVersion,
        },
      },
    );
  }
  if (metadata.basisAdmissionEpoch !== DERIVED_BASIS_ADMISSION_EPOCH) {
    throw new DerivedBasisRebuildRequiredError(checkpointSha);
  }
  return metadata.bundleHandle;
}

export function requireCurrentCheckpointSchema(
  checkpointSha: string,
  schema: number,
): void {
  if (!isCurrentCheckpointSchema(schema)) {
    throw unsupportedCheckpointSchema(checkpointSha, schema);
  }
}

export function requireCheckpointGraph(
  checkpointSha: string,
  actualGraphName: string,
  expectedGraphName: string | undefined,
): void {
  if (expectedGraphName === undefined || actualGraphName === expectedGraphName) {
    return;
  }
  throw new PersistenceError(
    `Checkpoint ${checkpointSha} belongs to graph ${actualGraphName}, `
      + `expected ${expectedGraphName}`,
    'E_CHECKPOINT_GRAPH_MISMATCH',
    { context: { checkpointSha, actualGraphName, expectedGraphName } },
  );
}

function unsupportedCheckpointSchema(
  checkpointSha: string,
  schema: number,
): PersistenceError {
  return new PersistenceError(
    `Unsupported checkpoint schema ${schema} in ${checkpointSha}; `
      + `expected ${CURRENT_CHECKPOINT_SCHEMA}. `
      + 'Run the checkpoint migration tool before opening this graph.',
    'E_CHECKPOINT_UNSUPPORTED_SCHEMA',
    { context: { checkpointSha, schema } },
  );
}
