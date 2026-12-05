import { describe, expect, it } from 'vitest';
import RouteKey from '../../../../src/domain/orset/route/RouteKey.ts';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import type OrdinalChunk from '../../../../src/domain/retained/OrdinalChunk.ts';
import type SelectionDirectoryEntry from '../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import SelectionLeafBoundary, { SELECTION_LEAF_TARGET } from '../../../../src/domain/retained/SelectionLeafBoundary.ts';
import { chunkOf, endsLeaf, entryOfChunk, leafChunks } from '../../../helpers/selectionLeafChunks.ts';

const [B1, B2] = leafChunks(2, 'boundary');
const INTERIOR = leafChunks(6, 'interior');
const at = (chunks: readonly OrdinalChunk[], position: number): OrdinalChunk => {
  const chunk = chunks[position];
  if (chunk === undefined) {
    throw new RangeError(`no chunk at ${String(position)}`);
  }
  return chunk;
};
const first = at(leafChunks(1, 'boundary'), 0);
const sorted = (chunks: readonly OrdinalChunk[]): OrdinalChunk[] => [...chunks].sort((left, right) => left.compare(right));
const entries = (chunks: readonly OrdinalChunk[]): SelectionDirectoryEntry[] => sorted(chunks).map((chunk) => entryOfChunk(chunk));
/** Interior chunks that sort before `end`. */
const before = (end: OrdinalChunk): OrdinalChunk[] => INTERIOR.filter((chunk) => chunk.compare(end) < 0);
const leaf = (end: OrdinalChunk | null, listed: readonly SelectionDirectoryEntry[], rooted = true): SelectionDirectoryLeaf =>
  new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'node', end, rooted, entries: listed });

describe('SelectionLeafBoundary (#1292)', () => {
  it('ends a leaf where the leading route bits of the chunk identity are zero, about one chunk in 16', () => {
    expect(SELECTION_LEAF_TARGET).toBe(16);
    const chunks = Array.from({ length: 4_096 }, (_unused, writer) => chunkOf(`w${String(writer)}`));
    expect(chunks.map((chunk) => SelectionLeafBoundary.ends(chunk))).toEqual(chunks.map((chunk) => endsLeaf(chunk)));
    const boundaries = chunks.filter((chunk) => SelectionLeafBoundary.ends(chunk)).length;
    // The expected count is 256; a binomial count leaves [192, 320] with probability below 1e-4.
    expect(boundaries).toBeGreaterThan(192);
    expect(boundaries).toBeLessThan(320);
  });

  it('reads only the chunk: its kind, writer, segment and chunk index', () => {
    const chunk = chunkOf('w1', 65_537, 'edge');
    expect(SelectionLeafBoundary.ends(chunk)).toBe(endsLeaf(chunk));
    expect(SelectionLeafBoundary.ends(chunkOf('w1', 65_538, 'edge'))).toBe(SelectionLeafBoundary.ends(chunk));
  });
});

