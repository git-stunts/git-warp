import { describe, expect, it } from 'vitest';
import GraphOrdinal from '../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryEntry from '../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import SelectionGeometry from '../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionLeafBoundary from '../../../../src/domain/retained/SelectionLeafBoundary.ts';
import ConeRecordCborCodec from '../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { leafChunks } from '../../../helpers/selectionLeafChunks.ts';

const V1 = SelectionGeometry.chunks();
const cbor = new CborCodec();
const codec = new ConeRecordCborCodec(cbor);
const chunkOf = (counter: number, geometry = V1): OrdinalChunk =>
  OrdinalChunk.of(new GraphOrdinal({ kind: 'edge', writerId: 'w1', counter }), geometry);
const blockOf = (counter: number, block: number, offsets: readonly number[]): OrdinalBitmapBlock =>
  new OrdinalBitmapBlock({ index: LIVENESS_INDEX, chunk: chunkOf(counter), block, offsets });
const range = (from: number, count: number): number[] => Array.from({ length: count }, (_unused, index) => from + index);
const stored = (fields: { readonly block: number; readonly members: Uint8Array }): Uint8Array =>
  cbor.encode({ kind: 'selection-block', index: ['live'], set: 'edge', writer: 'w1', segment: 0, chunk: 0, ...fields });
const wireOf = (record: OrdinalBitmapBlock | SelectionDirectoryLeaf | SelectionDirectoryRoot): unknown => cbor.decode(codec.encode(record));

