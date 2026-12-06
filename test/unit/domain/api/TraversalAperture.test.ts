import { describe, expect, it } from 'vitest';
import EdgeLabelFilter from '../../../../src/domain/api/EdgeLabelFilter.ts';
import EdgesAroundQuestion from '../../../../src/domain/api/EdgesAroundQuestion.ts';
import PageSize from '../../../../src/domain/api/PageSize.ts';
import PagedOpticQuestion from '../../../../src/domain/api/PagedOpticQuestion.ts';
import TraversalAperture from '../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../src/domain/api/TraversalQuestion.ts';
import PageSizeError from '../../../../src/domain/errors/PageSizeError.ts';
import TraversalApertureError from '../../../../src/domain/errors/TraversalApertureError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

/** #1052, traversal rulings 2 and 4: the aperture names origin, depth, direction and labels, and binds them. */
describe('TraversalDirection', () => {
  it('names the adjacency directions each direction walks, outgoing first', () => {
    expect(TraversalDirection.OUT.walks).toEqual(['out']);
    expect(TraversalDirection.IN.walks).toEqual(['in']);
    expect(TraversalDirection.BOTH.walks).toEqual(['out', 'in']);
    expect([TraversalDirection.OUT, TraversalDirection.IN, TraversalDirection.BOTH].map((direction) => direction.name)).toEqual(['out', 'in', 'both']);
    expect(Object.isFrozen(TraversalDirection.BOTH)).toBe(true);
  });

  it('intersects to the directions both walk, or null when they share none', () => {
    expect(TraversalDirection.BOTH.intersect(TraversalDirection.IN)).toBe(TraversalDirection.IN);
    expect(TraversalDirection.OUT.intersect(TraversalDirection.BOTH)).toBe(TraversalDirection.OUT);
    expect(TraversalDirection.BOTH.intersect(TraversalDirection.BOTH)).toBe(TraversalDirection.BOTH);
    expect(TraversalDirection.OUT.intersect(TraversalDirection.IN)).toBeNull();
  });
});

describe('EdgeLabelFilter', () => {
  it('admits every label when it names none', () => {
    expect(EdgeLabelFilter.ALL.labels).toBeNull();
    expect(EdgeLabelFilter.ALL.admits('anything')).toBe(true);
  });

  it('gives equivalent label lists one canonical form: sorted, without repeats', () => {
    const filter = EdgeLabelFilter.of(['b', 'a', 'b']);

    expect(filter.labels).toEqual(['a', 'b']);
    expect(filter.equals(EdgeLabelFilter.of(['a', 'b']))).toBe(true);
    expect(filter.admits('a')).toBe(true);
    expect(filter.admits('c')).toBe(false);
    expect(Object.isFrozen(filter.labels)).toBe(true);
  });

  it('refuses an empty list, a non-list and an empty label', () => {
    expect(() => EdgeLabelFilter.of([])).toThrow(TraversalApertureError);
    // @ts-expect-error A label filter needs a list
    expect(() => EdgeLabelFilter.of('a')).toThrow(TraversalApertureError);
    expect(() => EdgeLabelFilter.of(['a', ''])).toThrow(TraversalApertureError);
  });

  it('rejects a label list with a missing entry', () => {
    const labels = new Array<string>(2);
    labels[0] = 'links';

    expect(() => EdgeLabelFilter.of(labels)).toThrow(TraversalApertureError);
  });

  it('intersects to the labels both admit', () => {
    const ab = EdgeLabelFilter.of(['a', 'b']);

    expect(EdgeLabelFilter.ALL.intersect(ab)).toBe(ab);
    expect(ab.intersect(EdgeLabelFilter.ALL)).toBe(ab);
    expect(ab.intersect(EdgeLabelFilter.of(['b', 'c'])).labels).toEqual(['b']);
    expect(ab.intersect(EdgeLabelFilter.of(['c'])).admits('a')).toBe(false);
    expect(EdgeLabelFilter.ALL.equals(EdgeLabelFilter.ALL)).toBe(true);
    expect(EdgeLabelFilter.ALL.equals(ab)).toBe(false);
    expect(ab.equals(EdgeLabelFilter.ALL)).toBe(false);
    expect(ab.equals(EdgeLabelFilter.of(['a', 'c']))).toBe(false);
  });
});

