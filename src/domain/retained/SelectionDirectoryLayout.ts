import ConeRecordError from '../errors/ConeRecordError.ts';
import RouteKey, { ROUTE_KEY_BYTES } from '../orset/route/RouteKey.ts';
import { FIELD_SEPARATOR } from '../services/KeyCodec.ts';
import type OrdinalChunk from './OrdinalChunk.ts';

/** Hex digits of a directory route: one per trie level, so no path is longer. */
export const SELECTION_DIRECTORY_MAX_DEPTH = ROUTE_KEY_BYTES * 2;

/** Children a branch can list: one per hex digit. */
export const SELECTION_DIRECTORY_FANOUT = 16;

/** Entries a bucket holds before it splits, in the production layout. */
export const SELECTION_DIRECTORY_BUCKET_CAPACITY = 32;

/**
 * SPIKE #1344: the layout of a recursively bounded selection directory.
 *
 * The directory is an add-only hash trie on the BLAKE3 route of each entry's
 * chunk identity: a node at path `p` (a hex prefix of routes) is a bucket
 * while at most `bucketCapacity` entries have routes under `p`, and a branch
 * of up to 16 children otherwise. Entries are never removed, so the shape is
 * a function of the entry set, not of the fold order. Every record is
 * bounded: a bucket by the capacity, a branch by the fan-out, and the depth
 * by the route length (64 digits).
 *
 * The production layout is fixed (it is part of the record-trie layout);
 * a smaller capacity exists only so that tests can reach deep tries with a
 * few operations, through the `/testing` surface.
 */
export default class SelectionDirectoryLayout {
  static readonly #STANDARD = new SelectionDirectoryLayout({ bucketCapacity: SELECTION_DIRECTORY_BUCKET_CAPACITY });
  readonly bucketCapacity: number;

  constructor(fields: { readonly bucketCapacity: number }) {
    if (!Number.isSafeInteger(fields.bucketCapacity) || fields.bucketCapacity < 1) {
      throw new ConeRecordError('A selection directory bucket capacity is a positive integer', {
        context: { bucketCapacity: String(fields.bucketCapacity) },
      });
    }
    this.bucketCapacity = fields.bucketCapacity;
    Object.freeze(this);
  }

  /** The production layout. */
  static standard(): SelectionDirectoryLayout {
    return SelectionDirectoryLayout.#STANDARD;
  }

  /** `layout`, or the production layout when it is absent. */
  static orStandard(layout: SelectionDirectoryLayout | undefined): SelectionDirectoryLayout {
    return layout ?? SelectionDirectoryLayout.#STANDARD;
  }

  /** The route of a chunk in the directory trie: 64 hex digits. */
  static routeOf(chunk: OrdinalChunk): string {
    const identity = ['selection-directory-route', chunk.segment.kind, chunk.segment.writerId, String(chunk.segment.index), String(chunk.index)];
    return RouteKey.fromElement(identity.join(FIELD_SEPARATOR)).toHex();
  }

  equals(other: SelectionDirectoryLayout): boolean {
    return other.bucketCapacity === this.bucketCapacity;
  }
}
