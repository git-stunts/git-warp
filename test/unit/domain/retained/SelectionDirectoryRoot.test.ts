import { describe, expect, it } from 'vitest';
import RouteKey from '../../../../src/domain/orset/route/RouteKey.ts';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import type OrdinalChunk from '../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryRoot from '../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import ConeRecordKey from '../../../../src/domain/services/cone/ConeRecordKey.ts';
import { leafChunks } from '../../../helpers/selectionLeafChunks.ts';

const ENDS = leafChunks(3, 'boundary');
const INTERIOR = leafChunks(40, 'interior');
const root = (ends: readonly OrdinalChunk[]): SelectionDirectoryRoot => new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node', ends });
const strings = (chunks: readonly OrdinalChunk[]): string[] => chunks.map((chunk) => chunk.toString());

describe('SelectionDirectoryRoot (#1292)', () => {
  it('lists the ends of the leaves before the tail, ascending, under a key of the selection family', () => {
    const listed = root(ENDS);
    expect(strings(listed.ends)).toEqual(strings(ENDS));
    expect(listed.key().family).toBe('selection');
    // Oracle: a cone record route is the BLAKE3 route key of its identity parts joined with NUL.
    expect(listed.key().route).toBe(RouteKey.fromElement(['directory-root', 'live', 'node'].join('\u0000')).toHex());
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed.ends)).toBe(true);
  });

  it('names the leaf of a chunk: the first end at or after it, else the tail', () => {
    const listed = root(ENDS);
    for (const chunk of [...INTERIOR, ...ENDS]) {
      const expected = ENDS.find((end) => chunk.compare(end) <= 0) ?? null;
      expect(listed.leafOf(chunk)?.toString() ?? null, chunk.toString()).toBe(expected?.toString() ?? null);
    }
  });

  it('gives the leaf keys in order, the tail last', () => {
    const keys = root(ENDS).leafKeys().map((key) => key.toString());
    expect(keys).toEqual([
      ...ENDS.map((end) => ConeRecordKey.forSelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'node', end }).toString()),
      ConeRecordKey.forSelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'node', end: null }).toString(),
    ]);
  });

  it('adds new ends in order and keeps the ends it lists', () => {
    const [low, middle, high] = ENDS;
    if (low === undefined || middle === undefined || high === undefined) {
      throw new RangeError('three ends expected');
    }
    expect(strings(root([middle]).withEnds([high, low, middle]).ends)).toEqual(strings(ENDS));
    expect(root([middle]).withEnds([]).equals(root([middle]))).toBe(true);
  });

  it.each([
    { name: 'no end', ends: () => [] },
    { name: 'an end that is not a boundary', ends: () => [INTERIOR[0]] },
    { name: 'ends out of order', ends: () => [...ENDS].reverse() },
    { name: 'a repeated end', ends: () => [ENDS[0], ENDS[0]] },
    { name: 'an end of the other OR-Set', ends: () => leafChunks(1, 'boundary', 'edge') },
    { name: 'an end that is not a chunk', ends: () => ['w1'] },
  ])('refuses $name', ({ ends }) => {
    // @ts-expect-error -- decoded ends of any shape must reach runtime validation.
    expect(() => root(ends())).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('refuses an unknown index or OR-Set and ends that are not a list', () => {
    // @ts-expect-error -- an invalid decoded index must reach runtime validation.
    expect(() => new SelectionDirectoryRoot({ index: 'live', set: 'node', ends: ENDS })).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => new SelectionDirectoryRoot({ index: SelectionIndex.label('a'), set: 'node', ends: ENDS })).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    // @ts-expect-error -- an end list that is not an array must reach runtime validation.
    expect(() => root('w1')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('compares by index, OR-Set and ends', () => {
    expect(root(ENDS).equals(root(ENDS))).toBe(true);
    expect(root(ENDS).equals(root(ENDS.slice(0, 2)))).toBe(false);
    expect(root(ENDS).equals(root([...ENDS.slice(0, 2), ...leafChunks(4, 'boundary').slice(3)]))).toBe(false);
    const edges = new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'edge', ends: leafChunks(1, 'boundary', 'edge') });
    expect(edges.equals(root(leafChunks(1, 'boundary')))).toBe(false);
    expect(new SelectionDirectoryRoot({ index: SelectionIndex.label('a'), set: 'edge', ends: leafChunks(1, 'boundary', 'edge') }).equals(edges)).toBe(false);
  });
});
