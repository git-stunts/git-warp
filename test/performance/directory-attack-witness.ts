// SPIKE #1344: the single-writer gapped-counter attack at production scale.
// One writer with a 64-character id opens one S3a boundary chunk per op
// (the root attack of #1344, about 74,000 ops past the S3a ceiling), in
// patches of 1,000 ops, through ConeIngest and the production layout. It
// reports each advance or obstruction, the largest directory record and the
// directory record count. It names no directory class, so the same script
// measures S3a's `src/` and the spike's `src/` in one image.
//   bash scripts/run-in-docker.sh node --max-old-space-size=8192 test/performance/directory-attack-witness.ts [ops] [boundary|interior]
import process from 'node:process';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import ConeBasisHead from '../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestObstructed from '../../src/domain/services/cone/ConeIngestObstructed.ts';
import ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import LaneConeScope from '../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../helpers/MemoryConeFeed.ts';
import { counterOfChunk, writerChunks } from '../helpers/selectionLeafChunks.ts';

const codec = new ConeRecordCborCodec(new CborCodec());
const LANE = 'events';
const LONG_WRITER = `w${'x'.repeat(63)}`;
const PATCH_OPS = 1_000;
const [opsArg = '80000', kindArg = 'boundary'] = process.argv.slice(2);
const ops = Number.parseInt(opsArg, 10);
const kind = kindArg === 'interior' ? 'interior' : 'boundary';

const store = new InMemoryConeRecordStore();
const feed = new MemoryConeFeed(LANE);
const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
const chunks = writerChunks(LONG_WRITER, ops, kind);
const started = process.hrtime.bigint();
let outcome = 'advanced';
let folded = 0;
for (let start = 0; start < chunks.length; start += PATCH_OPS) {
  feed.append(LONG_WRITER, chunks.slice(start, start + PATCH_OPS).map((chunk, op) =>
    new NodeAdd(`a${String(start + op)}`, new Dot(LONG_WRITER, counterOfChunk(chunk.segment.index, chunk.index)))));
  const result = await ingest.advance();
  if (result instanceof ConeIngestObstructed) {
    outcome = `obstructed at op ${String(start)}: ${result.obstruction.code}`;
    break;
  }
  if (!(result instanceof ConeIngestAdvanced)) {
    outcome = `unexpected ${result.constructor.name}`;
    break;
  }
  folded = start + PATCH_OPS;
}
const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
const root = (await store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.root ?? ConeRoot.empty();
const directory = store.allRecords(root).filter((record) => record.key().family === 'selection' && !(record instanceof OrdinalBitmapBlock));
let largest = 0;
let total = 0;
for (const record of directory) {
  const bytes = codec.encode(record).byteLength;
  largest = Math.max(largest, bytes);
  total += bytes;
}
process.stdout.write(`${JSON.stringify({ kind, ops, folded: Math.min(folded, ops), outcome, directoryRecords: directory.length, directoryBytes: total, largestDirectoryRecord: largest, elapsedMs: Math.round(elapsedMs) })}\n`);
