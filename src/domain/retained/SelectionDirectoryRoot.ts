import ConeRecordError from '../errors/ConeRecordError.ts';
import ConeRecordKey, { type ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import OrdinalChunk from './OrdinalChunk.ts';
import SelectionIndex from './SelectionIndex.ts';
import SelectionLeafBoundary from './SelectionLeafBoundary.ts';

const DOT_SETS: ReadonlySet<string> = new Set(['node', 'edge']);

/** Constructor fields of a selection directory root. */
export type SelectionDirectoryRootFields = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  /** The ends of the leaves before the tail: boundary chunks, strictly ascending, at least one. */
  readonly ends: readonly OrdinalChunk[];
};

/**
 * The root of the directory of a selection index and OR-Set (#1292, #1281
 * C2): a cone record of the `selection` family that lists, in order, the
 * ends of the leaves before the tail (`SelectionDirectoryLeaf`).
 *
 * A directory has a root only when it has a boundary, so a directory that
 * fits in its tail stores one record. The root changes only when a new
 * entry is a boundary, about one new entry in 16, and it grows by one chunk
 * each time: a directory of E entries has about E / 16 ends.
 */
export default class SelectionDirectoryRoot {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  readonly ends: readonly OrdinalChunk[];

  constructor(fields: SelectionDirectoryRootFields) {
    if (!(fields.index instanceof SelectionIndex) || !DOT_SETS.has(fields.set) || !fields.index.holds(fields.set)) {
      throw new ConeRecordError('A selection directory root needs a selection index and an OR-Set it holds', {
        context: { index: String(fields.index), set: String(fields.set) },
      });
    }
    this.index = fields.index;
    this.set = fields.set;
    this.ends = Object.freeze(requireEnds(fields.ends, fields.set));
    Object.freeze(this);
  }

  key(): ConeRecordKey {
    return ConeRecordKey.forSelectionDirectoryRoot({ index: this.index, set: this.set });
  }

  /** The end of the leaf that holds `chunk`: the first end at or after it, null for the tail. */
  leafOf(chunk: OrdinalChunk): OrdinalChunk | null {
    let low = 0;
    let high = this.ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const end = this.ends[middle];
      if (end !== undefined && end.compare(chunk) < 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return this.ends[low] ?? null;
  }

  /** The keys of every leaf in order, the tail last. */
  leafKeys(): readonly ConeRecordKey[] {
    const address = { index: this.index, set: this.set };
    return Object.freeze([...this.ends, null].map((end) => ConeRecordKey.forSelectionDirectoryLeaf({ ...address, end })));
  }

  /** This root with `added` ends as well, in order; an end it lists already stays once. */
  withEnds(added: readonly OrdinalChunk[]): SelectionDirectoryRoot {
    const ends = new Map([...this.ends, ...added].map((end) => [end.toString(), end]));
    return new SelectionDirectoryRoot({ index: this.index, set: this.set, ends: [...ends.values()].sort((left, right) => left.compare(right)) });
  }

  equals(other: SelectionDirectoryRoot): boolean {
    return other.index.equals(this.index) && other.set === this.set && other.ends.length === this.ends.length
      && other.ends.every((end, position) => this.ends[position]?.equals(end) === true);
  }
}

function requireEnds(ends: readonly OrdinalChunk[], set: ConeDotSet): readonly OrdinalChunk[] {
  if (!(ends instanceof Array) || ends.length === 0) {
    throw new ConeRecordError('A selection directory root lists at least one leaf end', { context: { set } });
  }
  ends.reduce<OrdinalChunk | null>((previous, end) => requireNextEnd(end, previous, set), null);
  return [...ends];
}

function requireNextEnd(end: OrdinalChunk, previous: OrdinalChunk | null, set: ConeDotSet): OrdinalChunk {
  if (!(end instanceof OrdinalChunk)) {
    throw new ConeRecordError('Selection directory root ends must be chunks', { context: { set, end: typeof end } });
  }
  if (!nextBoundary(end, previous, set)) {
    throw new ConeRecordError('Selection directory root ends must be boundary chunks of the root OR-Set in strictly ascending order', {
      context: { set, end: end.toString() },
    });
  }
  return end;
}

function nextBoundary(end: OrdinalChunk, previous: OrdinalChunk | null, set: ConeDotSet): boolean {
  return end.segment.kind === set && SelectionLeafBoundary.ends(end) && (previous === null || previous.compare(end) < 0);
}
