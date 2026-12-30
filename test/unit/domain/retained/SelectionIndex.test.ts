import { describe, expect, it } from 'vitest';
import RouteKey from '../../../../src/domain/orset/route/RouteKey.ts';
import GraphOrdinal from '../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../src/domain/retained/OrdinalChunk.ts';
import { directoryRoots } from '../../../helpers/selectionDirectoryFixtures.ts';
import SelectionGeometry from '../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import type { ConeDirection } from '../../../../src/domain/services/cone/ConeRecordKey.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';

const V1 = SelectionGeometry.chunks();
const edge = (counter: number, writerId = 'w1'): GraphOrdinal => new GraphOrdinal({ kind: 'edge', writerId, counter });
const out = SelectionIndex.adjacency('out', 'a');

/** A value whose runtime shape contradicts its static type, as a corrupt decode would produce. */
function untyped<T>(json: string): T {
  const value: T = JSON.parse(json);
  return value;
}

describe('SelectionIndex (#816 S2)', () => {
  it('names the liveness, adjacency and label indexes by family and subject', () => {
    expect(SelectionIndex.liveness()).toBe(LIVENESS_INDEX);
    expect(LIVENESS_INDEX.parts()).toEqual(['live']);
    expect(out.parts()).toEqual(['out', 'a']);
    expect(SelectionIndex.adjacency('in', 'a').parts()).toEqual(['in', 'a']);
    expect(SelectionIndex.label('').parts()).toEqual(['label', '']);
    expect(out.toString()).toBe('out/a');
    expect(out.equals(SelectionIndex.adjacency('out', 'a'))).toBe(true);
    expect(out.equals(SelectionIndex.adjacency('in', 'a'))).toBe(false);
    expect(out.equals(SelectionIndex.adjacency('out', 'b'))).toBe(false);
    expect(Object.isFrozen(out)).toBe(true);
  });

  it('holds node ordinals only for liveness, and edge ordinals for every family', () => {
    expect(LIVENESS_INDEX.holds('node')).toBe(true);
    expect(LIVENESS_INDEX.holds('edge')).toBe(true);
    expect(out.holds('edge')).toBe(true);
    expect(out.holds('node')).toBe(false);
    expect(SelectionIndex.label('x').holds('node')).toBe(false);
  });

  it('selects an edge by the subject its family names: from, to or label; liveness selects every edge', () => {
    const ab = encodeEdgeKey('a', 'b', 'x');
    expect(out.selects(ab)).toBe(true);
    expect(out.selects(encodeEdgeKey('b', 'a', 'x'))).toBe(false);
    expect(SelectionIndex.adjacency('in', 'b').selects(ab)).toBe(true);
    expect(SelectionIndex.adjacency('in', 'a').selects(ab)).toBe(false);
    expect(SelectionIndex.label('x').selects(ab)).toBe(true);
    expect(SelectionIndex.label('y').selects(ab)).toBe(false);
    expect(LIVENESS_INDEX.selects(ab)).toBe(true);
  });

  it('refuses a direction other than out or in, an empty node id and a label that is not a string', () => {
    expect(() => SelectionIndex.adjacency(untyped<ConeDirection>('"both"'), 'a')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => SelectionIndex.adjacency('out', '')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => SelectionIndex.label(untyped<string>('7'))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
  });

  it('names the presence indexes, which hold both kinds and share one directory for each OR-Set (#1293)', () => {
    const title = SelectionIndex.property('title');
    expect(title.parts()).toEqual(['property', 'title']);
    expect(SelectionIndex.content().parts()).toEqual(['content']);
    expect(SelectionIndex.content().equals(SelectionIndex.property('_content'))).toBe(false);
    expect([title, SelectionIndex.content()].map((index) => [index.isPresence(), index.holds('node'), index.holds('edge')]))
      .toEqual([[true, true, true], [true, true, true]]);
    expect([LIVENESS_INDEX, out, SelectionIndex.label('x')].some((index) => index.isPresence())).toBe(false);
    const roots = (index: SelectionIndex, set: 'node' | 'edge'): string[] => directoryRoots({ index, set }).map((address) => address.key().toString());
    expect(roots(title, 'node')).toEqual(roots(SelectionIndex.content(), 'node'));
    expect(roots(title, 'node')).toEqual(roots(SelectionIndex.property('score'), 'node'));
    expect(roots(title, 'node')).not.toEqual(roots(title, 'edge'));
    expect(roots(title, 'edge')).not.toEqual(roots(SelectionIndex.label('title'), 'edge'));
    // The blocks stay separate: each key routes to its own record.
    const keys = [title, SelectionIndex.property('score'), SelectionIndex.property('_content'), SelectionIndex.content()]
      .map((index) => OrdinalBitmapBlock.emptyOfOrdinal(index, edge(3), V1).key().toString());
    expect(new Set(keys).size).toBe(4);
  });

  it('refuses a property index without a key, and an edge key as the subject of a presence index', () => {
    expect(() => SelectionIndex.property('')).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => SelectionIndex.property(untyped<string>('7'))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    for (const index of [SelectionIndex.property('title'), SelectionIndex.content()]) {
      expect(() => index.selects(encodeEdgeKey('a', 'b', 'x'))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    }
  });

  it('routes adjacency block and directory keys on the index parts', () => {
    const block = OrdinalBitmapBlock.emptyOfOrdinal(out, edge(3), V1);
    expect(block.key().route).toBe(RouteKey.fromElement(['block', 'out', 'a', 'edge', 'w1', '0', '0', '0'].join('\u0000')).toHex());
    expect(block.key().equals(OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.adjacency('in', 'a'), edge(3), V1).key())).toBe(false);
  });
});

describe('OrdinalBitmapBlock membership (#816 S2)', () => {
  it('adds members once, lists them as ordinals and intersects blocks over the same ordinals', () => {
    const empty = OrdinalBitmapBlock.emptyOfOrdinal(out, edge(5), V1);
    const one = empty.withOrdinal(edge(5));
    expect(one.withOrdinal(edge(5))).toBe(one);
    const two = one.withOrdinal(edge(2));
    expect(two.offsets()).toEqual([2, 5]);
    expect(two.ordinals().map((ordinal) => ordinal.counter)).toEqual([2, 5]);
    const live = OrdinalBitmapBlock.empty(LIVENESS_INDEX, empty.chunk, empty.block).withOrdinal(edge(5)).withOrdinal(edge(9));
    expect(two.sharedOrdinals(live).map((ordinal) => ordinal.counter)).toEqual([5]);
  });

  it('removes a member, keeps the block for a non-member, and refuses an ordinal outside the block', () => {
    const two = OrdinalBitmapBlock.emptyOfOrdinal(out, edge(5), V1).withOrdinal(edge(5)).withOrdinal(edge(2));
    expect(two.withoutOrdinal(edge(5)).ordinals().map((ordinal) => ordinal.counter)).toEqual([2]);
    expect(two.withoutOrdinal(edge(7))).toBe(two);
    expect(two.withoutOrdinal(edge(5)).withoutOrdinal(edge(2)).cardinality).toBe(0);
    expect(() => two.withoutOrdinal(edge(1_024 + 5))).toThrow('outside the selection block');
  });

  it('refuses an ordinal outside the block, blocks over other ordinals, and an index that holds no ordinals of the kind', () => {
    const block = OrdinalBitmapBlock.emptyOfOrdinal(out, edge(5), V1);
    expect(() => block.withOrdinal(edge(5, 'w2'))).toThrow('outside the selection block');
    expect(() => block.withOrdinal(edge(1_024 + 5))).toThrow('outside the selection block');
    const other = OrdinalBitmapBlock.emptyOfOrdinal(LIVENESS_INDEX, edge(1_024 + 5), V1);
    expect(() => block.sharedOrdinals(other)).toThrow('same ordinals');
    const nodeChunk = OrdinalChunk.of(new GraphOrdinal({ kind: 'node', writerId: 'w1', counter: 5 }), V1);
    expect(() => OrdinalBitmapBlock.empty(out, nodeChunk, 0)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    expect(() => directoryRoots({ index: out, set: 'node' }))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
  });
});
