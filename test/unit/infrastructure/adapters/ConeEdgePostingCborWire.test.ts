import { describe, expect, it } from 'vitest';
import EdgePostingAddress from '../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingEntry from '../../../../src/domain/retained/EdgePostingEntry.ts';
import EdgePostingList from '../../../../src/domain/retained/EdgePostingList.ts';
import EdgePostingRoute from '../../../../src/domain/retained/EdgePostingRoute.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import ConeRecordCborCodec from '../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';

const cbor = new CborCodec();
const codec = new ConeRecordCborCodec(cbor);
const bad = { code: 'E_CONE_RECORD_CORRUPT' };
const LAYOUT = SelectionDirectoryLayout.CURRENT;
const OUT_LINKS = new EdgePostingList({ direction: 'out', subject: 'a', label: 'links' });
const IN_ALL = new EdgePostingList({ direction: 'in', subject: 'a', label: null });
const listed = (edgeKey: string, live = true): EdgePostingEntry => new EdgePostingEntry({ edgeKey, live });
const wireOf = (record: EdgePostingBucket | EdgePostingBranch): unknown => cbor.decode(codec.encode(record));
const rootAddress = (list: readonly [string, string, string | null], prefix: readonly [number, Uint8Array] = [0, new Uint8Array()]): unknown[] =>
  [...list, LAYOUT.bucketCapacity, prefix];
const storedBucket = (edges: unknown, address: unknown = rootAddress(['out', 'a', 'links'])): Uint8Array =>
  cbor.encode({ kind: 'edge-posting-bucket', address, edges });
const storedBranch = (fields: { readonly fork?: unknown; readonly edges?: unknown; readonly live?: unknown; readonly address?: unknown }): Uint8Array =>
  cbor.encode({ kind: 'edge-posting-branch', address: rootAddress(['out', 'a', 'links']), fork: [1, Uint8Array.of(0x40)], edges: [1, 2, 0, 0], live: [1, 0, 0, 0], ...fields });

