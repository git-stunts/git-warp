import type EdgePostingList from './EdgePostingList.ts';

/** The radix of an edge posting list: four child slots at every fork. */
export const POSTING_RADIX = 4;
/** Radix-4 digits of one UTF-16 code unit plus one: 17 bits fit in 18. */
const UNIT_DIGITS = 9;
const END_OF_TAIL = '0'.repeat(UNIT_DIGITS);

/**
 * The radix-4 route of an edge in its posting list (#1437).
 *
 * The route writes every UTF-16 code unit of the edge's tail as the code
 * unit plus one, most significant digit first, and ends with a zero unit.
 * No route is a prefix of another, and two routes compare as their edge keys
 * do under `compareStrings`, so a walk in digit order reads the list in edge
 * key order.
 */
export default class EdgePostingRoute {
  /** The route of `edgeKey` in `list`, which must hold it. */
  static of(list: EdgePostingList, edgeKey: string): string {
    const tail = list.tail(edgeKey);
    const units = Array.from({ length: tail.length }, (_unit, position) => digits(tail.charCodeAt(position) + 1));
    return units.join('') + END_OF_TAIL;
  }
}

function digits(value: number): string {
  return value.toString(POSTING_RADIX).padStart(UNIT_DIGITS, '0');
}
