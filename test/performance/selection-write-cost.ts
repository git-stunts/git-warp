// Measures the bytes each folded patch writes on the F1 workload (#816), by
// record family, with selection records split by index family.
//
// One writer, one fold session per write; each patch adds a node, 0 to 3
// edges to earlier nodes (four labels) and 2 properties, and every 20th
// patch also removes an earlier node. The mean is over the last 2,000
// writes. It runs unchanged on a checkout of an earlier slice, so the same
// command gives the "before" and "after" numbers. Run it in Docker:
//   bash scripts/run-in-docker.sh node test/performance/selection-write-cost.ts [patches]
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import ConeFold from '../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import Patch from '../../src/domain/types/Patch.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../helpers/InMemoryConeRecordStore.ts';
import { createRng } from '../helpers/seededRng.ts';

const PATCHES = Number.parseInt(process.argv[2] ?? '30000', 10);
const WINDOW = 2_000;
const WRITER = 'w_0000000000000000000000000f1';
const LABELS = ['knows', 'likes', 'owns', 'cites'];
const codec = new ConeRecordCborCodec(new CborCodec());
const rng = createRng(816);

/** The category a record's bytes count under: its family, and for a selection record its class and index family. */
function category(record: ConeRecord): string {
  const family = record.key().family;
  if (family !== 'selection' || !('index' in record)) {
    return family;
  }
  return `selection:${record.constructor.name}:${String(record.index).split('/')[0] ?? ''}`;
}

/**
 * An in-memory store that keeps only the latest records, since each write
 * folds on the root before it, and records the bytes of every batch it
 * writes, by category. Keeping every root would cost memory quadratic in
 * the patches.
 */
class CountingStore extends InMemoryConeRecordStore {
  batch = new Map<string, { bytes: number; records: number }>();
  readonly #latest = new Map<string, ConeRecord>();

  override async readRecords(_root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return new ConeRecordSnapshot(keys.flatMap((key) => {
      const record = this.#latest.get(key.toString());
      return record === undefined ? [] : [record];
    }));
  }

  override async writeRecords(_root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    for (const record of records) {
      const tally = this.batch.get(category(record)) ?? { bytes: 0, records: 0 };
      tally.bytes += codec.encode(record).byteLength;
      tally.records += 1;
      this.batch.set(category(record), tally);
      this.#latest.set(record.key().toString(), record);
    }
    return await super.writeRecords(ConeRoot.empty(), []);
  }
}

let counter = 0;
const nodes: Array<{ readonly id: string; readonly dot: string }> = [];

function nextPatch(index: number): PatchEntry {
  const ops: PatchOp[] = [];
  const id = `node-${String(index)}`;
  counter += 1;
  const dot = new Dot(WRITER, counter);
  ops.push(new NodeAdd(id, dot));
  const edges = nodes.length === 0 ? 0 : rng.nextInt(0, 4);
  for (let edge = 0; edge < edges; edge += 1) {
    counter += 1;
    const target = nodes[rng.nextInt(0, nodes.length)];
    if (target !== undefined) {
      ops.push(new EdgeAdd({ from: id, to: target.id, label: LABELS[rng.nextInt(0, LABELS.length)] ?? 'knows', dot: new Dot(WRITER, counter) }));
    }
  }
  ops.push(new NodePropSet(id, 'title', `title ${String(index)}`), new NodePropSet(id, 'rank', index));
  if (index % 20 === 19 && nodes.length > 1) {
    const [victim] = nodes.splice(rng.nextInt(0, nodes.length - 1), 1);
    if (victim !== undefined) {
      ops.push(new NodeRemove(victim.id, [victim.dot]));
    }
  }
  nodes.push({ id, dot: Dot.encode(dot) });
  const patch = new Patch({ writer: WRITER, lamport: index + 1, context: {}, ops });
  return new PatchEntry({ patch, sha: (index + 1).toString(16).padStart(40, '0') });
}

const store = new CountingStore();
let root = ConeRoot.empty();
const totals = new Map<string, { bytes: number; records: number }>();
for (let index = 0; index < PATCHES; index += 1) {
  store.batch = new Map();
  const session = new ConeFoldSession({ store, root });
  const outcome = await ConeFold.fold(session, nextPatch(index));
  if (!(outcome instanceof ConeFolded)) {
    throw new TypeError(`patch ${String(index)} was obstructed`);
  }
  root = await session.commit();
  if (index >= PATCHES - WINDOW) {
    for (const [name, tally] of store.batch) {
      const total = totals.get(name) ?? { bytes: 0, records: 0 };
      total.bytes += tally.bytes;
      total.records += tally.records;
      totals.set(name, total);
    }
  }
}

const writes = Math.min(WINDOW, PATCHES);
const perWrite = Object.fromEntries([...totals].sort(([left], [right]) => left.localeCompare(right))
  .map(([name, { bytes, records }]) => [name, { bytes: Number((bytes / writes).toFixed(1)), records: Number((records / writes).toFixed(3)) }]));
const sum = (filter: (name: string) => boolean): number =>
  Number(([...totals].filter(([name]) => filter(name)).reduce((total, [, { bytes }]) => total + bytes, 0) / writes).toFixed(1));
console.log(JSON.stringify({
  patches: PATCHES, counters: counter, window: writes, perWrite,
  bytesPerWrite: sum(() => true),
  selectionBytesPerWrite: sum((name) => name.startsWith('selection')),
  livenessBytesPerWrite: sum((name) => name.endsWith(':live')),
  edgeIndexBytesPerWrite: sum((name) => name.startsWith('selection') && !name.endsWith(':live')),
  adjacencyPageBytesPerWrite: sum((name) => name === 'adjacency'),
  bytesWithoutPlanePerWrite: sum((name) => !name.startsWith('selection')),
}, null, 2));
