import ConeRecordError from '../errors/ConeRecordError.ts';
import SelectionDirectoryAddress from './SelectionDirectoryAddress.ts';
import SelectionDirectoryRoute, { DIRECTORY_RADIX } from './SelectionDirectoryRoute.ts';

/** The occupied child slots at one prefix. A child bit always names a node. */
export default class SelectionDirectoryBranch {
  readonly address: SelectionDirectoryAddress;
  readonly fork: SelectionDirectoryAddress;
  readonly occupied: number;

  constructor(address: SelectionDirectoryAddress, prefix: string, occupied: number) {
    if (!(address instanceof SelectionDirectoryAddress) || !prefix.startsWith(address.path)
      || prefix.length >= SelectionDirectoryRoute.maxDepth(address.order)
      || !validForkMask(occupied)) {
      throw new ConeRecordError('Selection directory branch is outside the permitted depth or fan-out', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.address = address;
    this.fork = address.at(prefix);
    this.occupied = occupied;
    Object.freeze(this);
  }

  key(): ReturnType<SelectionDirectoryAddress['key']> {
    return this.address.key();
  }

  has(digit: number): boolean {
    return (this.occupied & (1 << digit)) !== 0;
  }

  children(): SelectionDirectoryAddress[] {
    return Array.from({ length: DIRECTORY_RADIX }, (_digit, digit) => digit)
      .filter((digit) => this.has(digit)).map((digit) => this.fork.child(digit));
  }
}

function validForkMask(occupied: number): boolean {
  return Number.isInteger(occupied) && occupied >= 1 && occupied < 2 ** DIRECTORY_RADIX && (occupied & (occupied - 1)) !== 0;
}