describe('TraversalAperture', () => {
  it('rejects direct construction outside the validating factory', () => {
    expect(() => { Reflect.construct(TraversalAperture, [Symbol(), { origin: 'a', maxDepth: 0 }]); })
      .toThrow('Use TraversalAperture.of to create a traversal aperture');
  });

  it('defaults to outgoing edges with every label, and freezes', () => {
    const aperture = TraversalAperture.of({ origin: 'a', maxDepth: 2 });

    expect(aperture).toMatchObject({ origin: 'a', maxDepth: 2, direction: TraversalDirection.OUT, labels: EdgeLabelFilter.ALL });
    expect(Object.isFrozen(aperture)).toBe(true);
  });

  it('allows a depth of 0, at which only the origin is reached', () => {
    expect(TraversalAperture.of({ origin: 'a', maxDepth: 0 }).maxDepth).toBe(0);
  });

  it.each([
    { why: 'a negative depth', bounds: { origin: 'a', maxDepth: -1 } },
    { why: 'an infinite depth', bounds: { origin: 'a', maxDepth: Number.POSITIVE_INFINITY } },
    { why: 'a fractional depth', bounds: { origin: 'a', maxDepth: 1.5 } },
    { why: 'an empty origin', bounds: { origin: '', maxDepth: 1 } },
  ])('refuses $why with its dedicated WarpError', ({ bounds }) => {
    expect(() => TraversalAperture.of(bounds)).toThrow(TraversalApertureError);
    expect(() => TraversalAperture.of(bounds)).toThrow(WarpError);
  });

  it('refuses a direction that is not a TraversalDirection', () => {
    // @ts-expect-error A direction is a TraversalDirection
    expect(() => TraversalAperture.of({ origin: 'a', maxDepth: 1, direction: 'out' })).toThrow(TraversalApertureError);
  });

  it('gives equivalent bounds one identity', () => {
    const first = TraversalAperture.of({ origin: 'a', maxDepth: 2, labels: ['y', 'x', 'x'] });
    const second = TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.OUT, labels: ['x', 'y'] });

    expect(first.equals(second)).toBe(true);
    expect(TraversalAperture.same(first, second)).toBe(true);
    expect(TraversalAperture.same(null, null)).toBe(true);
    expect(TraversalAperture.same(first, null)).toBe(false);
    expect(TraversalAperture.same(null, first)).toBe(false);
  });

  it.each([
    { why: 'the origin', other: { origin: 'b', maxDepth: 2 } },
    { why: 'the depth', other: { origin: 'a', maxDepth: 3 } },
    { why: 'the direction', other: { origin: 'a', maxDepth: 2, direction: TraversalDirection.BOTH } },
    { why: 'the labels', other: { origin: 'a', maxDepth: 2, labels: ['x'] } },
  ])('is a different aperture when $why differs', ({ other }) => {
    expect(TraversalAperture.of({ origin: 'a', maxDepth: 2 }).equals(TraversalAperture.of(other))).toBe(false);
  });

  it('intersects to the smaller depth, the shared directions and the shared labels', () => {
    const asked = TraversalAperture.of({ origin: 'a', maxDepth: 3, direction: TraversalDirection.BOTH, labels: ['x', 'y'] });
    const allowed = TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.IN, labels: ['y', 'z'] });

    expect(asked.intersect(allowed)?.equals(TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.IN, labels: ['y'] }))).toBe(true);
  });

  it('has no intersection with another origin or with disjoint directions', () => {
    const asked = TraversalAperture.of({ origin: 'a', maxDepth: 3 });

    expect(asked.intersect(TraversalAperture.of({ origin: 'b', maxDepth: 3 }))).toBeNull();
    expect(asked.intersect(TraversalAperture.of({ origin: 'a', maxDepth: 3, direction: TraversalDirection.IN }))).toBeNull();
  });
});

describe('TraversalQuestion', () => {
  const aperture = TraversalAperture.of({ origin: 'a', maxDepth: 2 });

  it('asks a versioned, pageable traversal of its aperture, from the origin', () => {
    const question = new TraversalQuestion(aperture);

    expect(question).toBeInstanceOf(PagedOpticQuestion);
    expect(question).toMatchObject({ name: 'node.traverse/v1', subject: 'a', aperture, pageSize: PageSize.DEFAULT });
    expect(Object.isFrozen(question)).toBe(true);
  });

  it('makes the same question with another page size', () => {
    const resized = new TraversalQuestion(aperture).withPageSize(PageSize.of(3));

    expect(resized).toBeInstanceOf(TraversalQuestion);
    expect(resized).toMatchObject({ aperture, pageSize: PageSize.of(3) });
    expect(new EdgesAroundQuestion('h').withPageSize(PageSize.of(4))).toMatchObject({ subject: 'h', pageSize: PageSize.of(4) });
  });

  it('refuses a missing aperture and a page size that is not a PageSize', () => {
    // @ts-expect-error A traversal question needs a TraversalAperture
    expect(() => new TraversalQuestion({ origin: 'a', maxDepth: 1 })).toThrow(TraversalApertureError);
    // @ts-expect-error A traversal question needs a PageSize
    expect(() => new TraversalQuestion(aperture, 5)).toThrow(PageSizeError);
  });
});

describe('the JavaScript TraversalDirection constructor', () => {
  it('refuses a direction outside the three public values', () => {
    expect(() => Reflect.construct(TraversalDirection, ['sideways', ['sideways']])).toThrow(TraversalApertureError);
  });
});
