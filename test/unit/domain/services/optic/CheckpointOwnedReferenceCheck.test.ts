/**
 * #1310 (F-28 of PR #1272, ruling issuecomment-7414903894): the checkpoint
 * basis of a legacy checkpoint-tail read is refused when the checkpoint
 * state holds an owned graph reference fact while admission is closed. The
 * whole-state check loads the checkpoint state once per checkpoint SHA of a
 * source; an open gate loads nothing, and a failed load keeps no verdict.
 * #814 removes it with the legacy checkpoint path.
 */

import { describe, expect, it } from 'vitest';
import CheckpointOwnedReferenceCheck from '../../../../../src/domain/services/optic/CheckpointOwnedReferenceCheck.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import type { CheckpointData } from '../../../../../src/ports/CheckpointStorePort.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const GRAPH = 'owned-check';
const INTACT = 'a'.repeat(40);
const OWNED = 'b'.repeat(40);
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' };

/** A failure the store reports for one load. */
class LoadFailure extends Error {}

/** Full checkpoint states by SHA; it counts each full load and can fail or hold the next one. */
class CountingCheckpointStore extends InMemoryCheckpointStore {
  readonly loads: string[] = [];
  readonly #states: ReadonlyMap<string, WarpState>;
  failNext: LoadFailure | null = null;
  holdNext: Promise<void> | null = null;

  constructor(states: ReadonlyMap<string, WarpState>) {
    super();
    this.#states = states;
  }

  override async loadCheckpoint(checkpointSha: string): Promise<CheckpointData> {
    this.loads.push(checkpointSha);
    const failure = this.failNext;
    const hold = this.holdNext;
    this.failNext = null;
    this.holdNext = null;
    if (hold !== null) {
      await hold;
    }
    if (failure !== null) {
      throw failure;
    }
    const state = this.#states.get(checkpointSha) ?? WarpState.empty();
    return { state, frontier: new Map(), stateHash: 'state', schema: 5, appliedVV: null, indexShardHandles: null, indexRoot: null, propertyRoot: null };
  }
}

class Source extends CheckpointTailOpticSource {
  readonly graphName = GRAPH;
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore: CountingCheckpointStore;
  readonly _indexStore = new MockIndexStorage();

  constructor() {
    super();
    this._checkpointStore = new CountingCheckpointStore(new Map([[OWNED, ownedState()]]));
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve([]);
  }

  _readCheckpointSha(): Promise<string | null> {
    return Promise.resolve(null);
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

/** A state with node `item` and an owned attach on it, reduced with admission open. */
function ownedState(): WarpState {
  const seed = written(writer('seed', WarpState.empty()).addNode('item'));
  const base = apply(WarpState.empty(), seed);
  return apply(base, written(writer('mallory', base).attachReference(node('item'), SLOT_NAME, owned('team/child'))));
}

describe('CheckpointOwnedReferenceCheck (#1310)', () => {
  it('admits an intact checkpoint and loads its full state once for repeated reads', async () => {
    const source = new Source();
    await CheckpointOwnedReferenceCheck.require(source, INTACT);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);

    expect(source._checkpointStore.loads).toEqual([INTACT]);
  });

  it('refuses a checkpoint whose state holds an owned fact on every read, from one full load', async () => {
    const source = new Source();
    await expect(CheckpointOwnedReferenceCheck.require(source, OWNED)).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(CheckpointOwnedReferenceCheck.require(source, OWNED)).rejects.toMatchObject(ADMISSION_CLOSED);

    expect(source._checkpointStore.loads).toEqual([OWNED]);
  });

  it('loads again when the checkpoint SHA of the source changes, and keeps only the latest verdict', async () => {
    const source = new Source();
    await CheckpointOwnedReferenceCheck.require(source, INTACT);
    await expect(CheckpointOwnedReferenceCheck.require(source, OWNED)).rejects.toMatchObject(ADMISSION_CLOSED);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);

    expect(source._checkpointStore.loads).toEqual([INTACT, OWNED, INTACT]);
  });

  it('loads nothing when the source is bound to an open gate', async () => {
    const source = new Source();
    CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION);
    await CheckpointOwnedReferenceCheck.require(source, OWNED);

    expect(source._checkpointStore.loads).toEqual([]);
  });

  it('keeps no verdict after a failed load, so the next read loads again', async () => {
    const source = new Source();
    const failure = new LoadFailure('store unavailable');
    source._checkpointStore.failNext = failure;
    await expect(CheckpointOwnedReferenceCheck.require(source, INTACT)).rejects.toBe(failure);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);

    expect(source._checkpointStore.loads).toEqual([INTACT, INTACT]);
  });

  it('keeps the verdict of a newer checkpoint when an older load fails after it', async () => {
    const source = new Source();
    let release = (): void => undefined;
    source._checkpointStore.holdNext = new Promise<void>((resolve) => {
      release = resolve;
    });
    const failure = new LoadFailure('older load failed');
    source._checkpointStore.failNext = failure;
    const older = CheckpointOwnedReferenceCheck.require(source, OWNED);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);
    release();

    await expect(older).rejects.toBe(failure);
    await CheckpointOwnedReferenceCheck.require(source, INTACT);
    expect(source._checkpointStore.loads).toEqual([OWNED, INTACT]);
  });
});
