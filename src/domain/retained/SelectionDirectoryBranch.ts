import ConeRecordError from '../errors/ConeRecordError.ts';
import SelectionDirectoryAddress from './SelectionDirectoryAddress.ts';
import SelectionDirectoryRoute, { DIRECTORY_RADIX } from './SelectionDirectoryRoute.ts';

/** The chunk counts of the child slots at one prefix. A nonzero slot names a node. */
export default class SelectionDirectoryBranch {
  readonly address: SelectionDirectoryAddress;
  readonly fork: SelectionDirectoryAddress;
  readonly counts: readonly number[];
  readonly chunkCount: number;

  constructor(address: SelectionDirectoryAddress, prefix: string, counts: readonly number[]) {
    const chunkCount = counts.reduce((total, count) => total + count, 0);
    if (!(address instanceof SelectionDirectoryAddress) || !prefix.startsWith(address.path)
      || prefix.length >= SelectionDirectoryRoute.maxDepth(address.order)
      || !validCounts(counts, chunkCount)) {
      throw new ConeRecordError('Selection directory branch is outside the permitted depth or fan-out', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.address = address;
    this.fork = address.at(prefix);
    this.counts = Object.freeze([...counts]);
    this.chunkCount = chunkCount;
    Object.freeze(this);
  }

  key(): ReturnType<SelectionDirectoryAddress['key']> {
    return this.address.key();
  }

  has(digit: number): boolean {
    return this.countAt(digit) > 0;
  }

  countAt(digit: number): number {
    return this.counts[digit] ?? 0;
  }

  countFor(child: SelectionDirectoryAddress): number {
    return this.countAt(Number(child.path.at(-1)));
  }

  children(): SelectionDirectoryAddress[] {
    return Array.from({ length: DIRECTORY_RADIX }, (_digit, digit) => digit)
      .filter((digit) => this.has(digit)).map((digit) => this.fork.child(digit));
  }
}

function validCounts(counts: readonly number[], total: number): boolean {
  return counts.length === DIRECTORY_RADIX && Number.isSafeInteger(total)
    && Array.from(counts).every((count) => Number.isSafeInteger(count) && count >= 0)
    && counts.filter((count) => count > 0).length >= 2;
}
