import { describe, expect, it } from 'vitest';

import defaultCodec, { DEFAULT_DECODE_BOUND } from '../../../src/infrastructure/codecs/CborCodec.ts';
import AcceptedCborBlob from '../../../scripts/cbor-census/AcceptedCborBlob.ts';
import CborBlobClassifier from '../../../scripts/cbor-census/CborBlobClassifier.ts';
import CborCensusRefusal from '../../../scripts/cbor-census/CborCensusRefusal.ts';
import CborFixtureCensus from '../../../scripts/cbor-census/CborFixtureCensus.ts';
import FixtureBlobSet from '../../../scripts/cbor-census/FixtureBlobSet.ts';
import RefusedCborBlob from '../../../scripts/cbor-census/RefusedCborBlob.ts';

const BUNDLE = 'a'.repeat(64);
const BASELINE = 'b'.repeat(40);
const CBOR_OID = '1'.repeat(40);
const TEXT_OID = '2'.repeat(40);
const BLOBS = new Map<string, Uint8Array>([
  [CBOR_OID, defaultCodec.encode({ graph: 'golden', bytes: new Uint8Array([1, 2, 3]) })],
  [TEXT_OID, new TextEncoder().encode('xyz')],
]);
const BASELINE_CODEC = new CborBlobClassifier(defaultCodec, DEFAULT_DECODE_BOUND);
/** A test-only codec bound that refuses every object larger than eight bytes. */
const LOWERED_BOUND = new CborBlobClassifier(defaultCodec, { ...DEFAULT_DECODE_BOUND, maxBytes: 8 });

function read(oid: string): Uint8Array {
  const bytes = BLOBS.get(oid);
  if (bytes === undefined) { throw new RangeError(`no fixture blob ${oid}`); }
  return bytes;
}

function blobs(...oids: string[]): FixtureBlobSet {
  return new FixtureBlobSet(BUNDLE, oids, read);
}

function recorded(): CborFixtureCensus {
  return CborFixtureCensus.record(BASELINE, blobs(...BLOBS.keys()), BASELINE_CODEC);
}

function parsed(text: string): CborFixtureCensus {
  const census = CborFixtureCensus.parse(text);
  if (census instanceof CborCensusRefusal) { throw new TypeError(census.reason); }
  return census;
}

describe('CBOR fixture census', () => {
  it('records accepted CBOR and refused non-CBOR blobs, and reads back its own format', () => {
    const census = recorded();

    expect(census.objects.map((object) => object.constructor)).toEqual([AcceptedCborBlob, RefusedCborBlob]);
    expect(parsed(census.format()).format()).toBe(census.format());
    expect(census.verify(blobs(...BLOBS.keys()), BASELINE_CODEC)).toEqual([]);
  });

  // Oracle: a typed refusal that is not a tag refusal must still fail the
  // check, and the failure must name the object.
  it('names an accepted object that a lowered decode bound refuses', () => {
    const failures = recorded().verify(blobs(...BLOBS.keys()), LOWERED_BOUND);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(new RegExp(`^accepted object ${CBOR_OID} is now refused: `, 'u'));
  });

  it('fails when the census accepts no object', () => {
    const census = parsed(`bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${TEXT_OID} refused not cbor\n`);

    expect(census.verify(blobs(TEXT_OID), BASELINE_CODEC)).toContain('census accepts no object');
  });

  it('fails on a census object missing from the bundle and on a bundle blob missing from the census', () => {
    const census = parsed(`bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${CBOR_OID} accepted\n`);
    const extra = '3'.repeat(40);

    expect(census.verify(blobs(TEXT_OID), BASELINE_CODEC)).toEqual([
      `bundle blob ${TEXT_OID} is not in the census`,
      `census object ${CBOR_OID} is missing from the bundle`,
    ]);
    expect(census.verify(blobs(CBOR_OID, extra), BASELINE_CODEC)).toEqual([
      `bundle blob ${extra} is not in the census`,
    ]);
  });

  it('fails on a different bundle digest and on classification drift of a refused object', () => {
    const census = parsed(`bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${CBOR_OID} refused old reason\n`);

    expect(census.verify(new FixtureBlobSet('c'.repeat(64), [CBOR_OID], read), BASELINE_CODEC)).toEqual([
      `bundle sha256 ${'c'.repeat(64)} is not the census bundle ${BUNDLE}`,
      'census accepts no object',
      `refused object ${CBOR_OID} is now accepted`,
    ]);
  });

  it('orders census objects by object id, whatever the file order', () => {
    const census = parsed(`bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${TEXT_OID} refused x\n${CBOR_OID} accepted\n`);

    expect(census.objects.map((object) => object.oid)).toEqual([CBOR_OID, TEXT_OID]);
  });

  it.each([
    ['no header', `${CBOR_OID} accepted\n`],
    ['a bad digest', `bundle-sha256 xyz\nbaseline-commit ${BASELINE}\n`],
    ['a bad object id', `bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\nxyz accepted\n`],
    ['an unknown disposition', `bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${CBOR_OID} maybe\n`],
    ['a refusal without a reason', `bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${CBOR_OID} refused\n`],
    ['a duplicate object', `bundle-sha256 ${BUNDLE}\nbaseline-commit ${BASELINE}\n${CBOR_OID} accepted\n${CBOR_OID} accepted\n`],
  ])('refuses a census file with %s', (_label, text) => {
    expect(CborFixtureCensus.parse(text)).toBeInstanceOf(CborCensusRefusal);
  });
});