describe('ConeRecordCborCodec edge posting records (#1437)', () => {
  it('round-trips a one-label bucket and stores only the other node of each edge', () => {
    const bucket = new EdgePostingBucket(EdgePostingAddress.root(OUT_LINKS, LAYOUT), [
      listed(encodeEdgeKey('a', 'b', 'links')), listed(encodeEdgeKey('a', 'c', 'links'), false),
    ]);
    const decoded = codec.decode(codec.encode(bucket));

    expect(decoded instanceof EdgePostingBucket && decoded.equals(bucket)).toBe(true);
    expect(decoded.key().equals(bucket.key())).toBe(true);
    expect(decoded.key().family).toBe('posting');
    expect(wireOf(bucket)).toEqual({
      kind: 'edge-posting-bucket', address: ['out', 'a', 'links', 32, [0, new Uint8Array()]], edges: [['b', true], ['c', false]],
    });
  });

  it('round-trips an every-label bucket of incoming edges and stores the label after the other node', () => {
    const bucket = new EdgePostingBucket(EdgePostingAddress.root(IN_ALL, LAYOUT), [
      listed(encodeEdgeKey('b', 'a', 'links'), false), listed(encodeEdgeKey('b', 'a', 'tags')), listed(encodeEdgeKey('\ud83d', 'a', 'x')),
    ]);
    const decoded = codec.decode(codec.encode(bucket));

    expect(decoded instanceof EdgePostingBucket && decoded.equals(bucket)).toBe(true);
    expect(decoded instanceof EdgePostingBucket ? [decoded.entryCount, decoded.liveCount] : null).toEqual([3, 2]);
    // CBOR text cannot hold a lone surrogate: that tail is stored as big-endian UTF-16 code units.
    expect(wireOf(bucket)).toMatchObject({
      address: ['in', 'a', null, 32, [0, new Uint8Array()]],
      edges: [['b\0links', false], ['b\0tags', true], [Uint8Array.of(0xd8, 0x3d, 0, 0, 0, 0x78), true]],
    });
  });

  it('reads back a subject, a label and a tail that hold a lone surrogate, and keeps them apart from the replacement character', () => {
    const lone = new EdgePostingList({ direction: 'out', subject: 'a\udc00', label: '\ud83d' });
    const replaced = new EdgePostingList({ direction: 'out', subject: 'a\ufffd', label: '\ufffd' });
    const bucket = new EdgePostingBucket(EdgePostingAddress.root(lone, LAYOUT), [listed(encodeEdgeKey('a\udc00', '\ud800', '\ud83d'))]);
    const decoded = codec.decode(codec.encode(bucket));

    expect(decoded instanceof EdgePostingBucket && decoded.equals(bucket) && decoded.address.list.equals(lone)).toBe(true);
    expect(decoded.key().equals(bucket.key())).toBe(true);
    expect(decoded.key().equals(EdgePostingAddress.root(replaced, LAYOUT).key())).toBe(false);
    expect(wireOf(bucket)).toEqual({
      kind: 'edge-posting-bucket', address: ['out', Uint8Array.of(0, 0x61, 0xdc, 0), Uint8Array.of(0xd8, 0x3d), 32, [0, new Uint8Array()]],
      edges: [[Uint8Array.of(0xd8, 0), true]],
    });
  });

  it('rejects code units that are odd in length or that text can hold', () => {
    expect(() => codec.decode(storedBucket([[Uint8Array.of(0xd8, 0, 0x62), true]])))
      .toThrow(expect.objectContaining({ ...bad, message: 'Edge posting text has a noncanonical code unit form' }));
    expect(() => codec.decode(storedBucket([[Uint8Array.of(0, 0x62), true]])))
      .toThrow(expect.objectContaining({ ...bad, message: 'Edge posting text has a noncanonical code unit form' }));
    expect(() => codec.decode(storedBucket([['b', true]], ['out', Uint8Array.of(0, 0x61), 'links', 32, [0, new Uint8Array()]])))
      .toThrow(expect.objectContaining({ ...bad, message: 'Edge posting text has a noncanonical code unit form' }));
  });

  it('round-trips a bucket below a fork: its packed prefix is the route of its edges', () => {
    const edgeKey = encodeEdgeKey('a', 'b', 'links');
    const path = EdgePostingRoute.of(OUT_LINKS, edgeKey).digits.slice(0, 6);
    const bucket = new EdgePostingBucket(EdgePostingAddress.root(OUT_LINKS, LAYOUT).at(path), [listed(edgeKey)]);
    const decoded = codec.decode(codec.encode(bucket));

    expect(decoded instanceof EdgePostingBucket && decoded.address.path).toBe(path);
    expect(decoded.key().equals(bucket.key())).toBe(true);
    expect(wireOf(bucket)).toMatchObject({ address: ['out', 'a', 'links', 32, [6, expect.any(Uint8Array)]] });
  });

  it('round-trips a compressed fork with the edge counts and the live counts of its four slots', () => {
    const branch = new EdgePostingBranch({ address: EdgePostingAddress.root(OUT_LINKS, LAYOUT), prefix: '201', entries: [0, 2, 0, 40], live: [0, 0, 0, 39] });
    const decoded = codec.decode(codec.encode(branch));

    expect(decoded).toBeInstanceOf(EdgePostingBranch);
    expect(decoded instanceof EdgePostingBranch ? {
      fork: decoded.fork.path, entries: decoded.entries, live: decoded.live, digits: decoded.digits(), totals: [decoded.entryCount, decoded.liveCount],
    } : null).toEqual({ fork: '201', entries: [0, 2, 0, 40], live: [0, 0, 0, 39], digits: [1, 3], totals: [42, 39] });
    expect(decoded.key().equals(branch.key())).toBe(true);
    expect(wireOf(branch)).toEqual({
      kind: 'edge-posting-branch', address: ['out', 'a', 'links', 32, [0, new Uint8Array()]], fork: [3, Uint8Array.of(0x84)], edges: [0, 2, 0, 40], live: [0, 0, 0, 39],
    });
  });

  it('gives a fork below a fork the suffix of its prefix, not the whole route', () => {
    const address = EdgePostingAddress.root(OUT_LINKS, LAYOUT).at('2013');
    const branch = new EdgePostingBranch({ address, prefix: '201312', entries: [1, 1, 0, 0], live: [1, 1, 0, 0] });
    const decoded = codec.decode(codec.encode(branch));

    expect(decoded instanceof EdgePostingBranch && decoded.fork.path).toBe('201312');
    expect(wireOf(branch)).toMatchObject({ address: ['out', 'a', 'links', 32, [4, Uint8Array.of(0x87)]], fork: [2, Uint8Array.of(0x60)] });
  });

  it('reads back a bucket that holds exactly its capacity of edges', () => {
    const full = new EdgePostingBucket(EdgePostingAddress.root(OUT_LINKS, LAYOUT), Array.from(
      { length: LAYOUT.bucketCapacity }, (_entry, index) => listed(encodeEdgeKey('a', `t${String(index).padStart(2, '0')}`, 'links'), index % 2 === 0),
    ));
    const decoded = codec.decode(codec.encode(full));

    expect(full.entries).toHaveLength(32);
    expect(decoded instanceof EdgePostingBucket && decoded.equals(full)).toBe(true);
  });

  it('rejects an excess bucket before it decodes the entries', () => {
    const excess = Array.from({ length: 33 }, () => [0, 'not an entry']);
    expect(() => codec.decode(storedBucket(excess))).toThrow(expect.objectContaining({ ...bad, message: expect.stringContaining('bucket capacity') }));
    expect(() => codec.decode(storedBucket(0))).toThrow(expect.objectContaining({ ...bad, message: expect.stringContaining('bucket capacity') }));
  });

  it('rejects an invalid entry tuple, an empty bucket, entries out of order and a repeated edge', () => {
    expect(() => codec.decode(storedBucket([['b']]))).toThrow(expect.objectContaining({ ...bad, message: 'Edge posting bucket has an invalid entry tuple' }));
    expect(() => codec.decode(storedBucket([['b', 1]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['c', true], ['b', true]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['b', true], ['b', false]]))).toThrow(expect.objectContaining(bad));
  });

  it('rejects a tail that does not name an edge of the list', () => {
    // A one-label list stores the other node only; an every-label list stores exactly node, separator, label.
    expect(() => codec.decode(storedBucket([['b\0links', true]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['', true]]))).toThrow(expect.objectContaining(bad));
    for (const tail of ['b', 'b\0', '\0links', 'b\0links\0x']) {
      expect(() => codec.decode(storedBucket([[tail, true]], rootAddress(['in', 'a', null])))).toThrow(expect.objectContaining(bad));
    }
  });

  it('rejects an entry that its bucket prefix does not route', () => {
    const route = EdgePostingRoute.of(OUT_LINKS, encodeEdgeKey('a', 'b', 'links'));
    const other = route.startsWith('0') ? '1' : '0';
    expect(() => codec.decode(storedBucket([['b', true]], rootAddress(['out', 'a', 'links'], [1, Uint8Array.of(Number.parseInt(`${other}000`, 4))]))))
      .toThrow(expect.objectContaining(bad));
  });

  it('rejects an invalid list, capacity or packed prefix in an address', () => {
    expect(() => codec.decode(storedBucket([['b', true]], ['out', '', 'links', 32, [0, new Uint8Array()]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['b', true]], ['out', 'a', '', 32, [0, new Uint8Array()]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['b', true]], ['out', 'a', 'links', 0, [0, new Uint8Array()]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['b', true]], ['out', 'a', 'links', 32, [3, new Uint8Array()]])))
      .toThrow(expect.objectContaining({ ...bad, message: 'Edge posting prefix has an invalid packed length' }));
    expect(() => codec.decode(storedBucket([['b', true]], ['out', 'a', 'links', 32, [1, Uint8Array.of(0x01)]])))
      .toThrow(expect.objectContaining({ ...bad, message: 'Edge posting prefix has nonzero padding' }));
  });

  it('rejects a fork with one occupied slot, more live edges than edges, or a damaged fork prefix', () => {
    expect(() => codec.decode(storedBranch({ edges: [3, 0, 0, 0], live: [1, 0, 0, 0] }))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBranch({ edges: [1, 2, 0, 0], live: [2, 0, 0, 0] }))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBranch({ fork: [3, new Uint8Array()] }))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBranch({ fork: [1, Uint8Array.of(0x01)] }))).toThrow(expect.objectContaining(bad));
  });

  it('does not read a record of another shape as an edge posting record', () => {
    // Five slots, a direction that is neither `out` nor `in`, and an unknown kind: no posting shape matches.
    expect(() => codec.decode(storedBranch({ edges: [1, 1, 0, 0, 1] }))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(storedBucket([['b', true]], ['both', 'a', 'links', 32, [0, new Uint8Array()]]))).toThrow(expect.objectContaining(bad));
    expect(() => codec.decode(cbor.encode({ kind: 'edge-posting-leaf', address: rootAddress(['out', 'a', 'links']), edges: [['b', true]] })))
      .toThrow(expect.objectContaining(bad));
  });
});
