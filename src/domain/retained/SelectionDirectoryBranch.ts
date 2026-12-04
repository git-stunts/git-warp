import ConeRecordError from '../errors/ConeRecordError.ts';
import ConeRecordKey, { type ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import { SELECTION_DIRECTORY_FANOUT, SELECTION_DIRECTORY_MAX_DEPTH } from './SelectionDirectoryLayout.ts';
import SelectionIndex from './SelectionIndex.ts';

const DOT_SETS: ReadonlySet<string> = new Set(['node', 'edge']);
const PATH_PATTERN = /^[0-9a-f]*$/u;
const HEX = '0123456789abcdef';

/** Constructor fields of a selection directory branch. */
export type SelectionDirectoryBranchFields = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  /** The hex route prefix of the branch; shorter than a route. */
  readonly path: string;
  /** Bit `d` is set when child digit `d` holds at least one entry; at least one bit. */
  readonly children: number;
};

/**
 * SPIKE #1344: an interior node of the recursively bounded selection
 * directory: the digits under its path that hold entries. Its children are
 * the nodes at `path + digit`. A branch replaces a bucket that passed the
 * capacity, under the same key, and never turns back into one.
 */
export default class SelectionDirectoryBranch {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  readonly path: string;
  readonly children: number;

  constructor(fields: SelectionDirectoryBranchFields) {
    if (!validAddress(fields) || !validPath(fields.path) || !validChildren(fields.children)) {
      throw new ConeRecordError('A selection directory branch needs a selection index, an OR-Set it holds, a hex path and a nonempty child mask', {
        context: { index: String(fields.index), set: String(fields.set), path: String(fields.path), children: String(fields.children) },
      });
    }
    this.index = fields.index;
    this.set = fields.set;
    this.path = fields.path;
    this.children = fields.children;
    Object.freeze(this);
  }

  /** True when child digit `digit` (a hex character) holds entries. */
  has(digit: string): boolean {
    return ((this.children >> HEX.indexOf(digit)) & 1) === 1;
  }

  /** The paths of the children, in digit order. */
  childPaths(): readonly string[] {
    return [...HEX].filter((digit) => this.has(digit)).map((digit) => `${this.path}${digit}`);
  }

  /** This branch with `digits` listed as well. */
  withChildren(digits: Iterable<string>): SelectionDirectoryBranch {
    let { children } = this;
    for (const digit of digits) {
      children |= 1 << HEX.indexOf(digit);
    }
    return new SelectionDirectoryBranch({ index: this.index, set: this.set, path: this.path, children });
  }

  /** The mask of `digits`. */
  static maskOf(digits: Iterable<string>): number {
    let children = 0;
    for (const digit of digits) {
      children |= 1 << HEX.indexOf(digit);
    }
    return children;
  }

  key(): ConeRecordKey {
    return ConeRecordKey.forSelectionDirectoryNode({ index: this.index, set: this.set }, this.path);
  }

  equals(other: SelectionDirectoryBranch): boolean {
    return other.index.equals(this.index) && other.set === this.set && other.path === this.path && other.children === this.children;
  }
}

function validAddress(fields: SelectionDirectoryBranchFields): boolean {
  return fields.index instanceof SelectionIndex && DOT_SETS.has(fields.set) && fields.index.holds(fields.set);
}

function validPath(path: string): boolean {
  return typeof path === 'string' && path.length < SELECTION_DIRECTORY_MAX_DEPTH && PATH_PATTERN.test(path);
}

function validChildren(children: number): boolean {
  return Number.isSafeInteger(children) && children >= 1 && children < 2 ** SELECTION_DIRECTORY_FANOUT;
}
