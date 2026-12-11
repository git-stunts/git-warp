import type ConeBasis from '../domain/services/cone/ConeBasis.ts';
import type ConeBasisHead from '../domain/services/cone/ConeBasisHead.ts';
import type { ConeRecord } from '../domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../domain/services/cone/ConeRecordKey.ts';
import type ConeRecordOverBound from '../domain/services/cone/ConeRecordOverBound.ts';
import type ConeRecordSnapshot from '../domain/services/cone/ConeRecordSnapshot.ts';
import type ConeRoot from '../domain/services/cone/ConeRoot.ts';
import type StoredConeBasis from '../domain/services/cone/StoredConeBasis.ts';

export type ConeWitnessFamily = 'node' | 'edge';
export type ConeRecordWalk = AsyncGenerator<ConeRecord, 'complete' | 'exhausted', undefined>;

/**
 * Storage boundary for cone records and the clone-local cone basis (#1039).
 *
 * Records live in an immutable trie addressed by root: writing records
 * yields a new root and leaves every untouched record shared with the old
 * one. A basis head is published by compare-and-swap so concurrent folds
 * cannot lose each other's work silently. Heads and retained bases are
 * clone-local derived state and never transferred.
 */
export default abstract class ConeRecordStorePort {
  /**
   * The marker of the record-trie layout this store reads and writes. A
   * retained graph manifest binds it, because the trie root's identity
   * depends on the layout (#815).
   */
  abstract recordLayout(): string;

  /** Pulls one immutable family in route order. Directory and record access each require a charge. */
  abstract walkFamily(_root: ConeRoot, _family: ConeWitnessFamily, _charge: () => boolean): ConeRecordWalk;

  /** Reads the records stored at `keys` under `root`; absent keys are simply missing. */
  abstract readRecords(_root: ConeRoot, _keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot>;

  /**
   * Why the store's reader would refuse the encoding of `record`, or null
   * when it reads back (#1292 F-1). A fold checks a record with this before
   * it publishes it, so no published record breaks the decode bound.
   */
  abstract recordOverBound(_record: ConeRecord): ConeRecordOverBound | null;

  /** Writes `records` over `root`, replacing records at the same keys, and returns the new root. */
  abstract writeRecords(_root: ConeRoot, _records: readonly ConeRecord[]): Promise<ConeRoot>;

  /** Keeps a non-empty records tree reachable until the caller releases this particular pin. */
  abstract pinReadRoot(root: ConeRoot): Promise<() => Promise<void>>;

  /** Reads the basis published under `head`, or null when the clone has none. */
  abstract readBasis(_head: ConeBasisHead): Promise<StoredConeBasis | null>;

  /** Reads one immutable basis revision without resolving the current head. */
  abstract readBasisAt(_head: ConeBasisHead, _revision: string): Promise<StoredConeBasis>;

  /** Writes the immutable basis tree and returns its revision without moving a head. */
  abstract storeBasis(_basis: ConeBasis): Promise<StoredConeBasis>;

  /**
   * Publishes `basis` under `head` if it still is `expected` (null: no head).
   * Returns the stored basis, or null when another publication won the race.
   */
  abstract publishBasis(
    _head: ConeBasisHead,
    _basis: ConeBasis,
    _expected: StoredConeBasis | null,
  ): Promise<StoredConeBasis | null>;

  /**
   * Keeps a captured basis of `lane` reachable, so a saved Coordinate still
   * reads after its head moved on and Git pruned unreachable objects. The
   * clone retains a bounded number of the most recently captured bases.
   */
  abstract retainBasis(_lane: string, _stored: StoredConeBasis): Promise<void>;

  /** The bases `retainBasis` keeps reachable for `lane`, oldest first; none when nothing is retained. */
  abstract readRetainedBases(_lane: string): Promise<readonly StoredConeBasis[]>;

  /** Deletes whatever basis is published under `head`, such as a dropped strand's; absent heads are ignored. */
  abstract dropBasis(_head: ConeBasisHead): Promise<void>;
}
