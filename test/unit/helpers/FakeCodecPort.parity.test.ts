import { describe, expect, it } from 'vitest';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import type CodecValue from '../../../src/domain/types/codec/CodecValue.ts';
import CborCodec from '../../../src/infrastructure/codecs/CborCodec.ts';
import { createFakeCodecPort, createMockCodec } from '../../helpers/mockPorts.ts';

/**
 * The fake codec must admit, shape and refuse what the production codec does (#1377).
 * A fake that flattens a Map to an empty object, or a Set to a record, lets a test pass on a
 * value that production loses or refuses.
 */

type Outcome = Readonly<
  | { step: 'decoded'; value: object; keys: readonly string[] }
  | { step: 'encode' | 'decode'; error: string; code: string }
>;

type RoundTrip = { encode(value: CodecValue): Uint8Array; decode(bytes: Uint8Array): CodecValue };

/** The keys of each nested record, in the order the codec gives them back. */
function keysOf(value: object, path = ''): string[] {
  return Object.entries(value).flatMap(([key, member]: [string, object | string | number | null | undefined]) => [
    `${path}${key}`,
    ...(typeof member === 'object' && member !== null ? keysOf(member, `${path}${key}.`) : []),
  ]);
}

/** Runs `value` through `codec`, and records the result or the step that refused it. */
function outcomeOf(codec: RoundTrip, value: object): Outcome {
  let step: 'encode' | 'decode' = 'encode';
  try {
    const bytes = codec.encode(value as CodecValue);
    step = 'decode';
    const decoded = codec.decode(bytes) as object;
    return { step: 'decoded', value: decoded, keys: keysOf(decoded) };
  } catch (error) {
    if (!(error instanceof Error)) { throw error; }
    return { step, error: `${error.name}: ${error.message}`, code: String(Reflect.get(error, 'code')) };
  }
}

const ADMITTED: ReadonlyArray<readonly [string, object, object]> = [
  ['a plain record', { b: 1, a: 'x' }, { a: 'x', b: 1 }],
  ['a record without a prototype', Object.assign(Object.create(null) as object, { a: 1 }), { a: 1 }],
  ['a record with keys of both cases', { b: 1, B: 2, a: 3 }, { B: 2, a: 3, b: 1 }],
  ['a map', new Map([['b', 1], ['a', 2]]), { a: 2, b: 1 }],
  ['an empty map', new Map(), {}],
  ['a map inside a record inside a map', new Map([['m', { inner: new Map([['z', [new Map([['deep', true]])]]]) }]]), { m: { inner: { z: [{ deep: true }] } } }],
  ['a domain object with public fields', { dot: new Dot('w', 1) }, { dot: { counter: 1, writerId: 'w' } }],
  ['a date', { at: new Date(5) }, { at: new Date(5) }],
];

const REFUSED: ReadonlyArray<readonly [string, object, 'encode' | 'decode', string]> = [
  ['a map with a number key', new Map([[1, 'x']]), 'encode', 'E_CBOR_MAP_KEY_TYPE'],
  ['a nested map with an object key', { m: new Map([[{}, 'x']]) }, 'encode', 'E_CBOR_MAP_KEY_TYPE'],
  ['a set', { s: new Set(['x']) }, 'decode', 'E_CBOR_DECODE_BOUNDS'],
  ['a regular expression', { r: /x/u }, 'decode', 'E_CBOR_DECODE_BOUNDS'],
  ['a function', { f: () => 1 }, 'encode', 'undefined'],
  ['a symbol', { s: Symbol('x') }, 'encode', 'undefined'],
];

describe.each([
  ['createFakeCodecPort', createFakeCodecPort],
  ['createMockCodec', createMockCodec],
])('%s against the production codec', (_name, createFake) => {
  it.each(ADMITTED)('admits %s with the same shape and key order', (_case, value, expected) => {
    const production = outcomeOf(CborCodec, value);
    expect(production).toMatchObject({ step: 'decoded', value: expected, keys: keysOf(expected) });
    expect(outcomeOf(createFake(), value)).toEqual(production);
  });

  it.each(REFUSED)('refuses %s at the same step', (_case, value, step, code) => {
    const production = outcomeOf(CborCodec, value);
    expect(production).toMatchObject({ step, code });
    expect(outcomeOf(createFake(), value)).toEqual(production);
  });
});
