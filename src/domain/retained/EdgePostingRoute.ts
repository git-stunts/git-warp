import ConeRecordError from '../errors/ConeRecordError.ts';
import type EdgePostingList from './EdgePostingList.ts';

/** The radix of an edge posting list: four child slots at every fork. */
export const POSTING_RADIX = 4;
/** Radix-4 digits of one UTF-16 code unit plus one: 17 bits fit in 18. */
const UNIT_DIGITS = 9;
const END_OF_TAIL = '0'.repeat(UNIT_DIGITS);
const DIGITS = /^[0-3]+$/u;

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
  /** The digits of the route: whole units, of which only the last is the zero unit. */
  readonly digits: string;

  constructor(digits: string) {
    if (typeof digits !== 'string' || !DIGITS.test(digits) || !isComplete(digits)) {
      throw new ConeRecordError('An edge posting route is whole units of radix-4 digits that end with the first zero unit', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.digits = digits;
    Object.freeze(this);
  }

  /** The route of `edgeKey` in `list`, which must hold it. */
  static of(list: EdgePostingList, edgeKey: string): EdgePostingRoute {
    const tail = list.tail(edgeKey);
    const units = Array.from({ length: tail.length }, (_unit, position) => unitDigits(tail.charCodeAt(position) + 1));
    return new EdgePostingRoute(units.join('') + END_OF_TAIL);
  }

  /** The digit at `depth`. A node path never reaches the end of a route, because no route is a prefix of another. */
  digitAt(depth: number): number {
    const digit = this.digits[depth];
    if (digit === undefined) {
      throw new ConeRecordError('Edge posting routes exhaust a complete route', { code: 'E_CONE_RECORD_CORRUPT', context: { depth } });
    }
    return Number(digit);
  }

  /** Whether the route passes through the node at `path`. */
  startsWith(path: string): boolean {
    return this.digits.startsWith(path);
  }


  /** The longest prefix of `path` that the route has too; both are known to agree on the first `start` digits. */
  sharedPrefix(path: string, start: number): string {
    let end = start;
    while (end < path.length && path[end] === this.digits[end]) {
      end += 1;
    }
    return path.slice(0, end);
  }

}

function isComplete(digits: string): boolean {
  if (digits.length % UNIT_DIGITS !== 0) {
    return false;
  }
  const units = Array.from({ length: digits.length / UNIT_DIGITS }, (_unit, index) => digits.slice(index * UNIT_DIGITS, (index + 1) * UNIT_DIGITS));
  return units.indexOf(END_OF_TAIL) === units.length - 1;
}

function unitDigits(value: number): string {
  return value.toString(POSTING_RADIX).padStart(UNIT_DIGITS, '0');
}
