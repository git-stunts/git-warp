import { describe, expect, it } from 'vitest';
import GraphOrdinal from '../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import ConeRecordCborCodec from '../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';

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
const wireOf = (record: OrdinalBitmapBlock | SelectionDirectoryBucket | SelectionDirectoryBranch): unknown => cbor.decode(codec.encode(record));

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

  it.each([
    { index: SelectionIndex.property('title'), wire: ['property', 'title'] },
    { index: SelectionIndex.property('_content'), wire: ['property', '_content'] },
    { index: SelectionIndex.content(), wire: ['content'] },
  ])('round-trips a presence block of $wire, with members and empty (#1293)', ({ index, wire }) => {
    for (const offsets of [[3], []]) {
      const original = new OrdinalBitmapBlock({ index, chunk: chunkOf(1), block: 0, offsets });
      expect(wireOf(original)).toMatchObject({ index: wire });
      const decoded = codec.decode(codec.encode(original));
      expect(decoded instanceof OrdinalBitmapBlock && decoded.equals(original)).toBe(true);
    }
  });

  it.each([[['content', 'title']], [['property']], [['presence', '']]])('refuses the malformed index %j', (index) => {
    expect(() => codec.decode(cbor.encode({
      kind: 'selection-block', index, set: 'edge', writer: 'w1', segment: 0, chunk: 0, block: 0, members: new Uint8Array(128),
    }))).toThrow('does not decode as a cone record');
  });

  it('refuses to encode a block of a geometry the record layout does not store', () => {
    const small = SelectionGeometry.of({ version: 2, chunkSpan: 256, blockSpan: 256 });
    const block = new OrdinalBitmapBlock({ index: LIVENESS_INDEX, chunk: chunkOf(300, small), block: 0, offsets: [44] });
    expect(() => codec.encode(block)).toThrow(expect.objectContaining({ code: 'E_RETAINED_GEOMETRY_UNSUPPORTED' }));
  });
});

describe('ConeRecordCborCodec bounded selection directories (#1347)', () => {
  const HEAD = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'edge' }, new SelectionDirectoryLayout(2), 'hash');
  const FIRST = chunkOf(1);
  const SECOND = chunkOf(V1.chunkSpan + 1);
  const MASK = new Uint8Array(8);
  const tuple = (chunk: OrdinalChunk): [string, number, number, Uint8Array] =>
    [chunk.segment.writerId, chunk.segment.index, chunk.index, MASK];

  const address = (prefix: [number, Uint8Array] = [0, new Uint8Array()]): [string, 'edge', 'hash', number, [number, Uint8Array]] =>
    [HEAD.directory, 'edge', 'hash', HEAD.capacity, prefix];
  const storedBucket = (chunks: readonly [string, number, number, Uint8Array][], prefix?: [number, Uint8Array]): Uint8Array =>
    cbor.encode({ kind: 'selection-directory-bucket', address: address(prefix), chunks });
  const storedBranch = (counts: readonly number[], fork: [number, Uint8Array]): Uint8Array =>
    cbor.encode({ kind: 'selection-directory-branch', address: address(), fork, counts });
  const bad = { code: 'E_CONE_RECORD_CORRUPT' };

  it('round-trips a full bucket with canonical masks and the same address', () => {
    const bucket = new SelectionDirectoryBucket(HEAD, [
      new SelectionDirectoryEntry({ chunk: FIRST, liveBlocks: 0n }),
      new SelectionDirectoryEntry({ chunk: SECOND, liveBlocks: (1n << 63n) | 0x0102n }),
    ]);
    const decoded = codec.decode(codec.encode(bucket));
    expect(decoded instanceof SelectionDirectoryBucket && decoded.equals(bucket)).toBe(true);
    expect(decoded.key().equals(HEAD.key())).toBe(true);
    expect(wireOf(bucket)).toEqual({
      kind: 'selection-directory-bucket', address: address(), chunks: [
        tuple(FIRST), ['w1', 0, 1, Uint8Array.from([2, 1, 0, 0, 0, 0, 0, 0x80])],
      ],
    });
  });

  it('round-trips a compressed fork and only the child slots that are present', () => {
    const branch = new SelectionDirectoryBranch(HEAD, '201', [0, 2, 0, 3]);
    const decoded = codec.decode(codec.encode(branch));
    expect(decoded).toBeInstanceOf(SelectionDirectoryBranch);
    expect(decoded instanceof SelectionDirectoryBranch && decoded.children().map((child) => child.path)).toEqual(['2011', '2013']);
    expect(decoded instanceof SelectionDirectoryBranch ? decoded.counts : null).toEqual([0, 2, 0, 3]);
    expect(wireOf(branch)).toEqual({ kind: 'selection-directory-branch', address: address(), fork: [3, Uint8Array.of(0x84)], counts: [0, 2, 0, 3] });
  });

  it('rejects excess buckets, out-of-order identities, out-of-route entries and malformed masks', () => {
    const first = tuple(FIRST);
    const second = tuple(SECOND);
    const third = tuple(chunkOf(2 * V1.chunkSpan + 1));
    expect(() => codec.decode(storedBucket([first, second, third]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([second, first]))).toThrow(expect.objectContaining(bad));
    // A bucket ending in fixed-width all-zero digits cannot name the writer with chunk index 1.
    expect(() => codec.decode(storedBucket([second], [600, new Uint8Array(150)]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['w1', 0, 0, new Uint8Array(7)]]))).toThrow(expect.objectContaining(bad));
  });

  it('rejects an excess bucket before decoding its entries', () => {
    const invalidMask = new Uint8Array(7);
    expect(() => codec.decode(storedBucket([
      ['w1', 0, 0, invalidMask], tuple(SECOND), tuple(chunkOf(2 * V1.chunkSpan + 1)),
    ]))).toThrow(expect.objectContaining({
      code: 'E_CONE_RECORD_CORRUPT',
      message: expect.stringContaining('bucket capacity'),
    }));
  });

  it('rejects a non-array chunk list or an invalid entry tuple', () => {
    for (const chunks of [0, [['w1', 0, 0]]]) {
      const malformed = cbor.encode({ kind: 'selection-directory-bucket', address: address(), chunks });
      expect(() => codec.decode(malformed)).toThrow(expect.objectContaining(bad));
    }
  });

  it('accepts the last reachable segment and rejects the next even with a zero mask', () => {
    const finalChunk = chunkOf(Number.MAX_SAFE_INTEGER);
    expect(codec.decode(storedBucket([tuple(finalChunk)]))).toBeInstanceOf(SelectionDirectoryBucket);
    expect(() => codec.decode(storedBucket([
      ['w1', finalChunk.segment.index + 1, 0, MASK],
    ]))).toThrow(expect.objectContaining(bad));
  });

  it('rejects branch fan-out, truncated prefixes and noncanonical padding', () => {
    expect(() => codec.decode(storedBranch([1, 0, 0, 0, 1], [0, new Uint8Array()]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBranch([1, 1, 0, 0], [3, new Uint8Array()]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBranch([1, 1, 0, 0], [1, Uint8Array.of(0x01)]))).toThrow(expect.objectContaining(bad));
  });

  it('refuses valid records of the unreleased layout-7 directory rather than reading them as layout 8', () => {
    const oldTail = cbor.encode({
      kind: 'selection-directory-leaf', index: ['live'], set: 'node', end: null, rooted: false, chunks: [['w1', 0, 0, MASK]],
    });
    expect(() => codec.decode(oldTail)).toThrow(expect.objectContaining(bad));
  });
});
