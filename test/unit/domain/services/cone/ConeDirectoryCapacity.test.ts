import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeDirectoryCapacityObstruction from '../../../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestObstructed from '../../../../../src/domain/services/cone/ConeIngestObstructed.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const WRITER = 'writer';
const GEOMETRY = SelectionGeometry.chunks();
const HEAD = ConeBasisHead.forLane(LANE);
const DIRECTORY = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'node' }, SelectionDirectoryLayout.CURRENT, 'hash');
const codec = new ConeRecordCborCodec(new CborCodec());

/** The real admission seam with a one-entry fixture budget, to exercise the last guard. */
class RefusesSecondEntry extends InMemoryConeRecordStore {
  override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
    if (record instanceof SelectionDirectoryBucket && record.entries.length === 2) {
      return new ConeRecordOverBound({ key: record.key(), encodedBytes: codec.encode(record).byteLength, reason: 'fixture directory bound' });
    }
    return super.recordOverBound(record);
  }
}

describe('selection directory publication guard (#1347)', () => {
  it('keeps the previous head, retains history, and reports the exact obstructing patch', async () => {
    const store = new RefusesSecondEntry();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    feed.append(WRITER, [new NodeAdd('first', new Dot(WRITER, 1))]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const before = await store.readBasis(HEAD);
    const writes = store.recordWrites;
    const blocked = feed.append(WRITER, [new NodeAdd('second', new Dot(WRITER, GEOMETRY.chunkSpan + 1))]);
    const outcome = await ingest.advance();

    const obstruction = outcome instanceof ConeIngestObstructed ? outcome.obstruction : null;
    expect(obstruction).toBeInstanceOf(ConeDirectoryCapacityObstruction);
    expect(obstruction).toMatchObject({ code: 'E_CONE_DIRECTORY_CAPACITY', patchSha: blocked.sha, overBound: { key: DIRECTORY.key() } });
    expect(await store.readBasis(HEAD)).toBe(before);
    expect(store.recordWrites).toBe(writes);
    expect(store.retained(LANE)).toEqual([]);
    expect(feed.chains.get(WRITER)?.map((entry) => entry.sha)).toContain(blocked.sha);

    const again = await ingest.advance();
    expect(again instanceof ConeIngestObstructed ? again.obstruction.describe() : null).toBe(obstruction?.describe());
  });

  it('admits a full production bucket at the widest supported mint and counter', () => {
    const strand = 'a'.repeat(64);
    const entries = Array.from({ length: 32 }, (_unused, position) => {
      const writer = `@w.${String(position).padStart(2, '0').padStart(64, 'x')}@s.${strand}`;
      const ordinal = new GraphOrdinal({ kind: 'node', writerId: writer, counter: Number.MAX_SAFE_INTEGER });
      return new SelectionDirectoryEntry({ chunk: OrdinalChunk.of(ordinal, GEOMETRY), liveBlocks: 1n << 63n });
    });
    const bucket = new SelectionDirectoryBucket(DIRECTORY, entries);
    expect(codec.overBound(bucket)).toBeNull();
    const decoded = codec.decode(codec.encode(bucket));
    expect(decoded instanceof SelectionDirectoryBucket && decoded.equals(bucket)).toBe(true);
  });

  it('refuses a bound value or an obstruction without its evidence', () => {
    const key = DIRECTORY.key();
    const bound = new ConeRecordOverBound({ key, encodedBytes: 1, reason: 'encoded byte length 1 exceeds 0' });
    expect(() => new ConeRecordOverBound({ key, encodedBytes: -1, reason: 'x' })).toThrow(ConeRecordError);
    expect(() => new ConeRecordOverBound({ key, encodedBytes: 1, reason: '' })).toThrow(ConeRecordError);
    expect(() => new ConeDirectoryCapacityObstruction({ patchSha: '', overBound: bound })).toThrow(ConeRecordError);
    expect(new ConeDirectoryCapacityObstruction({ patchSha: 'abc', overBound: bound }).describe()).toContain('Patch abc would grow');
  });
});
