import { afterEach, describe, expect, it, vi } from 'vitest';
import ConeRecordError from '../../../../src/domain/errors/ConeRecordError.ts';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeWitnessCborCodec from '../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec, type requireBoundedCbor } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { CodecDecodeBound } from '../../../../src/ports/CodecPort.ts';
import { OUT_OF_BOUNDS_CBOR } from '../../../helpers/OutOfBoundsCborCorpus.ts';

/** The reason text that replaces the validator's own text, while a test sets one. The refusal kind is kept. */
const reword = vi.hoisted((): { reason: string | null } => ({ reason: null }));

vi.mock('../../../../src/infrastructure/codecs/CborCodec.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/infrastructure/codecs/CborCodec.ts')>();
  const { default: CborBoundExceeded } = await import('../../../../src/infrastructure/adapters/CborBoundExceeded.ts');
  const { default: CborMalformedInput } = await import('../../../../src/infrastructure/adapters/CborMalformedInput.ts');
  return {
    ...actual,
    requireBoundedCbor: (...[bytes, refuse, bound]: Parameters<typeof requireBoundedCbor>): void => {
      if (refuse === undefined) {
        actual.requireBoundedCbor(bytes, refuse, bound);
        return;
      }
      actual.requireBoundedCbor(bytes, (refusal) => {
        if (reword.reason === null) {
          return refuse(refusal);
        }
        return refuse(refusal instanceof CborBoundExceeded
          ? new CborBoundExceeded(reword.reason)
          : new CborMalformedInput(reword.reason));
      }, bound);
    },
  };
});

const OVER_BOUND = 'E_CONE_RECORD_OVER_BOUND';
const CORRUPT = 'E_CONE_RECORD_CORRUPT';
/** The corpus cases that are malformed input; every other case is over a decode bound. */
const MALFORMED_CORPUS_CASES: ReadonlySet<string> = new Set([
  'a shared-reference cycle tag (28, 29)',
  'an indefinite-length array',
]);
const WIDE_LIMITS = { maxContainerEntries: 1_000, maxDepth: 16, maxItems: 1_000 };
const cbor = new CborCodec();
const emptyBytes = new ConeWitnessCborCodec(cbor).encode(ConeBasisWitness.empty());

function boundedCodec(structureLimits: Partial<CodecDecodeBound['structureLimits']>): ConeWitnessCborCodec {
  return new ConeWitnessCborCodec(cbor, { maxBytes: 4096, structureLimits: { ...WIDE_LIMITS, ...structureLimits } });
}

/** The cone record error that `act` throws; it fails the test when `act` returns or throws anything else. */
function refusalOf(act: () => unknown): ConeRecordError {
  try {
    act();
  } catch (error) {
    if (error instanceof ConeRecordError) {
      return error;
    }
    throw error;
  }
  throw new RangeError('expected a ConeRecordError');
}

afterEach(() => {
  reword.reason = null;
});

describe('ConeWitnessCborCodec selects its decode code from the refusal kind (#1513)', () => {
  it.each([
    ['nesting depth', { maxDepth: 0 }, 'nesting depth exceeds the configured maximum'],
    ['item count', { maxItems: 3 }, 'decoded item count exceeds the configured maximum'],
    ['container entry count', { maxContainerEntries: 4 }, 'container entry count exceeds the configured maximum'],
  ])('refuses a witness over the %s bound with E_CONE_RECORD_OVER_BOUND and the validator reason', (_name, limits, reason) => {
    const error = refusalOf(() => boundedCodec(limits).decode(emptyBytes));

    expect(error.code).toBe(OVER_BOUND);
    expect(error.context).toEqual({ encodedBytes: emptyBytes.byteLength, reason });
  });

  it('keeps E_CONE_RECORD_OVER_BOUND when only the reason text of a structure-bound refusal changes', () => {
    reword.reason = 'a reason text that no codec knows';

    const error = refusalOf(() => boundedCodec({ maxContainerEntries: 4 }).decode(emptyBytes));

    expect(error.code).toBe(OVER_BOUND);
    expect(error.context).toEqual({ encodedBytes: emptyBytes.byteLength, reason: 'a reason text that no codec knows' });
  });

  it('keeps E_CONE_RECORD_CORRUPT when a malformed-input refusal carries the text of a structure bound', () => {
    reword.reason = 'nesting depth exceeds the configured maximum';
    const truncated = emptyBytes.subarray(0, emptyBytes.byteLength - 1);

    const error = refusalOf(() => boundedCodec({}).decode(truncated));

    expect(error.code).toBe(CORRUPT);
    expect(error.context).toEqual({ encodedBytes: truncated.byteLength, reason: 'nesting depth exceeds the configured maximum' });
  });

  it.each(OUT_OF_BOUNDS_CBOR.map((entry) => [entry.name, entry] as const))(
    'refuses %s from the out-of-bounds corpus with the code of its refusal kind',
    (_name, entry) => {
      const isBound = !MALFORMED_CORPUS_CASES.has(entry.name);

      const error = refusalOf(() => new ConeWitnessCborCodec(cbor).decode(entry.bytes));

      expect(error.code).toBe(isBound ? OVER_BOUND : CORRUPT);
      expect(error.context).toEqual({ encodedBytes: entry.bytes.byteLength, reason: entry.reason });
    },
  );
});
