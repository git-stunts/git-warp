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

const codec = new ConeRecordCborCodec(new CborCodec());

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
  readonly #latest = new Map<string, ConeRecord>();

  override async readRecords(_root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return new ConeRecordSnapshot(keys.flatMap((key) => {
      const record = this.#latest.get(key.toString());
      return record === undefined ? [] : [record];
    }));
  }

  override async writeRecords(_root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    for (const record of records) {
      const category = costCategory(record);
      this.batch.set(category, (this.batch.get(category) ?? 0) + codec.encode(record).byteLength);
      this.#latest.set(record.key().toString(), record);
    }
    return await super.writeRecords(ConeRoot.empty(), []);
  }
}

/** Folds every patch of `workload` as one write (one session, one commit) and measures the last `window` writes. */
export async function measureWorkload(workload: SelectionWorkload): Promise<WorkloadCost> {
  const store = new CountingStore();
  let root = ConeRoot.empty();
  const writes: Array<ReadonlyMap<string, number>> = [];
  for (const entry of workload.patches()) {
    store.batch = new Map();
    const session = new ConeFoldSession({ store, root });
    const outcome = await ConeFold.fold(session, entry);
    if (!(outcome instanceof ConeFolded)) {
      throw new RangeError(`Workload ${workload.name}: patch ${entry.sha} was obstructed`);
    }
    root = await session.commit();
    writes.push(store.batch);
    if (writes.length > workload.window) {
      writes.shift();
    }
  }
  if (writes.length < workload.window) {
    throw new RangeError(`Workload ${workload.name} wrote fewer than its window of ${String(workload.window)} writes`);
  }
  return WorkloadCost.fromWrites(workload.name, workload.role, writes);
}
