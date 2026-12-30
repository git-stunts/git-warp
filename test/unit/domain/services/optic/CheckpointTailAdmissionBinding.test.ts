/**
 * #819, F-23: the owned-reference admission of a checkpoint-tail optic
 * source is bound off its public declaration. A bound source reads under its
 * own policy, and a look-alike policy cannot be bound, so no read can skip
 * admission. The public-surface ratchet
 * (test/unit/scripts/public-surface-package.test.ts) shows that the policy
 * stays off the package declarations.
 *
 * #1324, F-34 and F-35: an unbound source is refused instead of reading
 * under the production gate, and a source binds once, so a built source
 * cannot be widened later. The binding is by identity: a proxy or a
 * prototype copy of a bound source is unbound.
 */

import { describe, expect, it } from 'vitest';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import CheckpointTailAdmissionBinding from '../../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import CheckpointTailOpticSource, {
  type CheckpointTailCheckpointFrontier,
  type CheckpointTailPatchEntry,
} from '../../../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import SavedOwnedReferenceMark from '../../../../../src/domain/services/SavedOwnedReferenceMark.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../../../helpers/MockIndexStorage.ts';
import { OPEN_ADMISSION } from '../../graph/reference/referenceAttachHarness.ts';

const SOURCE_ERROR = 'E_COORDINATE_CHECKPOINT_TAIL_OPTIC_SOURCE';
const CHECKPOINT_SHA = 'c'.repeat(40);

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

  it('refuses an unbound source instead of answering the production policy (#1324, F-34)', () => {
    const read = (): ReferenceAdmissionPolicy => CheckpointTailAdmissionBinding.of(new EmptySource());

    expect(read).toThrow(WarpError);
    expect(read).toThrow(expect.objectContaining({ code: SOURCE_ERROR, context: { field: 'admission', reason: 'unbound' } }));
  });

  it.each([
    ['a held', SavedOwnedReferenceMark.HELD],
    ['no', SavedOwnedReferenceMark.NONE],
  ])('refuses a basis with %s owned-reference mark on an unbound source (#1324, F-34)', (_name, mark) => {
    expect(() => CheckpointTailAdmissionBinding.requireAdmittedMark(new EmptySource(), CHECKPOINT_SHA, mark))
      .toThrow(expect.objectContaining({ code: SOURCE_ERROR, context: { field: 'admission', reason: 'unbound' } }));
  });

  it('admits an unmarked basis on a source that is bound to the closed gate (#1310)', () => {
    const source = new EmptySource();
    CheckpointTailAdmissionBinding.bind(source, ReferenceAdmissionPolicy.CURRENT);

    expect(() => CheckpointTailAdmissionBinding.requireAdmittedMark(source, CHECKPOINT_SHA, SavedOwnedReferenceMark.NONE)).not.toThrow();
  });

  it('refuses a second bind and keeps the first policy (#1324, F-35)', () => {
    const source = new EmptySource();
    CheckpointTailAdmissionBinding.bind(source, ReferenceAdmissionPolicy.CURRENT);

    expect(() => CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION)).toThrow(WarpError);
    expect(CheckpointTailAdmissionBinding.of(source)).toBe(ReferenceAdmissionPolicy.CURRENT);
    expect(() => CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION))
      .toThrow(expect.objectContaining({ code: SOURCE_ERROR, context: { field: 'admission', reason: 'already-bound' } }));
    expect(CheckpointTailAdmissionBinding.of(source)).toBe(ReferenceAdmissionPolicy.CURRENT);
    expect(() => CheckpointTailAdmissionBinding.bind(source, ReferenceAdmissionPolicy.CURRENT))
      .toThrow(expect.objectContaining({ code: SOURCE_ERROR, context: { field: 'admission', reason: 'already-bound' } }));
    expect(CheckpointTailAdmissionBinding.of(source)).toBe(ReferenceAdmissionPolicy.CURRENT);
  });

  it('refuses a proxy and a prototype copy of a bound source, because the binding is by identity (#1324)', () => {
    const source = new EmptySource();
    CheckpointTailAdmissionBinding.bind(source, OPEN_ADMISSION);
    const proxy = new Proxy(source, {});
    const copy = new EmptySource();
    Reflect.setPrototypeOf(copy, source);

    expect(() => CheckpointTailAdmissionBinding.of(proxy)).toThrow(expect.objectContaining({ code: SOURCE_ERROR }));
    expect(() => CheckpointTailAdmissionBinding.of(copy)).toThrow(expect.objectContaining({ code: SOURCE_ERROR }));
    expect(CheckpointTailAdmissionBinding.of(source)).toBe(OPEN_ADMISSION);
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
