import type PatchEntry from '../domain/artifacts/PatchEntry.ts';
import type AssetHandle from '../domain/storage/AssetHandle.ts';
import type BundleHandle from '../domain/storage/BundleHandle.ts';
import type StorageRetentionWitness from '../domain/storage/StorageRetentionWitness.ts';
import type WarpStream from '../domain/stream/WarpStream.ts';
import type Patch from '../domain/types/Patch.ts';
import type { PatchCommitMessage } from './CommitMessageCodecPort.ts';
import type { StagedAsset } from './AssetStoragePort.ts';

export type AppendPatchRequest = Readonly<{
  patch: Patch;
  graph: string;
  writer: string;
  targetRef: string;
  expectedHead: string | null;
  parent: string | null;
  attachments: readonly AssetHandle[];
  /** The custody attempt publishing this patch, recorded on its commit (#1051). */
  publicationAttempt?: string;
}>;

export type PublishedPatch = Readonly<{
  sha: string;
  bundleHandle: BundleHandle;
  stagedPatch: StagedAsset;
  retention: StorageRetentionWitness;
}>;

/**
 * Semantic persistence boundary for causal patch history.
 *
 * Every read refuses a patch whose commit names the retired schema with
 * `SchemaUnsupportedError`, before it reads the payload (#1433).
 */
export default abstract class PatchJournalPort {
  /** Stages, bundles, and causally publishes one patch plus its attachments. */
  abstract appendPatch(_request: AppendPatchRequest): Promise<PublishedPatch>;

  /** Reads a patch through its decoded current git-cas locator. */
  abstract readPatch(_message: PatchCommitMessage): Promise<Patch>;

  /** Streams a writer's chronological patch range. */
  abstract scanPatchRange(
    _writerId: string,
    _fromSha: string | null,
    _toSha: string,
  ): WarpStream<PatchEntry>;

  /** Streams one writer history newest-first with bounded working memory. */
  abstract scanPatchHistory(
    _writerId: string,
    _fromSha: string,
  ): WarpStream<PatchEntry>;
}
