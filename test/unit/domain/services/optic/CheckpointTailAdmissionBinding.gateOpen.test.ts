/**
 * #1324, F-34: what a checkpoint-tail source reads after #821 opens the
 * production gate. This file opens the gate for its own module graph only
 * (a `vi.mock` holds for one test file), so `ReferenceAdmissionPolicy.CURRENT`
 * is the open policy here, as it will be after #821.
 *
 * An unbound source is refused. Before #1324 it read under the production
 * policy, so with the gate open it admitted an owned attach with no error,
 * and no stricter policy could stop it. A source that is bound to a closed
 * policy keeps that policy while the production gate is open.
 */

import { describe, expect, it, vi } from 'vitest';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import CheckpointTailWitnessScan from '../../../../../src/domain/services/optic/CheckpointTailWitnessScan.ts';
import CoordinateCheckpointTailOpticSource from '../../../../../src/domain/services/optic/CoordinateCheckpointTailOpticSource.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../../../src/domain/services/state/checkpointHelpers.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { node, seeded, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

vi.mock('../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts')>();
  // #821 sets the constant; the production gate is built from it when the module loads.
  Object.defineProperty(actual.default, 'CURRENT', { value: actual.default.forState({ open: true }) });
  return { ...actual, OWNED_REFERENCE_ADMISSION_OPEN: true };
});

const HUB = 'node:hub';
const SOURCE_ERROR = 'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE';
const UNBOUND = { code: SOURCE_ERROR, context: { field: 'admission', reason: 'unbound' } };
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const BASIS = { schema: CURRENT_CHECKPOINT_SCHEMA, frontier: new Map<string, string>() };
const CLOSED_ADMISSION = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: false }));

/** A source with one writer, `mallory`, whose tail is `tail`. It binds no admission. */
class TailSource extends CheckpointTailOpticSource {
  readonly graphName = 'checkpoint-tail-gate-open';
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore = new InMemoryCheckpointStore();
  readonly _indexStore = new MockIndexStorage();
  /** The tail scan does not read the checkpoint. */
  readonly _readCheckpointSha = vi.fn<() => Promise<string | null>>().mockResolvedValue(null);
  readonly #tail: readonly CheckpointTailPatchEntry[];

  constructor(tail: readonly CheckpointTailPatchEntry[]) {
    super();
    this.#tail = tail;
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve(['mallory']);
  }

  _loadPatchChainFromSha(): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve([...this.#tail]);
  }

  _loadWriterPatches(): Promise<CheckpointTailPatchEntry[]> {
    return Promise.resolve([...this.#tail]);
  }

  _validatePatchAgainstCheckpoint(
    _writerId: string,
    _incomingSha: string,
    _checkpoint: CheckpointTailCheckpointFrontier | null | undefined,
  ): Promise<void> {
    return Promise.resolve();
  }
}

/** One tail patch of `mallory` that attaches an owned reference on HUB. */
function ownedTail(): CheckpointTailPatchEntry[] {
  return [written(writer('mallory', seeded([HUB])).attachReference(node(HUB), SLOT_NAME, owned('team/child')))];
}

function bound(tail: readonly CheckpointTailPatchEntry[], admission: ReferenceAdmissionPolicy): TailSource {
  const source = new TailSource(tail);
  CheckpointTailAdmissionBinding.bind(source, admission);
  return source;
}

function collect(source: CheckpointTailOpticSource): Promise<{ readonly entries: readonly CheckpointTailPatchEntry[] }> {
  return new CheckpointTailWitnessScan({ source, maxTailPatches: 10 }).collect({ basis: BASIS, includeEntry: () => true });
}

describe('checkpoint-tail admission with the production gate open (#1324, F-34)', () => {
  it('runs with the production policy open, as after #821', () => {
    expect(OwnedReferenceActivation.CURRENT.isOpen).toBe(true);
    expect(ReferenceAdmissionPolicy.CURRENT.isOpen).toBe(true);
  });

  it('refuses a tail read through an unbound source instead of reading under the open production policy', async () => {
    await expect(collect(new TailSource(ownedTail()))).rejects.toMatchObject(UNBOUND);
  });

  it('refuses a coordinate source over an unbound source', () => {
    const build = (): CoordinateCheckpointTailOpticSource =>
      new CoordinateCheckpointTailOpticSource({ source: new TailSource(ownedTail()), checkpointSha: 'checkpoint-sha', frontier: new Map() });

    expect(build).toThrow(expect.objectContaining(UNBOUND));
  });

  it('keeps the closed policy of a bound source, also through a coordinate source over it', async () => {
    const tail = ownedTail();
    const source = bound(tail, CLOSED_ADMISSION);
    const coordinate = new CoordinateCheckpointTailOpticSource({ source, checkpointSha: 'checkpoint-sha', frontier: new Map([['mallory', 'tip-sha']]) });

    await expect(collect(source)).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(collect(coordinate)).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('reads a source that is bound to the production policy as that open policy does', async () => {
    const tail = ownedTail();

    expect((await collect(bound(tail, ReferenceAdmissionPolicy.CURRENT))).entries).toEqual(tail);
  });
});
