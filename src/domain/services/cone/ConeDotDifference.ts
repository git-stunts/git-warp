import { Dot } from '../../crdt/Dot.ts';

/** The dots of `dots` that `reference` does not hold. */
export function dotsAbsentFrom(dots: readonly Dot[], reference: readonly Dot[]): readonly Dot[] {
  const known = new Set(reference.map((dot) => Dot.encode(dot)));
  return dots.filter((dot) => !known.has(Dot.encode(dot)));
}
