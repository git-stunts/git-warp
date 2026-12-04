import ConeRecordError from '../errors/ConeRecordError.ts';
import ConeRecordKey, { type ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import SelectionDirectoryEntry from './SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout, { SELECTION_DIRECTORY_MAX_DEPTH } from './SelectionDirectoryLayout.ts';
import SelectionIndex from './SelectionIndex.ts';

const DOT_SETS: ReadonlySet<string> = new Set(['node', 'edge']);
const PATH_PATTERN = /^[0-9a-f]*$/u;

/** Constructor fields of a selection directory bucket. */
export type SelectionDirectoryBucketFields = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  /** The hex route prefix the bucket holds. */
  readonly path: string;
  /** The entries whose routes start with `path`, strictly ascending by chunk, at least one. */
  readonly entries: readonly SelectionDirectoryEntry[];
};

/**
 * SPIKE #1344: a leaf of the recursively bounded selection directory. It
 * lists every entry whose chunk route starts with its path. The writer keeps
 * it at most at the layout's bucket capacity; the reader refuses an entry of
 * another path.
 */
export default class SelectionDirectoryBucket {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  readonly path: string;
  readonly #entries: readonly SelectionDirectoryEntry[];

  constructor(fields: SelectionDirectoryBucketFields) {
    if (!(fields.index instanceof SelectionIndex) || !DOT_SETS.has(fields.set) || !fields.index.holds(fields.set) || !validPath(fields.path)) {
      throw new ConeRecordError('A selection directory bucket needs a selection index, an OR-Set it holds and a hex path', {
        context: { index: String(fields.index), set: String(fields.set), path: String(fields.path) },
      });
    }
    this.index = fields.index;
    this.set = fields.set;
    this.path = fields.path;
    this.#entries = Object.freeze(requireEntries(fields));
    Object.freeze(this);
  }

  get entries(): readonly SelectionDirectoryEntry[] {
    return this.#entries;
  }

  key(): ConeRecordKey {
    return ConeRecordKey.forSelectionDirectoryNode({ index: this.index, set: this.set }, this.path);
  }

  equals(other: SelectionDirectoryBucket): boolean {
    return other.index.equals(this.index) && other.set === this.set && other.path === this.path
      && other.#entries.length === this.#entries.length && other.#entries.every((entry, position) => this.#entries[position]?.equals(entry) === true);
  }
}

function validPath(path: string): boolean {
  return typeof path === 'string' && path.length <= SELECTION_DIRECTORY_MAX_DEPTH && PATH_PATTERN.test(path);
}

function requireEntries(fields: SelectionDirectoryBucketFields): readonly SelectionDirectoryEntry[] {
  const { entries, set, path } = fields;
  if (!(entries instanceof Array) || entries.length === 0) {
    throw new ConeRecordError('A selection directory bucket lists at least one entry', { context: { set, path } });
  }
  entries.reduce<SelectionDirectoryEntry | null>((previous, entry) => requireNextEntry(entry, previous, { set, path }), null);
  return [...entries];
}

function ascends(entry: SelectionDirectoryEntry, previous: SelectionDirectoryEntry | null, set: ConeDotSet): boolean {
  return entry instanceof SelectionDirectoryEntry && entry.chunk.segment.kind === set && (previous === null || previous.chunk.compare(entry.chunk) < 0);
}

function requireNextEntry(
  entry: SelectionDirectoryEntry, previous: SelectionDirectoryEntry | null, place: { readonly set: ConeDotSet; readonly path: string },
): SelectionDirectoryEntry {
  if (!ascends(entry, previous, place.set)) {
    throw new ConeRecordError('Selection directory bucket entries must be chunks of its OR-Set in strictly ascending order', { context: { ...place } });
  }
  if (!SelectionDirectoryLayout.routeOf(entry.chunk).startsWith(place.path)) {
    throw new ConeRecordError('Selection directory bucket lists an entry of another path', { code: 'E_CONE_RECORD_CORRUPT', context: { ...place, chunk: entry.chunk.toString() } });
  }
  return entry;
}
