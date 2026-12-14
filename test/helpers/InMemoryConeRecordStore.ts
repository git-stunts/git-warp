import ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import type ConeBasisHead from '../../src/domain/services/cone/ConeBasisHead.ts';
import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import StoredConeBasis from '../../src/domain/services/cone/StoredConeBasis.ts';
import ConeRecordStorePort, { type ConeRecordWalk, type ConeWitnessFamily } from '../../src/ports/ConeRecordStorePort.ts';
import type ConeRecordOverBound from '../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import RetainedGraphError from '../../src/domain/errors/RetainedGraphError.ts';

const RECORD_CODEC = new ConeRecordCborCodec(new CborCodec());

/** The record layout marker of the in-memory store. */
export const IN_MEMORY_CONE_LAYOUT = 'in-memory cone record trie\n';

/**
 * Immutable in-memory cone record trie for tests: every write yields a new
 * root that shares nothing mutable with the old one, and the basis head is
 * published by compare-and-swap. Counters let tests assert boundedness.
 */
export default class InMemoryConeRecordStore extends ConeRecordStorePort {
  readonly #roots = new Map<string, ReadonlyMap<string, ConeRecord>>();
  readonly #heads = new Map<string, StoredConeBasis>();
  readonly #history = new Map<string, StoredConeBasis>();
  readonly #retained = new Map<string, StoredConeBasis[]>();
  readonly #laneRevisions = new Map<string, Set<string>>();
  #revisions = 0;
  recordReads = 0;
  recordWrites = 0;
  /** Called before a publication compares the head, so tests can race it. */
  beforePublish: ((head: ConeBasisHead) => Promise<void>) | null = null;

  override pinReadRoot(root: ConeRoot): Promise<() => Promise<void>> {
    if (!this.#roots.has(root.revision())) { throw new Error('Missing in-memory records tree'); }
    // This store owns immutable roots for its entire lifetime.
    return Promise.resolve(() => Promise.resolve());
  }

  override recordLayout(): string {
    return IN_MEMORY_CONE_LAYOUT;
  }

  override async *walkFamily(root: ConeRoot, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    for (const record of this.#records(root).values()) {
      if (record.key().family !== family) { continue; }
      if (!charge()) { return 'exhausted'; }
      this.recordReads++;
      yield record;
    }
    return 'complete';
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const records = this.#records(root);
    this.recordReads += keys.length;
    return new ConeRecordSnapshot(keys.flatMap((key) => {
      const record = records.get(key.toString());
      return record === undefined ? [] : [record];
    }));
  }

  /**
   * The Git store's check: the CBOR encoding of the record against the
   * decode bound it is read under. This store also holds selection records
   * of geometries that the CBOR layout cannot encode; those have no bound.
   */
  override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
    try {
      return RECORD_CODEC.overBound(record);
    } catch (error) {
      if (error instanceof RetainedGraphError && error.code === 'E_RETAINED_GEOMETRY_UNSUPPORTED') {
        return null;
      }
      throw error;
    }
  }

