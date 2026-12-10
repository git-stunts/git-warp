import { describe, expect, it } from 'vitest';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import EffectiveAperture from '../../../../../src/domain/services/read/EffectiveAperture.ts';

/** #1052, traversal ruling 4: effective aperture = requested aperture ∩ authorized aperture. */
const ASKED = TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.BOTH, labels: ['x'] });

describe('EffectiveAperture', () => {
  it('evaluates the request when the authorized aperture covers it', () => {
    const wider = TraversalAperture.of({ origin: 'a', maxDepth: 5, direction: TraversalDirection.BOTH });

    const effective = new EffectiveAperture(ASKED, wider);
    expect(effective.evaluable()?.equals(ASKED)).toBe(true);
    expect(Object.isFrozen(effective)).toBe(true);
  });

  it.each([
    { why: 'a smaller depth', authorized: TraversalAperture.of({ origin: 'a', maxDepth: 1, direction: TraversalDirection.BOTH }) },
    { why: 'fewer directions', authorized: TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.OUT }) },
    { why: 'other labels', authorized: TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.BOTH, labels: ['y'] }) },
  ])('evaluates nothing when the grant authorizes $why than was asked: the read is refused, not truncated', ({ authorized }) => {
    const effective = new EffectiveAperture(ASKED, authorized);

    expect(effective.aperture).not.toBeNull();
    expect(effective.evaluable()).toBeNull();
  });

  it('is empty when the grant authorizes another origin', () => {
    const effective = new EffectiveAperture(ASKED, TraversalAperture.of({ origin: 'b', maxDepth: 2, direction: TraversalDirection.BOTH }));

    expect(effective.aperture).toBeNull();
    expect(effective.evaluable()).toBeNull();
  });
});