describe('SelectionDirectoryLeaf (#1292)', () => {
  it('lists the entries up to and including its end under a key of the selection family', () => {
    const listed = leaf(B1 ?? first, entries([...before(B1 ?? first), B1 ?? first]));
    expect(listed.end?.equals(B1 ?? first)).toBe(true);
    expect(listed.entries.at(-1)?.chunk.equals(B1 ?? first)).toBe(true);
    expect(listed.key().family).toBe('selection');
    const end = B1 ?? first;
    // Oracle: a cone record route is the BLAKE3 route key of its identity parts joined with NUL.
    expect(listed.key().route).toBe(RouteKey.fromElement(['directory-leaf', 'live', 'node', end.segment.writerId, '0', '0'].join('\u0000')).toHex());
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed.entries)).toBe(true);
    expect(listed.isTail()).toBe(false);
  });

  it('keys the tail, the leaf after the last end, by its index and OR-Set only', () => {
    const tail = leaf(null, entries(INTERIOR.slice(0, 3)), false);
    expect(tail.isTail()).toBe(true);
    expect(tail.rooted).toBe(false);
    expect(tail.key().route).toBe(RouteKey.fromElement(['directory-tail', 'live', 'node'].join('\u0000')).toHex());
    const label = new SelectionDirectoryLeaf({ index: SelectionIndex.label('cites'), set: 'edge', end: null, rooted: false, entries: [entryOfChunk(chunkOf('w9', 1, 'edge'))] });
    expect(label.key().route).toBe(RouteKey.fromElement(['directory-tail', 'label', 'cites', 'edge'].join('\u0000')).toHex());
  });

  it('lists no entry only as the tail of a directory with a root', () => {
    expect(leaf(null, [], true).entries).toEqual([]);
    expect(() => leaf(null, [], false)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it.each([
    { name: 'an end that is not a boundary', make: () => leaf(at(INTERIOR, 0), entries([at(INTERIOR, 0)])) },
    { name: 'an end that is not its last entry', make: () => leaf(first, entries([at(INTERIOR, 0)])) },
    { name: 'an end without a root', make: () => leaf(first, entries([first]), false) },
    { name: 'a boundary before its end', make: () => leaf(B2 ?? first, entries([B1 ?? first, B2 ?? first])) },
    { name: 'a boundary in the tail', make: () => leaf(null, entries([first])) },
    { name: 'entries out of order', make: () => leaf(null, [...entries(INTERIOR.slice(0, 2))].reverse()) },
    { name: 'a repeated entry', make: () => leaf(null, entries([at(INTERIOR, 0), at(INTERIOR, 0)])) },
    { name: 'an entry of the other OR-Set', make: () => leaf(null, [entryOfChunk(leafChunks(1, 'interior', 'edge')[0] ?? first)]) },
  ])('refuses $name', ({ make }) => {
    expect(make).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('refuses an unknown index or OR-Set, an end that is not a chunk, and entries that are not entries', () => {
    // @ts-expect-error -- an invalid decoded index must reach runtime validation.
    expect(() => new SelectionDirectoryLeaf({ index: 'label', set: 'node', end: null, rooted: true, entries: [] })).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- an invalid decoded OR-Set must reach runtime validation.
    expect(() => new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'prop', end: null, rooted: true, entries: [] })).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- an end that is not a chunk must reach runtime validation.
    expect(() => leaf('w1', [])).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- a root flag that is not a boolean must reach runtime validation.
    expect(() => leaf(null, entries([at(INTERIOR, 0)]), 'yes')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- an entry list that is not an array must reach runtime validation.
    expect(() => leaf(null, 'w1')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- an entry that is not a SelectionDirectoryEntry must reach runtime validation.
    expect(() => leaf(null, [{}])).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('compares by index, OR-Set, end, root flag and entries, masks included', () => {
    const tail = leaf(null, entries(INTERIOR.slice(0, 2)));
    expect(tail.equals(leaf(null, entries(INTERIOR.slice(0, 2))))).toBe(true);
    expect(tail.equals(leaf(null, entries(INTERIOR.slice(0, 1))))).toBe(false);
    expect(tail.equals(leaf(null, entries(INTERIOR.slice(0, 2)), false))).toBe(false);
    expect(tail.equals(leaf(null, [...entries(INTERIOR.slice(0, 1)), entryOfChunk(sorted(INTERIOR.slice(0, 2))[1] ?? first, 3n)]))).toBe(false);
    expect(tail.equals(leaf(first, entries([...before(first), first])))).toBe(false);
    expect(leaf(first, entries([first])).equals(leaf(first, entries([first])))).toBe(true);
    const edges = new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'edge', end: null, rooted: true, entries: [] });
    expect(edges.equals(leaf(null, []))).toBe(false);
    expect(new SelectionDirectoryLeaf({ index: SelectionIndex.label('a'), set: 'edge', end: null, rooted: true, entries: [] }).equals(edges)).toBe(false);
  });
});