describe('ConeRecordCborCodec selection blocks (#816, F1 decision)', () => {
  it.each([
    { name: 'empty', block: 0, offsets: [] },
    { name: 'sparse', block: 0, offsets: [1, 7, 1_023] },
    { name: 'every second offset', block: 5, offsets: range(0, 512).map((value) => value * 2) },
    { name: 'full', block: 63, offsets: range(0, 1_024) },
  ])('round-trips a $name block as one 128-byte bitset', ({ block, offsets }) => {
    const original = blockOf(1, block, offsets);
    const decoded = codec.decode(codec.encode(original));
    expect(decoded instanceof OrdinalBitmapBlock && decoded.equals(original)).toBe(true);
    expect(decoded.key().equals(original.key())).toBe(true);
    expect(wireOf(original)).toMatchObject({ kind: 'selection-block', block, members: expect.any(Uint8Array) });
  });

  it('writes the canonical bitset: offset i is bit i % 8 of byte floor(i / 8), and every block has the same size', () => {
    // Oracle: the #816 F1 decision, a canonical 128-byte bitset, least significant bit first.
    const expected = new Uint8Array(128);
    expected[0] = 0b0000_0010;
    expected[1] = 0b1000_0000;
    expected[127] = 0b1000_0000;
    expect(wireOf(blockOf(1, 0, [1, 15, 1_023]))).toMatchObject({ members: expected });
    const sizes = [blockOf(1, 0, []), blockOf(1, 0, [1]), blockOf(1, 9, range(0, 1_024))].map((record) => codec.encode(record).byteLength);
    expect(new Set(sizes).size).toBe(1);
    expect(sizes[0]).toBeLessThanOrEqual(128 + 96);
  });

  it.each([
    { name: 'one byte short', members: () => new Uint8Array(127) },
    { name: 'one byte long', members: () => new Uint8Array(129) },
    { name: 'empty', members: () => new Uint8Array(0) },
  ])('refuses a stored bitset that is $name', ({ members }) => {
    expect(() => codec.decode(stored({ block: 1, members: members() })))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT', context: expect.objectContaining({ blockSpan: 1_024 }) }));
  });

  it('refuses a stored bit that names counter 0, members that are not bytes, and a block outside its chunk', () => {
    const counterZero = new Uint8Array(128);
    counterZero[0] = 1;
    expect(() => codec.decode(stored({ block: 0, members: counterZero }))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => codec.decode(cbor.encode({ kind: 'selection-block', index: ['live'], set: 'edge', writer: 'w1', segment: 0, chunk: 0, block: 0, members: [1] })))
      .toThrow('does not decode as a cone record');
    expect(() => codec.decode(stored({ block: 64, members: new Uint8Array(128) }))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('refuses to encode a block of a geometry the record layout does not store', () => {
    const small = SelectionGeometry.of({ version: 2, chunkSpan: 256, blockSpan: 256 });
    const block = new OrdinalBitmapBlock({ index: LIVENESS_INDEX, chunk: chunkOf(300, small), block: 0, offsets: [44] });
    expect(() => codec.encode(block)).toThrow(expect.objectContaining({ code: 'E_RETAINED_GEOMETRY_UNSUPPORTED' }));
  });
});

describe('ConeRecordCborCodec selection directory leaves and roots (#1292)', () => {
  const ENDS = leafChunks(2, 'boundary', 'edge');
  const [first, second, third] = leafChunks(3, 'interior', 'edge');
  const chunkWire = (chunk: OrdinalChunk | undefined): [string, number, number] => [chunk?.segment.writerId ?? '', chunk?.segment.index ?? 0, chunk?.index ?? 0];
  const entryOf = (chunk: OrdinalChunk | undefined, liveBlocks: bigint): SelectionDirectoryEntry =>
    new SelectionDirectoryEntry({ chunk: chunk ?? chunkOf(1), liveBlocks });
  const leafWire = (fields: object): Uint8Array => cbor.encode({ kind: 'selection-directory-leaf', index: ['live'], set: 'edge', end: null, rooted: false, ...fields });
  const MASK = new Uint8Array(8);

  it('round-trips a tail with its entries in order, each 64-bit mask as 8 bytes, least significant first', () => {
    const tail = new SelectionDirectoryLeaf({
      index: LIVENESS_INDEX, set: 'edge', end: null, rooted: false,
      entries: [entryOf(first, 0n), entryOf(second, (1n << 63n) | 0x0102n), entryOf(third, 1n)],
    });
    const decoded = codec.decode(codec.encode(tail));
    expect(decoded instanceof SelectionDirectoryLeaf && decoded.equals(tail)).toBe(true);
    expect(wireOf(tail)).toEqual({
      kind: 'selection-directory-leaf', index: ['live'], set: 'edge', end: null, rooted: false, chunks: [
        [...chunkWire(first), new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0])],
        [...chunkWire(second), new Uint8Array([2, 1, 0, 0, 0, 0, 0, 0x80])],
        [...chunkWire(third), new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0])],
      ],
    });
  });

  it('round-trips a leaf with its end chunk, and a root with its ends in order', () => {
    const [end] = ENDS;
    const leaf = new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'edge', end: end ?? null, rooted: true, entries: [entryOf(end, 4n)] });
    const decodedLeaf = codec.decode(codec.encode(leaf));
    expect(decodedLeaf instanceof SelectionDirectoryLeaf && decodedLeaf.equals(leaf)).toBe(true);
    expect(wireOf(leaf)).toMatchObject({ kind: 'selection-directory-leaf', end: chunkWire(end), rooted: true });
    const root = new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'edge', ends: ENDS });
    const decodedRoot = codec.decode(codec.encode(root));
    expect(decodedRoot instanceof SelectionDirectoryRoot && decodedRoot.equals(root)).toBe(true);
    expect(wireOf(root)).toEqual({ kind: 'selection-directory-root', index: ['live'], set: 'edge', ends: ENDS.map((chunk) => chunkWire(chunk)) });
  });

  it('refuses a stored mask that is not 8 bytes, entries out of order, ends that are not boundaries, and a malformed root flag', () => {
    expect(() => codec.decode(leafWire({ chunks: [[...chunkWire(first), new Uint8Array(7)]] }))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    expect(() => codec.decode(leafWire({ chunks: [[...chunkWire(second), MASK], [...chunkWire(first), MASK]] })))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => codec.decode(leafWire({ end: chunkWire(first), rooted: true, chunks: [[...chunkWire(first), MASK]] })))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => codec.decode(leafWire({ rooted: 'no', chunks: [] }))).toThrow('does not decode as a cone record');
    expect(() => codec.decode(cbor.encode({ kind: 'selection-directory-root', index: ['live'], set: 'edge', ends: [chunkWire(first)] })))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('refuses to encode a leaf or a root of a geometry the record layout does not store', () => {
    const small = SelectionGeometry.of({ version: 2, chunkSpan: 256, blockSpan: 256 });
    const chunks = Array.from({ length: 400 }, (_unused, writer) => OrdinalChunk.of(new GraphOrdinal({ kind: 'edge', writerId: `w${String(writer)}`, counter: 300 }), small));
    const end = chunks.find((chunk) => SelectionLeafBoundary.ends(chunk)) ?? null;
    expect(end).not.toBeNull();
    const leaf = new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'edge', end, rooted: true, entries: [entryOf(end ?? undefined, 1n)] });
    expect(() => codec.encode(leaf)).toThrow(expect.objectContaining({ code: 'E_RETAINED_GEOMETRY_UNSUPPORTED' }));
    const root = new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'edge', ends: end === null ? [] : [end] });
    expect(() => codec.encode(root)).toThrow(expect.objectContaining({ code: 'E_RETAINED_GEOMETRY_UNSUPPORTED' }));
  });
});
