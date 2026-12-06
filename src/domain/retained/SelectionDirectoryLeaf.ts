import ConeRecordError from '../errors/ConeRecordError.ts';
import ConeRecordKey, { type ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import OrdinalChunk from './OrdinalChunk.ts';
import SelectionDirectoryEntry from './SelectionDirectoryEntry.ts';
import SelectionIndex from './SelectionIndex.ts';
import SelectionLeafBoundary from './SelectionLeafBoundary.ts';

const DOT_SETS: ReadonlySet<string> = new Set(['node', 'edge']);

/** Constructor fields of a selection directory leaf. */
export type SelectionDirectoryLeafFields = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  /** The boundary chunk that ends the leaf and is its last entry; null for the tail, the leaf after the last boundary. */
  readonly end: OrdinalChunk | null;
  /** True when the directory has a root, which a leaf with an end always has. */
  readonly rooted: boolean;
  /** The entries, strictly ascending by writer, segment and chunk index. */
  readonly entries: readonly SelectionDirectoryEntry[];
};

/**
 * One leaf of the directory of a selection index and OR-Set (#1292, #1281
 * C2): a cone record of the `selection` family.
 *
 * The directory lists its entries in ascending chunk order, cut into leaves
 * after each chunk that `SelectionLeafBoundary` makes a boundary. A leaf
 * with an end holds the entries after the previous boundary up to and
 * including its end, and is keyed by that end. The tail holds the entries
 * after the last boundary and is keyed by the index and OR-Set alone. A
 * directory with any boundary also has a root that lists the ends
 * (`SelectionDirectoryRoot`), and its tail says so (`rooted`): a reader that
 * finds the tail but not the root, or the root but not the tail, has lost a
 * record. The tail of a rooted directory may list no entry; the tail of a
 * directory without a root lists at least one. Records are never removed,
 * so the entries only grow, a boundary once present stays, and a leaf
 * never disappears; a mask changes in place.
 */
export default class SelectionDirectoryLeaf {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  readonly end: OrdinalChunk | null;
  readonly rooted: boolean;
  readonly #entries: readonly SelectionDirectoryEntry[];

  constructor(fields: SelectionDirectoryLeafFields) {
    if (!validAddress(fields)) {
      throw new ConeRecordError('A selection directory leaf needs a selection index, an OR-Set it holds, a chunk end or none, and a root flag', {
        context: { index: String(fields.index), set: String(fields.set), end: String(fields.end), rooted: String(fields.rooted) },
      });
    }
    this.index = fields.index;
    this.set = fields.set;
    this.end = fields.end;
    this.rooted = fields.rooted;
    this.#entries = Object.freeze(requireEntries(fields));
    Object.freeze(this);
  }

  /** A detached copy of the listed entries, ascending. */
  get entries(): readonly SelectionDirectoryEntry[] {
    return Object.freeze([...this.#entries]);
  }

  /** True for the leaf after the last boundary. */
  isTail(): boolean {
    return this.end === null;
  }

  key(): ConeRecordKey {
    return ConeRecordKey.forSelectionDirectoryLeaf({ index: this.index, set: this.set, end: this.end });
  }

  equals(other: SelectionDirectoryLeaf): boolean {
    return other.index.equals(this.index) && other.set === this.set && other.rooted === this.rooted
      && sameEnd(other.end, this.end) && sameEntries(other.#entries, this.#entries);
  }
}

function sameEnd(left: OrdinalChunk | null, right: OrdinalChunk | null): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.equals(right);
}

function sameEntries(left: readonly SelectionDirectoryEntry[], right: readonly SelectionDirectoryEntry[]): boolean {
  return left.length === right.length && left.every((entry, position) => right[position]?.equals(entry) === true);
}

function validAddress(fields: SelectionDirectoryLeafFields): boolean {
  return fields.index instanceof SelectionIndex && DOT_SETS.has(fields.set) && fields.index.holds(fields.set) && validEnd(fields);
}

function validEnd({ end, rooted }: SelectionDirectoryLeafFields): boolean {
  return (end === null || end instanceof OrdinalChunk) && typeof rooted === 'boolean';
}

function hasBoundary(entries: readonly SelectionDirectoryEntry[]): boolean {
  return entries.some((entry) => SelectionLeafBoundary.ends(entry.chunk));
}

function requireEntries(fields: SelectionDirectoryLeafFields): readonly SelectionDirectoryEntry[] {
  const { entries, end, set } = fields;
  if (!(entries instanceof Array)) {
    throw invalid('A selection directory leaf lists its entries in an array', fields);
  }
  entries.reduce<SelectionDirectoryEntry | null>((previous, entry) => requireNextEntry(entry, previous, set), null);
  if (end === null) {
    requireTail(fields);
  } else {
    requireEnd(fields, end);
  }
  return [...entries];
}

function requireTail(fields: SelectionDirectoryLeafFields): void {
  if (fields.entries.length === 0 && !fields.rooted) {
    throw invalid('The tail of a directory without a root lists at least one entry', fields);
  }
  if (hasBoundary(fields.entries)) {
    throw invalid('The tail of a selection directory lists no boundary chunk', fields);
  }
}

function requireEnd(fields: SelectionDirectoryLeafFields, end: OrdinalChunk): void {
  if (!fields.rooted || !SelectionLeafBoundary.ends(end) || !lastIs(fields.entries, end)) {
    throw invalid('A selection directory leaf ends on a boundary chunk, its last entry, under a root', fields);
  }
  if (hasBoundary(fields.entries.slice(0, -1))) {
    throw invalid('A selection directory leaf lists no boundary chunk before its end', fields);
  }
}

function lastIs(entries: readonly SelectionDirectoryEntry[], end: OrdinalChunk): boolean {
  return entries.at(-1)?.chunk.equals(end) === true;
}

function ascends(entry: SelectionDirectoryEntry, previous: SelectionDirectoryEntry | null, set: ConeDotSet): boolean {
  return entry.chunk.segment.kind === set && (previous === null || previous.chunk.compare(entry.chunk) < 0);
}

function requireNextEntry(entry: SelectionDirectoryEntry, previous: SelectionDirectoryEntry | null, set: ConeDotSet): SelectionDirectoryEntry {
  if (!(entry instanceof SelectionDirectoryEntry)) {
    throw new ConeRecordError('Selection directory entries must be directory entries', { context: { set, chunk: typeof entry } });
  }
  if (!ascends(entry, previous, set)) {
    throw new ConeRecordError('Selection directory entries must be chunks of the leaf OR-Set in strictly ascending order', {
      context: { set, chunk: entry.chunk.toString() },
    });
  }
  return entry;
}

function invalid(message: string, { set, end }: SelectionDirectoryLeafFields): ConeRecordError {
  return new ConeRecordError(message, { context: { set, end: end === null ? 'tail' : end.toString() } });
}
