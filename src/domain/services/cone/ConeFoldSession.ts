import SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type PatchEntry from '../../artifacts/PatchEntry.ts';
import type { EventId } from '../../utils/EventId.ts';
import MintId from '../../crdt/MintId.ts';
import type ConeFrontier from './ConeFrontier.ts';
import type { ConeRecord } from './ConeRecord.ts';
import type ConeRecordKey from './ConeRecordKey.ts';
import type ConeRecordOverBound from './ConeRecordOverBound.ts';
import ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type ConeRoot from './ConeRoot.ts';
import ConeRecoveryObstruction from './ConeRecoveryObstruction.ts';
import SelectionGeometry from '../../retained/SelectionGeometry.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';

/** Staged records a session holds before writing them through to the trie. */
export const CONE_SESSION_FLUSH_RECORDS = 4096;

/**
 * A run of folds over one record trie.
 *
 * Reads go to records already read or staged in this session first and to
 * the store only for the rest, so a record touched by many patches of one
 * ingest is read once. Staged records are written in one trie update; a
 * session that holds `flushRecords` staged records writes them through at
 * once, so it never holds more however long the run of patches is.
 */
export default class ConeFoldSession {
  readonly selection: SelectionGeometry;
  readonly directory: SelectionDirectoryLayout;
  readonly admission: ReferenceAdmissionPolicy;
  readonly #store: ConeRecordStorePort;
  readonly #flushRecords: number;
  readonly #known = new Map<string, ConeRecord | null>();
  readonly #staged = new Map<string, ConeRecord>();
  readonly #laneClocks: ReadonlyMap<string, number>;
  readonly #source: { readonly feed: ConePatchFeedPort; readonly lane: string } | null;
  #root: ConeRoot;

  constructor(options: {
    readonly store: ConeRecordStorePort;
    readonly root: ConeRoot;
    readonly flushRecords?: number;
    /** The frontier the folded basis started from; its lane chains are what strand patches were written on. */
    readonly from?: ConeFrontier;
    /** Absent for source-free folds; a needed recovery then returns an obstruction. */
    readonly source?: { readonly feed: ConePatchFeedPort; readonly lane: string };
    /** How selection chunks and blocks cut ordinal segments (#816); the record trie stores only version 1. */
    readonly selection?: SelectionGeometry;
    readonly directory?: SelectionDirectoryLayout;
    /** Owned-reference admission each fold runs before it reads records (#819, F-8); the production policy when absent. */
    readonly admission?: ReferenceAdmissionPolicy;
  }) {
    this.selection = selectionGeometry(options.selection);
    this.directory = directoryLayout(options.directory);
    this.admission = admissionPolicy(options.admission);
    this.#store = options.store;
    this.#root = options.root;
    this.#source = options.source === undefined ? null : Object.freeze({ ...options.source });
    this.#flushRecords = options.flushRecords ?? CONE_SESSION_FLUSH_RECORDS;
    this.#laneClocks = new Map((options.from?.entries() ?? [])
      .filter(([writerId]) => MintId.decode(writerId).strandId === null)
      .map(([writerId, position]) => [writerId, position.lamport]));
  }

  /** Reads only the identified patch, or refuses when this session has no recovery capability. */
  async patchAt(event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    return this.#source === null ? new ConeRecoveryObstruction(event, 'source-required')
      : await this.#source.feed.patchAt(this.#source.lane, event);
  }

  /**
   * What a patch of `writerId` observed without recording it (#1039): a
   * strand chain's patch was written on the strand's pinned base, whose lane
   * chains are the lane chains this session's basis started from; a lane
   * chain's patch observed only what it recorded.
   */
  implicitObservation(writerId: string): ReadonlyMap<string, number> {
    return MintId.decode(writerId).strandId === null ? new Map() : new Map(this.#laneClocks);
  }

  /** The records at `keys`, as this session currently sees them. */
  async read(keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const missing = keys.filter((key) => !this.#known.has(key.toString()));
    if (missing.length > 0) {
      const loaded = await this.#store.readRecords(this.#root, missing);
      for (const key of missing) {
        this.#known.set(key.toString(), loaded.get(key));
      }
    }
    return new ConeRecordSnapshot(keys.flatMap((key) => {
      const record = this.#known.get(key.toString()) ?? null;
      return record === null ? [] : [record];
    }));
  }

  /** Why the store's reader would refuse `record`, or null when it reads back (#1292 F-1). */
  overBound(record: ConeRecord): ConeRecordOverBound | null {
    return this.#store.recordOverBound(record);
  }

  /**
   * Stages changed records; later reads in this session see them. The
   * session writes its staged records through as soon as it holds
   * `flushRecords`, also between two records of one patch, so it never holds
   * more (#816). Nothing is published before the basis is, so a patch whose
   * records span two writes is still folded as one.
   */
  async stage(records: readonly ConeRecord[]): Promise<void> {
    for (const record of records) {
      const key = record.key().toString();
      this.#known.set(key, record);
      this.#staged.set(key, record);
      if (this.#staged.size >= this.#flushRecords) {
        await this.#flush();
      }
    }
  }

  /** Writes every staged record and returns the resulting root. */
  async commit(): Promise<ConeRoot> {
    await this.#flush();
    return this.#root;
  }

  async #flush(): Promise<void> {
    if (this.#staged.size === 0) {
      return;
    }
    this.#root = await this.#store.writeRecords(this.#root, [...this.#staged.values()]);
    this.#staged.clear();
    this.#known.clear();
  }
}

/** The owned-reference admission a session folds with: the production policy unless one is injected. */
function admissionPolicy(admission: ReferenceAdmissionPolicy | undefined): ReferenceAdmissionPolicy {
  return admission ?? ReferenceAdmissionPolicy.CURRENT;
}

/** The selection geometry a session folds with: the stored version 1 unless a test asks for another. */
function selectionGeometry(geometry: SelectionGeometry | undefined): SelectionGeometry {
  return geometry ?? SelectionGeometry.chunks();
}

function directoryLayout(layout: SelectionDirectoryLayout | undefined): SelectionDirectoryLayout {
  return layout ?? SelectionDirectoryLayout.CURRENT;
}
