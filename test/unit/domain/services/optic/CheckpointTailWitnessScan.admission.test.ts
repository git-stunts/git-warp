/**
 * #819, Baker Street F-23: the checkpoint-tail scan that serves the public
 * Observer read runs owned-reference admission on every tail patch, as a
 * whole, before it selects an entry or reads an op. Canonical
 * materialization refuses the whole history when one patch carries an owned
 * attach, so the scan refuses with the same typed error, also when the read
 * would not select the refused patch. The source's open policy admits it.
 */

import { describe, expect, it } from 'vitest';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailWitnessScan from '../../../../../src/domain/services/optic/CheckpointTailWitnessScan.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../../../src/domain/services/state/checkpointHelpers.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const HUB = 'node:hub';
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const BASIS = { schema: CURRENT_CHECKPOINT_SCHEMA, frontier: new Map<string, string>() };

/** A source with one writer, `mallory`, whose tail is `tail`, read under `admission`. */
class TailSource extends CheckpointTailOpticSource {
  readonly graphName = 'checkpoint-tail-admission';
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore = new InMemoryCheckpointStore();
  readonly _indexStore = new MockIndexStorage();
  readonly #tail: readonly CheckpointTailPatchEntry[];

  constructor(tail: readonly CheckpointTailPatchEntry[], admission: ReferenceAdmissionPolicy) {
    super();
    this.#tail = tail;
    CheckpointTailAdmissionBinding.bind(this, admission);
  }

  discoverWriters(): Promise<string[]> {
    return Promise.resolve(['mallory']);
  }

  _readCheckpointSha(): Promise<string | null> {
    return Promise.resolve(null);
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

/** One tail patch of `mallory`: a property write on HUB and an attach of `reference` on HUB. */
function tailPatch(reference: ReturnType<typeof owned> | ReturnType<typeof live>): CheckpointTailPatchEntry {
  return written(writer('mallory', seeded([HUB])).setProperty(HUB, 'status', 'tail').attachReference(node(HUB), SLOT_NAME, reference));
}

function scan(tail: readonly CheckpointTailPatchEntry[], admission: ReferenceAdmissionPolicy): CheckpointTailWitnessScan {
  return new CheckpointTailWitnessScan({ source: new TailSource(tail, admission), maxTailPatches: 10 });
}

describe('CheckpointTailWitnessScan owned-reference admission', () => {
  it('refuses a tail patch with an owned attach while the gate is closed, whether or not the read selects it', async () => {
    const tail = [tailPatch(owned('team/child'))];

    await expect(scan(tail, ReferenceAdmissionPolicy.CURRENT).collect({ basis: BASIS, includeEntry: () => true }))
      .rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(scan(tail, ReferenceAdmissionPolicy.CURRENT).collect({ basis: BASIS, includeEntry: () => false }))
      .rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('admits the same tail patch when the source policy is open', async () => {
    const tail = [tailPatch(owned('team/child'))];

    const collected = await scan(tail, OPEN_ADMISSION).collect({ basis: BASIS, includeEntry: () => true });

    expect(collected.entries).toEqual(tail);
    expect(collected.witnesses.map((witness) => witness.writerId)).toEqual(['mallory']);
  });

  it('admits a tail patch with a live attach while the gate is closed', async () => {
    const tail = [tailPatch(live('team/live'))];

    const collected = await scan(tail, ReferenceAdmissionPolicy.CURRENT).collect({ basis: BASIS, includeEntry: () => true });

    expect(collected.entries).toEqual(tail);
  });
});
