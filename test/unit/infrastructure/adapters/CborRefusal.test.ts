import { describe, expect, it } from 'vitest';
import CborBoundExceeded from '../../../../src/infrastructure/adapters/CborBoundExceeded.ts';
import CborMalformedInput from '../../../../src/infrastructure/adapters/CborMalformedInput.ts';
import CborRefusal from '../../../../src/infrastructure/adapters/CborRefusal.ts';

describe('CborRefusal kinds (#1513)', () => {
  it.each([
    ['CborBoundExceeded', CborBoundExceeded, CborMalformedInput],
    ['CborMalformedInput', CborMalformedInput, CborBoundExceeded],
  ])('%s is a frozen refusal of its own kind that carries its reason', (_name, Kind, OtherKind) => {
    const refusal = new Kind('value is truncated');

    expect(refusal).toBeInstanceOf(CborRefusal);
    expect(refusal).not.toBeInstanceOf(OtherKind);
    expect(refusal.reason).toBe('value is truncated');
    expect(Object.isFrozen(refusal)).toBe(true);
  });

  it.each([
    ['CborBoundExceeded', CborBoundExceeded],
    ['CborMalformedInput', CborMalformedInput],
  ])('%s refuses an empty or non-string reason with E_CBOR_REFUSAL_REASON', (_name, Kind) => {
    expect(() => new Kind('')).toThrow(expect.objectContaining({ code: 'E_CBOR_REFUSAL_REASON' }));
    // @ts-expect-error Exercise the runtime guard on the reason.
    expect(() => new Kind(7)).toThrow(expect.objectContaining({ code: 'E_CBOR_REFUSAL_REASON' }));
  });
});