  override async writeRecords(root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    const next = new Map(this.#records(root));
    for (const record of records) {
      next.set(record.key().toString(), record);
    }
    this.recordWrites += records.length;
    return this.#root(next);
  }

  override async readBasis(head: ConeBasisHead): Promise<StoredConeBasis | null> {
    return this.#heads.get(head.ref()) ?? null;
  }

  override async readBasisAt(_head: ConeBasisHead, revision: string): Promise<StoredConeBasis> {
    const stored = this.#history.get(revision);
    if (stored === undefined) {
      throw new Error('No in-memory cone basis at the requested revision');
    }
    return stored;
  }

  override async storeBasis(basis: ConeBasis): Promise<StoredConeBasis> {
    return this.#storeBasis(basis);
  }

  #storeBasis(basis: ConeBasis): StoredConeBasis {
    const stored = new StoredConeBasis(basis, this.#nextRevision());
    this.#history.set(stored.revision, stored);
    return stored;
  }

  override async publishBasis(head: ConeBasisHead, basis: ConeBasis, expected: StoredConeBasis | null): Promise<StoredConeBasis | null> {
    if (this.beforePublish !== null) {
      await this.beforePublish(head);
    }
    const current = this.#heads.get(head.ref()) ?? null;
    if (current !== expected) {
      return null;
    }
    const stored = this.#storeBasis(basis);
    this.#heads.set(head.ref(), stored);
    this.recordLaneRevision(head.lane, stored.revision);
    return stored;
  }

  override async retainBasis(lane: string, stored: StoredConeBasis): Promise<void> {
    const retained = this.#retained.get(lane) ?? [];
    if (!retained.includes(stored)) {
      retained.push(stored);
    }
    this.#retained.set(lane, retained);
    this.recordLaneRevision(lane, stored.revision);
  }

  override async readRetainedBases(lane: string): Promise<readonly StoredConeBasis[]> {
    return [...(this.#retained.get(lane) ?? [])];
  }

  override async dropBasis(head: ConeBasisHead): Promise<void> {
    this.#heads.delete(head.ref());
  }

  /** Records a basis revision as proven to belong to `lane` (published, retained, or anchored). */
  recordLaneRevision(lane: string, revision: string): void {
    let revisions = this.#laneRevisions.get(lane);
    if (revisions === undefined) {
      revisions = new Set<string>();
      this.#laneRevisions.set(lane, revisions);
    }
    revisions.add(revision);
  }

  /** True iff `revision` was published, retained, or anchored under `lane`. */
  hasLaneRevision(lane: string, revision: string): boolean {
    return this.#laneRevisions.get(lane)?.has(revision) ?? false;
  }

  /** The bases retained for `lane`, in capture order. */
  retained(lane: string): readonly StoredConeBasis[] {
    return this.#retained.get(lane) ?? [];
  }

  /** Every record under `root`, for whole-trie assertions in tests. */
  allRecords(root: ConeRoot): readonly ConeRecord[] {
    return [...this.#records(root).values()];
  }

  /**
   * An isolated copy for reuse of a seed store: it reads every root and head
   * of this store, and later writes, publications and counters of either store
   * stay out of the other. Root record maps are never changed after a write,
   * so the copy shares them.
   */
  fork(): InMemoryConeRecordStore {
    const copy = new InMemoryConeRecordStore();
    for (const [revision, records] of this.#roots) copy.#roots.set(revision, records);
    for (const [ref, stored] of this.#heads) copy.#heads.set(ref, stored);
    for (const [revision, stored] of this.#history) copy.#history.set(revision, stored);
    for (const [lane, stored] of this.#retained) copy.#retained.set(lane, [...stored]);
    for (const [lane, revisions] of this.#laneRevisions) copy.#laneRevisions.set(lane, new Set(revisions));
    copy.#revisions = this.#revisions;
    copy.recordReads = this.recordReads;
    copy.recordWrites = this.recordWrites;
    return copy;
  }

  /** Publishes a basis directly, as another clone process would. */
  forceHead(head: ConeBasisHead, basis: ConeBasis = ConeBasis.empty()): StoredConeBasis {
    const stored = this.#storeBasis(basis);
    this.#heads.set(head.ref(), stored);
    this.recordLaneRevision(head.lane, stored.revision);
    return stored;
  }

  #records(root: ConeRoot): ReadonlyMap<string, ConeRecord> {
    if (root.isEmpty()) {
      return new Map();
    }
    const records = this.#roots.get(root.revision());
    if (records === undefined) {
      throw new Error(`Unknown cone root ${root.revision()}`);
    }
    return records;
  }

  #root(records: ReadonlyMap<string, ConeRecord>): ConeRoot {
    const revision = this.#nextRevision();
    this.#roots.set(revision, records);
    return ConeRoot.at(revision);
  }

  #nextRevision(): string {
    this.#revisions += 1;
    return this.#revisions.toString(16).padStart(40, '0');
  }
}
