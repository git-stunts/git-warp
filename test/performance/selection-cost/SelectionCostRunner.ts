import OrdinalBitmapBlock from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import ConeFold from '../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeRecordSnapshot from '../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import itemAt from './ListItem.ts';
import withPreviousVersionLinks from './PreviousVersionLinks.ts';
import RootCost from './RootCost.ts';
import type SelectionWorkload from './SelectionWorkload.ts';
import WorkloadCost from './WorkloadCost.ts';
import WriteSample from './WriteSample.ts';

const codec = new ConeRecordCborCodec(new CborCodec());

/** A monotonic clock in milliseconds; the measurement entry point passes the real one, tests a fake one. */
export type MeasurementClock = () => number;

/** Historic records are also measured when the ledger overlays baseline src/. */
function isDirectoryRecord(record: ConeRecord): boolean {
  return record.key().family === 'selection' && !(record instanceof OrdinalBitmapBlock);
}

export function costCategory(record: ConeRecord): string {
  if (record.key().family !== 'selection') {
    return record.key().family;
  }
  if (record instanceof OrdinalBitmapBlock) {
    return `selection:${record.constructor.name}:${record.index.family}`;
  }
  if ('address' in record && 'order' in record.address) {
    // Layout 8 commits the subject in a digest, so use position and view for
    // directory accounting rather than trying to recover a subject or index.
    const position = record.address.path === '' ? 'root' : 'child';
    return `selection:${record.constructor.name}:${position}:${record.address.order}`;
  }
  if ('index' in record) {
    return `selection:${record.constructor.name}:${itemAt(String(record.index).split('/'), 0)}`;
  }
  throw new RangeError('selection record has neither an index nor a directory address');
}

/** A selection directory root. An edge posting node also has an address, and it is not a directory root. */
function isRoot(record: ConeRecord): boolean {
  if ('address' in record) {
    return 'order' in record.address && record.address.path === '';
  }
  return record.constructor.name === 'SelectionDirectoryRoot';
}

/**
 * An in-memory store that keeps only the latest records, since each write
 * folds on the root before it, and adds up the encoded bytes of each batch
 * by category. Keeping every root would cost memory quadratic in the writes.
 */
class CountingStore extends InMemoryConeRecordStore {
  batch = new Map<string, number>();
  directoryPages = 0;
  /** Time spent encoding records only to count their bytes; the write latency leaves it out. */
  countingMs = 0;
  roots = { written: 0, encodeMs: 0, hashMs: 0, read: 0, readBytes: 0 };
  rootsRead: ConeRecord[] = [];
  readonly #latest = new Map<string, ConeRecord>();
  readonly #clock: MeasurementClock;

  constructor(clock: MeasurementClock) {
    super();
    this.#clock = clock;
  }

  reset(): void {
    this.batch = new Map();
    this.directoryPages = 0;
    this.countingMs = 0;
    this.roots = { written: 0, encodeMs: 0, hashMs: 0, read: 0, readBytes: 0 };
    this.rootsRead = [];
  }

  override async readRecords(_root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const records = keys.flatMap((key) => {
      const record = this.#latest.get(key.toString());
      return record === undefined ? [] : [record];
    });
    // The bytes of the roots read are counted after the write, outside its latency.
    this.rootsRead.push(...records.filter(isRoot));
    return new ConeRecordSnapshot(records);
  }

  /** The root costs of the write, with the bytes of the roots it read; call after the latency is taken. */
  rootCost(): RootCost {
    const readBytes = this.rootsRead.reduce((sum, record) => sum + codec.encode(record).byteLength, 0);
    return new RootCost({ ...this.roots, read: this.rootsRead.length, readBytes });
  }

  override async writeRecords(_root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    const started = this.#clock();
    for (const record of records) {
      const category = costCategory(record);
      // Classified before the timed spans, so `hashMs` holds one key computation of the root.
      const root = isRoot(record);
      const encodeStarted = this.#clock();
      const bytes = codec.encode(record).byteLength;
      const hashStarted = this.#clock();
      const key = record.key().toString();
      const hashed = this.#clock();
      if (root) {
        this.roots.written += 1;
        this.roots.encodeMs += hashStarted - encodeStarted;
        this.roots.hashMs += hashed - hashStarted;
      }
      this.batch.set(category, (this.batch.get(category) ?? 0) + bytes);
      this.directoryPages += isDirectoryRecord(record) ? 1 : 0;
      this.#latest.set(key, record);
    }
    this.countingMs += this.#clock() - started;
    return await super.writeRecords(ConeRoot.empty(), []);
  }
}

/**
 * Folds every patch of `workload` as one write (one session, one commit) and
 * measures the last `window` writes. The latency is wall time of the fold and
 * commit, less the time the counting store spent encoding records to count them.
 */
export async function measureWorkload(workload: SelectionWorkload, clock: MeasurementClock): Promise<WorkloadCost> {
  const store = new CountingStore(clock);
  const reader = new ConeReader(store);
  let root = ConeRoot.empty();
  const writes: WriteSample[] = [];
  for (const entry of workload.patches()) {
    // The link reads its versions before the write, so it adds no read or time to the sample.
    const linked = await withPreviousVersionLinks(entry, reader);
    store.reset();
    const started = clock();
    const session = new ConeFoldSession({ store, root });
    const outcome = await ConeFold.fold(session, linked);
    if (!(outcome instanceof ConeFolded)) {
      throw new RangeError(`Workload ${workload.name}: patch ${entry.sha} was obstructed`);
    }
    root = await session.commit();
    const latencyMs = Math.max(0, clock() - started - store.countingMs);
    const roots = store.rootCost();
    writes.push(new WriteSample({ bytes: store.batch, directoryPages: store.directoryPages, latencyMs, operation: workload.operationOf(entry), roots }));
    if (writes.length > workload.window) {
      writes.shift();
    }
  }
  if (writes.length < workload.window) {
    throw new RangeError(`Workload ${workload.name} wrote fewer than its window of ${String(workload.window)} writes`);
  }
  return WorkloadCost.fromWrites(workload.name, workload.role, writes);
}
