/**
 * #819, F-23: the owned-reference admission of a checkpoint-tail optic
 * source is bound off its public declaration. A bound source reads under its
 * own policy, an unbound source reads under the closed production gate, and a
 * look-alike policy cannot be bound, so no read can skip admission. The
 * public-surface ratchet (test/unit/scripts/public-surface-package.test.ts)
 * shows that the policy stays off the package declarations.
 */

import { describe, expect, it } from 'vitest';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { OPEN_ADMISSION } from '../../graph/reference/referenceAttachHarness.ts';

class EmptySource extends CheckpointTailOpticSource {
  readonly graphName = 'admission-binding';
  readonly _codec: CodecPort = defaultCodec;
  readonly _checkpointStore = new InMemoryCheckpointStore();
  readonly _indexStore = new MockIndexStorage();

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

describe('CheckpointTailAdmissionBinding (#819, F-23)', () => {
  it('returns the policy bound to a source', () => {
    const source = new EmptySource();
    CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION);

    expect(CheckpointTailAdmissionBinding.of(source)).toBe(OPEN_ADMISSION);
  });

  it('reads an unbound source under the closed production gate', () => {
    expect(CheckpointTailAdmissionBinding.of(new EmptySource())).toBe(ReferenceAdmissionPolicy.CURRENT);
  });

  it('refuses a look-alike policy and keeps the earlier binding', () => {
    const source = new EmptySource();
    CheckpointTailAdmissionBinding.bind(source, ReferenceAdmissionPolicy.CURRENT);

    // @ts-expect-error a look-alike object is not a ReferenceAdmissionPolicy
    expect(() => CheckpointTailAdmissionBinding.bind(source, { requirePatch: () => undefined }))
      .toThrow(WarpError);
    expect(CheckpointTailAdmissionBinding.of(source)).toBe(ReferenceAdmissionPolicy.CURRENT);
  });
});
