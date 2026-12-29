/**
 * #1310 (ruling issuecomment-7420032234): the legacy checkpoint-tail basis
 * readers refuse a checkpoint whose basis carries the owned-references mark
 * while owned admission is closed, with `E_GRAPH_REFERENCE_ADMISSION_CLOSED`.
 * Both readers check the mark before they admit the basis: the loader, and the
 * verifier that prepares an optic basis (Baker Street F-3 on PR #1340). The
 * verifier passes the refusal through unchanged, so it never becomes
 * `E_OPTIC_NO_BOUNDED_BASIS`. They read only the mark on the bounded basis:
 * they never load the checkpoint state. An open gate admits the marked basis.
 */

import { describe, expect, it } from 'vitest';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import SavedOwnedReferenceMark from '../../../../../src/domain/services/SavedOwnedReferenceMark.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailBasisLoader from '../../../../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import CheckpointTailBasisVerifier from '../../../../../src/domain/services/optic/CheckpointTailBasisVerifier.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../../../src/domain/services/state/checkpointHelpers.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import type { CheckpointBasis, CheckpointData } from '../../../../../src/ports/CheckpointStorePort.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { OPEN_ADMISSION } from '../../graph/reference/referenceAttachHarness.ts';

const CHECKPOINT_SHA = 'c'.repeat(40);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' };

/** A store whose only checkpoint has a bounded basis; a full-state load fails the test. */
class BasisOnlyCheckpointStore extends InMemoryCheckpointStore {
  readonly #ownedReferences: SavedOwnedReferenceMark;
  fullLoads = 0;

  constructor(ownedReferences: SavedOwnedReferenceMark) {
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
    throw new Error('the bounded basis readers must not load checkpoint state');
  }
}

/** A source bound to `admission` when it is built, as a production source is; the closed production policy by default (#1324). */
class Source extends CheckpointTailOpticSource {
  readonly graphName = 'owned-basis';
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore: BasisOnlyCheckpointStore;
  readonly _indexStore = new MockIndexStorage();

  constructor(ownedReferences: SavedOwnedReferenceMark, admission: ReferenceAdmissionPolicy = ReferenceAdmissionPolicy.CURRENT) {
    super();
    this._checkpointStore = new BasisOnlyCheckpointStore(ownedReferences);
    CheckpointTailAdmissionBinding.bind(this, admission);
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

/** The two legacy checkpoint-tail basis readers, each as one call that admits the basis. */
const READERS: ReadonlyArray<readonly [string, (source: Source) => Promise<{ readonly checkpointSha: string }>]> = Object.freeze([
  ['loader', async (source: Source) => await new CheckpointTailBasisLoader({ source }).load()],
  ['verifier', async (source: Source) => await new CheckpointTailBasisVerifier({ source }).verify()],
]);

describe.each(READERS)('checkpoint-tail basis %s owned-references mark (#1310)', (_name, read) => {
  it('refuses a marked checkpoint while admission is closed, without loading its state', async () => {
    const source = new Source(SavedOwnedReferenceMark.HELD);
    await expect(read(source)).rejects.toMatchObject(ADMISSION_CLOSED);
    expect(source._checkpointStore.fullLoads).toBe(0);
  });

  it('names the refused checkpoint', async () => {
    await expect(read(new Source(SavedOwnedReferenceMark.HELD)))
      .rejects.toThrow(`Saved checkpoint ${CHECKPOINT_SHA} holds owned graph reference facts`);
  });

  it('admits a marked checkpoint when the source is bound to an open gate', async () => {
    const source = new Source(SavedOwnedReferenceMark.HELD, OPEN_ADMISSION);
    expect((await read(source)).checkpointSha).toBe(CHECKPOINT_SHA);
  });

  it('admits an unmarked checkpoint while admission is closed, without loading its state', async () => {
    const source = new Source(SavedOwnedReferenceMark.NONE);
    expect((await read(source)).checkpointSha).toBe(CHECKPOINT_SHA);
    expect(source._checkpointStore.fullLoads).toBe(0);
  });
});

describe('checkpoint owned-references mark check', () => {
  it('refuses a look-alike mark, so a basis cannot skip the check', () => {
    const lookAlike = Object.freeze({ holdsOwnedFacts: false });
    const source = new Source(SavedOwnedReferenceMark.NONE);

    expect(() => CheckpointTailAdmissionBinding.requireAdmittedMark(source, CHECKPOINT_SHA, lookAlike))
      .toThrow(expect.objectContaining({ code: 'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE' }));
  });
});
