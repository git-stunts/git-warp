import type CodecPort from '../../../ports/CodecPort.ts';
import type CheckpointStorePort from '../../../ports/CheckpointStorePort.ts';
import type IndexStorePort from '../../../ports/IndexStorePort.ts';
import type Patch from '../../types/Patch.ts';

export type CheckpointTailPatchEntry = {
  readonly patch: Patch;
  readonly sha: string;
};

export type CheckpointTailCheckpointFrontier = {
  readonly schema: number;
  readonly frontier: Map<string, string>;
};

export default abstract class CheckpointTailOpticSource {
  abstract readonly graphName: string;
  abstract readonly _codec: CodecPort;
  abstract readonly _checkpointStore: CheckpointStorePort;
  abstract readonly _indexStore: IndexStorePort;
  // The owned-reference admission of the tail (#819, F-23) is bound through
  // CheckpointTailAdmissionBinding, not declared here, so it stays off the
  // public Optic and Coordinate declarations. A source binds it once, when it
  // is built. A tail read through a source that bound nothing is refused
  // (#1324).

  abstract discoverWriters(): Promise<string[]>;

  abstract _readCheckpointSha(): Promise<string | null>;

  abstract _loadPatchChainFromSha(
    _tipSha: string,
    _stopAtSha?: string | null,
  ): Promise<CheckpointTailPatchEntry[]>;

  abstract _loadWriterPatches(
    _writerId: string,
    _stopAtSha?: string | null,
  ): Promise<CheckpointTailPatchEntry[]>;

  abstract _validatePatchAgainstCheckpoint(
    _writerId: string,
    _incomingSha: string,
    _checkpoint: CheckpointTailCheckpointFrontier | null | undefined,
  ): Promise<void>;
}
