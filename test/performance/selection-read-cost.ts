// Measures the directory records and bytes that a full read of one selection
// directory opens (#1292 F-2): the `in/hub` directory after a hub history
// whose writers each add one edge into the hub, read by a neighbourhood read.
//
// It uses only what both the S2 layout (dense directory pages) and layout 7
// (content-defined leaves under a root) have, so the same command measures a
// baseline `src/` and a candidate `src/` in one image, as the cost ledger does.
// Run one side alone in Docker:
//   bash scripts/run-in-docker.sh node test/performance/selection-read-cost.ts <entries> [entries ...]
import process from 'node:process';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../src/domain/services/cone/ConeFoldSession.ts';
import type ConeRecordKey from '../../src/domain/services/cone/ConeRecordKey.ts';
import ConeReader from '../../src/domain/services/cone/ConeReader.ts';
import type ConeRecordSnapshot from '../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../helpers/InMemoryConeRecordStore.ts';
import HubHistory from './selection-cost/HubHistory.ts';

type ReadCost = { readonly entries: number; readonly directoryRecords: number; readonly directoryBytes: number };

const codec = new ConeRecordCborCodec(new CborCodec());
/** Directory record classes of every layout: `SelectionDirectoryPage` (S2), `SelectionDirectoryLeaf` and `SelectionDirectoryRoot` (layout 7). */
const DIRECTORY_CLASS = /^SelectionDirectory(?:Page|Leaf|Root|Bucket|Branch)$/u;

/** The in-memory store, observed: the directory records each read returns, and their encoded bytes. */
class ReadCountingStore extends InMemoryConeRecordStore {
  directoryRecords = 0;
  directoryBytes = 0;

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const snapshot = await super.readRecords(root, keys);
    for (const record of snapshot.records().filter((stored) => DIRECTORY_CLASS.test(stored.constructor.name))) {
      this.directoryRecords += 1;
      this.directoryBytes += codec.encode(record).byteLength;
    }
    return snapshot;
  }
}

/** Folds a hub history whose `in/hub` directory lists `entries` chunks, then reads the hub's neighbourhood. */
async function measure(entries: number): Promise<ReadCost> {
  const store = new ReadCountingStore();
  // One session for the whole history: the in-memory store copies its record map on every write.
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  for (const entry of new HubHistory().newcomer(entries - 1)) {
    if (!(await ConeFold.fold(session, entry) instanceof ConeFolded)) {
      throw new RangeError(`patch ${entry.sha} was obstructed`);
    }
  }
  const root = await session.commit();
  store.directoryRecords = 0;
  store.directoryBytes = 0;
  await new ConeReader(store).neighbourhoodRecords(root, 'hub');
  return { entries, directoryRecords: store.directoryRecords, directoryBytes: store.directoryBytes };
}

const results: ReadCost[] = [];
for (const entries of process.argv.slice(2).map((value) => Number.parseInt(value, 10))) {
  results.push(await measure(entries));
}
process.stdout.write(`${JSON.stringify(results)}\n`);
