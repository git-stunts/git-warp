import ConeRecordError from '../../../errors/ConeRecordError.ts';
import PersistenceError from '../../../errors/PersistenceError.ts';
import ConeRecordStorePort, {
  type ConeRecordWalk,
  type ConeWitnessFamily,
} from '../../../../ports/ConeRecordStorePort.ts';
import type ConeBasis from '../ConeBasis.ts';
import type ConeBasisHead from '../ConeBasisHead.ts';
import type { ConeRecord } from '../ConeRecord.ts';
import type ConeRecordKey from '../ConeRecordKey.ts';
import type ConeRecordOverBound from '../ConeRecordOverBound.ts';
import type ConeRecordSnapshot from '../ConeRecordSnapshot.ts';
import type ConeRoot from '../ConeRoot.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import { E_CONE_DOT_PAGE_UNAVAILABLE } from './ConeDotPageUnavailableObstruction.ts';

/**
 * `ConeRecordStorePort` wrapper that classifies missing `ConeDotPage` reads
 * (`PersistenceError(E_MISSING_OBJECT)`) dynamically across any dot-page key
 * read during folding into `ConeRecordError(E_CONE_DOT_PAGE_UNAVAILABLE)`,
 * while leaving non-dot missing records and transient store failures intact
 * (#1483).
 */
export default class DotPageAwareRecordStore extends ConeRecordStorePort {
  readonly #inner: ConeRecordStorePort;

  constructor(inner: ConeRecordStorePort) {
    super();
    if (!(inner instanceof ConeRecordStorePort)) {
      throw new ConeRecordError('DotPageAwareRecordStore requires a ConeRecordStorePort', {
        code: 'E_CONE_RECORD_CORRUPT',
      });
    }
    this.#inner = inner;
    Object.freeze(this);
  }

  override recordLayout(): string {
    return this.#inner.recordLayout();
  }

  override walkFamily(root: ConeRoot, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    return this.#inner.walkFamily(root, family, charge);
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    try {
      return await this.#inner.readRecords(root, keys);
    } catch (error) {
      if (error instanceof PersistenceError && error.code === PersistenceError.E_MISSING_OBJECT) {
        await throwIfDotPageMissing(this.#inner, { root, keys, error });
      }
      throw error;
    }
  }

  override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
    return this.#inner.recordOverBound(record);
  }

  override async writeRecords(root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    return await this.#inner.writeRecords(root, records);
  }

  override async pinReadRoot(root: ConeRoot): Promise<() => Promise<void>> {
    return await this.#inner.pinReadRoot(root);
  }

  override async readBasis(head: ConeBasisHead): Promise<StoredConeBasis | null> {
    return await this.#inner.readBasis(head);
  }

  override async readBasisAt(head: ConeBasisHead, revision: string): Promise<StoredConeBasis> {
    return await this.#inner.readBasisAt(head, revision);
  }

  override async storeBasis(basis: ConeBasis): Promise<StoredConeBasis> {
    return await this.#inner.storeBasis(basis);
  }

  override async publishBasis(
    head: ConeBasisHead,
    basis: ConeBasis,
    expected: StoredConeBasis | null,
  ): Promise<StoredConeBasis | null> {
    return await this.#inner.publishBasis(head, basis, expected);
  }

  override async retainBasis(lane: string, stored: StoredConeBasis): Promise<void> {
    await this.#inner.retainBasis(lane, stored);
  }

  override async readRetainedBases(lane: string): Promise<readonly StoredConeBasis[]> {
    return await this.#inner.readRetainedBases(lane);
  }

  override async dropBasis(head: ConeBasisHead): Promise<void> {
    await this.#inner.dropBasis(head);
  }
}

async function throwIfDotPageMissing(
  store: ConeRecordStorePort,
  failure: Readonly<{
    readonly root: ConeRoot;
    readonly keys: readonly ConeRecordKey[];
    readonly error: PersistenceError;
  }>,
): Promise<void> {
  const dotKeys = failure.keys.filter((key) => key.family === 'dot');
  if (dotKeys.length === 0) {
    return;
  }
  if (dotKeys.length === failure.keys.length || await failsOnDotKeys(store, failure.root, dotKeys)) {
    throw new ConeRecordError(failure.error.message, {
      code: E_CONE_DOT_PAGE_UNAVAILABLE,
      context: { root: rootLabel(failure.root), dotKeys: dotKeys.map((key) => key.toString()) },
    });
  }
}

async function failsOnDotKeys(
  store: ConeRecordStorePort,
  root: ConeRoot,
  dotKeys: readonly ConeRecordKey[],
): Promise<boolean> {
  try {
    await store.readRecords(root, dotKeys);
    return false;
  } catch (probeError) {
    if (probeError instanceof PersistenceError && probeError.code === PersistenceError.E_MISSING_OBJECT) {
      return true;
    }
    throw probeError;
  }
}

function rootLabel(root: ConeRoot): string {
  return root.isEmpty() ? '(empty)' : root.revision();
}
