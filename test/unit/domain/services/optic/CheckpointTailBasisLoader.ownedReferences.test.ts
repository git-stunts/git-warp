/**
 * #1310 (ruling issuecomment-7420032234): the legacy checkpoint-tail basis
 * loader refuses a checkpoint whose basis carries the owned-references mark
 * while owned admission is closed, with `E_GRAPH_REFERENCE_ADMISSION_CLOSED`.
 * It reads only the mark on the bounded basis: it never loads the
 * checkpoint state. An open gate admits the marked basis.
 */

import { describe, expect, it } from 'vitest';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailBasisLoader from '../../../../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../../../src/domain/services/state/checkpointHelpers.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import type { CheckpointBasis, CheckpointData, CheckpointOwnedReferences } from '../../../../../src/ports/CheckpointStorePort.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { OPEN_ADMISSION } from '../../graph/reference/referenceAttachHarness.ts';

const CHECKPOINT_SHA = 'c'.repeat(40);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' };

/** A store whose only checkpoint has a bounded basis; a full-state load fails the test. */
class BasisOnlyCheckpointStore extends InMemoryCheckpointStore {
  readonly #ownedReferences: CheckpointOwnedReferences;
  fullLoads = 0;

  constructor(ownedReferences: CheckpointOwnedReferences) {
    super();
    this.#ownedReferences = ownedReferences;
  }

  override async loadBasis(): Promise<CheckpointBasis> {
    return {
      checkpointSha: CHECKPOINT_SHA, stateHash: 'state', schema: CURRENT_CHECKPOINT_SCHEMA,
      frontier: new Map([['writer', 'b'.repeat(40)]]), indexShardHandles: { 'meta_00.cbor': new AssetHandle('asset:meta') },
      indexRoot: null, propertyRoot: null, ownedReferences: this.#ownedReferences,
    };
  }

  override async loadCheckpoint(): Promise<CheckpointData> {
    this.fullLoads += 1;
    throw new Error('the bounded basis loader must not load checkpoint state');
  }
}

class Source extends CheckpointTailOpticSource {
  readonly graphName = 'owned-basis';
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore: BasisOnlyCheckpointStore;
  readonly _indexStore = new MockIndexStorage();

  constructor(ownedReferences: CheckpointOwnedReferences) {
    super();
    this._checkpointStore = new BasisOnlyCheckpointStore(ownedReferences);
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve([]);
  }

  _readCheckpointSha(): Promise<string | null> {
    return Promise.resolve(CHECKPOINT_SHA);
  }

  _loadPatchChainFromSha(): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve([]);
  }

  _loadWriterPatches(): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve([]);
  }

  _validatePatchAgainstCheckpoint(
    _writerId: string,
    _incomingSha: string,
    _checkpoint: CheckpointTailCheckpointFrontier | null | undefined,
  ): Promise<void> {
    return Promise.resolve();
  }
}

describe('CheckpointTailBasisLoader owned-references mark (#1310)', () => {
  it('refuses a marked checkpoint while admission is closed, without loading its state', async () => {
    const source = new Source('held');
    await expect(new CheckpointTailBasisLoader({ source }).load()).rejects.toMatchObject(ADMISSION_CLOSED);
    expect(source._checkpointStore.fullLoads).toBe(0);
  });

  it('names the refused checkpoint', async () => {
    await expect(new CheckpointTailBasisLoader({ source: new Source('held') }).load())
      .rejects.toThrow(`Saved checkpoint ${CHECKPOINT_SHA} holds owned graph reference facts`);
  });

  it('admits a marked checkpoint when the source is bound to an open gate', async () => {
    const source = new Source('held');
    CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION);
    expect((await new CheckpointTailBasisLoader({ source }).load()).checkpointSha).toBe(CHECKPOINT_SHA);
  });

  it('admits an unmarked checkpoint while admission is closed, without loading its state', async () => {
    const source = new Source('none');
    expect((await new CheckpointTailBasisLoader({ source }).load()).checkpointSha).toBe(CHECKPOINT_SHA);
    expect(source._checkpointStore.fullLoads).toBe(0);
  });
});
