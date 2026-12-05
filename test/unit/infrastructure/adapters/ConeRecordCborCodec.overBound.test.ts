import { afterEach, describe, expect, it, vi } from 'vitest';
import MessageCodecError from '../../../../src/domain/errors/MessageCodecError.ts';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBucket from '../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeRecordOverBound from '../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordCborCodec from '../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec, DEFAULT_DECODE_BOUND, type requireBoundedCbor } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { CodecDecodeBound } from '../../../../src/ports/CodecPort.ts';
import { chunkOf, entryOfChunk } from '../../../helpers/selectionDirectoryFixtures.ts';

/** The throw that the decode-bound check makes in place of its own result, while a test sets one. */
const fault = vi.hoisted((): { error: Error | null } => ({ error: null }));

vi.mock('../../../../src/infrastructure/codecs/CborCodec.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/infrastructure/codecs/CborCodec.ts')>();
  return {
    ...actual,
    requireBoundedCbor: (...args: Parameters<typeof requireBoundedCbor>): void => {
      if (fault.error !== null) {
        throw fault.error;
      }
      actual.requireBoundedCbor(...args);
    },
  };
});

/** A CBOR codec that refuses its default decode, so only a decode under an explicit bound reads anything. */
class BoundOnlyCodec extends CborCodec {
  readonly bounds: CodecDecodeBound[] = [];

  override decode<TDecoded = unknown>(): TDecoded {
    throw new MessageCodecError('the default decode bound is not the cone record bound', { code: 'E_TEST_DEFAULT_DECODE' });
  }

  override decodeWithin<TDecoded = unknown>(buffer: Uint8Array, bound: CodecDecodeBound): TDecoded {
    this.bounds.push(bound);
    return super.decodeWithin<TDecoded>(buffer, bound);
  }
}

const address = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'node' }, SelectionDirectoryLayout.CURRENT, 'hash');
const root = new SelectionDirectoryBucket(address, [entryOfChunk(chunkOf('w1'))]);

/** What `act` throws; it fails the test when `act` returns. */
function thrownBy(act: () => unknown): unknown {
  try {
    act();
  } catch (error) {
    return error;
  }
  throw new RangeError('expected a throw');
}

afterEach(() => {
  fault.error = null;
});

describe('ConeRecordCborCodec decode bound (#1292 F-13, F-15)', () => {
  it('turns only its own refusal into an over-bound value and rethrows any other throw of the check unchanged', () => {
    const codec = new ConeRecordCborCodec(new CborCodec());
    const defect = new RangeError('a defect inside the check');
    fault.error = defect;
    expect(thrownBy(() => codec.overBound(root))).toBe(defect);
    // A refusal with the reader's code, not the check's, is not the check's refusal either.
    const reader = new MessageCodecError('CBOR decode rejected: x', { code: 'E_CBOR_DECODE_BOUNDS' });
    fault.error = reader;
    expect(thrownBy(() => codec.overBound(root))).toBe(reader);
    fault.error = null;
    expect(codec.overBound(root)).toBeNull();
  });

  it('carries the reason of its own refusal', () => {
    const codec = new ConeRecordCborCodec(new CborCodec());
    fault.error = new MessageCodecError('encoded byte length 9 exceeds 8', { code: 'E_CONE_RECORD_OVER_BOUND' });
    const over = codec.overBound(root);
    expect(over).toBeInstanceOf(ConeRecordOverBound);
    expect(over?.reason).toBe('encoded byte length 9 exceeds 8');
    expect(over?.encodedBytes).toBe(codec.encode(root).byteLength);
  });

  it('decodes under the bound that the write check uses, not under the default bound of the injected codec', () => {
    const injected = new BoundOnlyCodec();
    const codec = new ConeRecordCborCodec(injected);
    const decoded = codec.decode(codec.encode(root));
    expect(decoded instanceof SelectionDirectoryBucket && decoded.equals(root)).toBe(true);
    expect(injected.bounds).toEqual([DEFAULT_DECODE_BOUND]);
    expect(injected.bounds[0]).toBe(DEFAULT_DECODE_BOUND);
  });
});
