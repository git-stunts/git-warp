import OrdinalBitmapBlock from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryPage from '../../../src/domain/retained/SelectionDirectoryPage.ts';
import ConeFold from '../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import itemAt from './ListItem.ts';
import type SelectionWorkload from './SelectionWorkload.ts';
import WorkloadCost from './WorkloadCost.ts';
import WriteSample from './WriteSample.ts';

const codec = new ConeRecordCborCodec(new CborCodec());

/** A monotonic clock in milliseconds; the measurement entry point passes the real one, tests a fake one. */
export type MeasurementClock = () => number;

/**
 * The category a record's bytes count under: its family, and for a selection
 * record its class and index family. It reads only what every layout since
 * the liveness plane has, so the same runner measures the baseline.
 */
export function costCategory(record: ConeRecord): string {
  if (!(record instanceof OrdinalBitmapBlock || record instanceof SelectionDirectoryPage)) {
    return record.key().family;
  }
  return `selection:${record.constructor.name}:${itemAt(String(record.index).split('/'), 0)}`;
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
  }

  override async readRecords(_root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return new ConeRecordSnapshot(keys.flatMap((key) => {
      const record = this.#latest.get(key.toString());
      return record === undefined ? [] : [record];
    }));
  }

  override async writeRecords(_root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    const started = this.#clock();
    for (const record of records) {
      const category = costCategory(record);
      this.batch.set(category, (this.batch.get(category) ?? 0) + codec.encode(record).byteLength);
      this.directoryPages += record instanceof SelectionDirectoryPage ? 1 : 0;
      this.#latest.set(record.key().toString(), record);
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
  let root = ConeRoot.empty();
  const writes: WriteSample[] = [];
  for (const entry of workload.patches()) {
    store.reset();
    const started = clock();
    const session = new ConeFoldSession({ store, root });
    const outcome = await ConeFold.fold(session, entry);
    if (!(outcome instanceof ConeFolded)) {
      throw new RangeError(`Workload ${workload.name}: patch ${entry.sha} was obstructed`);
    }
    root = await session.commit();
    const latencyMs = Math.max(0, clock() - started - store.countingMs);
    writes.push(new WriteSample({ bytes: store.batch, directoryPages: store.directoryPages, latencyMs, operation: workload.operationOf(entry) }));
    if (writes.length > workload.window) {
      writes.shift();
    }
  }
  if (writes.length < workload.window) {
    throw new RangeError(`Workload ${workload.name} wrote fewer than its window of ${String(workload.window)} writes`);
  }
  return WorkloadCost.fromWrites(workload.name, workload.role, writes);
}
