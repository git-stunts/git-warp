import ConeRecordError from '../errors/ConeRecordError.ts';
import EdgePostingAddress from './EdgePostingAddress.ts';
import { POSTING_RADIX } from './EdgePostingRoute.ts';

/** Constructor fields of an edge posting branch. */
export type EdgePostingBranchFields = {
  readonly address: EdgePostingAddress;
  /** The route prefix every edge below the branch shares; it starts with the address path. */
  readonly prefix: string;
  /** How many edges each child slot names. A nonzero slot names a node. */
  readonly entries: readonly number[];
  /** How many of those edges are alive, by child slot. */
  readonly live: readonly number[];
};

/**
 * A fork of an edge posting list (#1437): the edge counts and live edge
 * counts of the child slots at the longest route prefix that its edges
 * share. A reader skips a slot with no live edge without opening it.
 */
export default class EdgePostingBranch {
  readonly address: EdgePostingAddress;
  readonly fork: EdgePostingAddress;
  readonly entries: readonly number[];
  readonly live: readonly number[];
  readonly entryCount: number;
  readonly liveCount: number;

  constructor(fields: EdgePostingBranchFields) {
    const { address, prefix, entries, live } = fields;
    if (!(address instanceof EdgePostingAddress) || typeof prefix !== 'string' || !prefix.startsWith(address.path)
      || !validCounts(entries, live)) {
      throw new ConeRecordError('Edge posting branch has an invalid fork or invalid counts', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.address = address;
    this.fork = address.at(prefix);
    this.entries = Object.freeze([...entries]);
    this.live = Object.freeze([...live]);
    this.entryCount = total(entries);
    this.liveCount = total(live);
    Object.freeze(this);
  }

  key(): ReturnType<EdgePostingAddress['key']> {
    return this.address.key();
  }

  has(digit: number): boolean {
    return this.entriesAt(digit) > 0;
  }

  entriesAt(digit: number): number {
    return this.entries[digit] ?? 0;
  }

  liveAt(digit: number): number {
    return this.live[digit] ?? 0;
  }

  /** The digits of the occupied child slots, in route order. */
  digits(): number[] {
    return Array.from({ length: POSTING_RADIX }, (_digit, digit) => digit).filter((digit) => this.has(digit));
  }
}

function validCounts(entries: readonly number[], live: readonly number[]): boolean {
  return isSlots(entries) && isSlots(live) && Number.isSafeInteger(total(entries))
    && entries.every((count, digit) => Number(live[digit]) <= count)
    && entries.filter((count) => count > 0).length >= 2;
}

function isSlots(counts: readonly number[]): boolean {
  return Array.isArray(counts) && counts.length === POSTING_RADIX && counts.every(isCount);
}

function isCount(value: number | undefined): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function total(counts: readonly number[]): number {
  return counts.reduce((sum, count) => sum + count, 0);
}
