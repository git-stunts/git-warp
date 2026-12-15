import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeAdjacencyMembers from '../../../../../src/domain/services/read/ConeAdjacencyMembers.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ReadBudgetExhausted from '../../../../../src/domain/services/read/ReadBudgetExhausted.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** `h -> a`, added by alice, whose edge chunk lands in the root bucket. */
async function walker(): Promise<ConeAdjacencyMembers> {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) })]);
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new RangeError('the fixture folds without an obstruction');
  }
  return new ConeAdjacencyMembers({ cone, basis, index: SelectionIndex.adjacency('out', 'h'), meter: new ReadMeter(1_000), addresses: new Map() });
}

const MEMBER = GraphOrdinal.fromDot('edge', new Dot('alice', 3));

describe('ConeAdjacencyMembers over a selection directory (#1347)', () => {
  it('resumes at the named bucket and fails closed on a mismatched path', async () => {
    const root = await (await walker()).from(new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: MEMBER, owner: 0 })).next();
    expect(root.done !== true && root.value.ordinal.equals(MEMBER) ? root.value.path : null).toBe('');

    const other = (await walker()).from(new ConeNeighbourhoodCursor({ direction: 'out', path: '1', member: MEMBER, owner: 0 }));
    await expect(other.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', context: { path: '' } });
  });

  it('rejects resumed cursors whose chunk, block, or member vanished, while keeping budget stops retryable', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) })]);
    feed.append('bob', [new NodeAdd('b', new Dot('bob', 1)), new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: new Dot('bob', 2) })]);
    feed.append('carol', [new NodeAdd('c', new Dot('carol', 1)), new EdgeAdd({ from: 'h', to: 'c', label: 'links', dot: new Dot('carol', 2) })]);
    const store = new InMemoryConeRecordStore();
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const basis = await cone.advance();
    if (!(basis instanceof ConeBasis)) { throw new RangeError('expected basis'); }
    const index = SelectionIndex.adjacency('out', 'h');
    const bob = GraphOrdinal.fromDot('edge', new Dot('bob', 2));
    const bobCursor = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: bob, owner: 0 });
    const hashAddr = SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'hash');
    const ordAddr = SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'ordinal');

    // 1. Valid cursor whose owner is already past owners.length still yields bob and advances to carol.
    const pastOwner = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: bob, owner: 1 });
    const walkValid = new ConeAdjacencyMembers({ cone, basis, index, meter: new ReadMeter(1_000), addresses: new Map() }).from(pastOwner);
    const first = await walkValid.next();
    expect(first.done !== true && first.value.ordinal.equals(bob) && first.value.first === 1).toBe(true);
    const second = await walkValid.next();
    expect(second.done !== true && second.value.ordinal.equals(GraphOrdinal.fromDot('edge', new Dot('carol', 2)))).toBe(true);

    // 2. Budget exhaustion before reading block stays retryable (ReadBudgetExhausted, not corrupt).
    const budgeted = new ConeAdjacencyMembers({ cone, basis, index, meter: new ReadMeter(2), addresses: new Map() }).from(bobCursor);
    expect((await budgeted.next()).value).toBeInstanceOf(ReadBudgetExhausted);

    // 3. Bucket replaced bob with abel (same count 3) -> missing chunk rejected.
    const abelChunk = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot('abel', 2)), SelectionGeometry.chunks());
    const aliceChunk = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot('alice', 3)), SelectionGeometry.chunks());
    const carolChunk = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot('carol', 2)), SelectionGeometry.chunks());
    const replacedOrd = new SelectionDirectoryBucket(ordAddr, [
      new SelectionDirectoryEntry({ chunk: abelChunk, liveBlocks: 0n }),
      new SelectionDirectoryEntry({ chunk: aliceChunk, liveBlocks: 0n }),
      new SelectionDirectoryEntry({ chunk: carolChunk, liveBlocks: 0n }),
    ]);
    const replacedHash = new SelectionDirectoryBucket(hashAddr, [
      new SelectionDirectoryEntry({ chunk: abelChunk, liveBlocks: 1n }),
      new SelectionDirectoryEntry({ chunk: aliceChunk, liveBlocks: 1n }),
      new SelectionDirectoryEntry({ chunk: carolChunk, liveBlocks: 1n }),
    ]);
    const badChunkStore = new InMemoryConeRecordStore();
    const badChunkRoot = await badChunkStore.writeRecords(ConeRoot.empty(), [
      ...store.allRecords(basis.root).filter((r) => !r.key().equals(ordAddr.key()) && !r.key().equals(hashAddr.key())),
      replacedOrd, replacedHash,
    ]);
    const badChunkWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: badChunkStore, feed }),
      basis: new ConeBasis(badChunkRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(bobCursor);
    await expect(badChunkWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });

    // 4. Cursor past all chunks in bucket (entries.length === 0) -> missing chunk rejected.
    const zedCursor = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: GraphOrdinal.fromDot('edge', new Dot('zed', 1)), owner: 0 });
    await expect(new ConeAdjacencyMembers({ cone, basis, index, meter: new ReadMeter(1_000), addresses: new Map() }).from(zedCursor).next())
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });

    // 5. Ordered branch whose children precede start (walk finishes without visiting start) -> missing member rejected.
    const branchOrd = new SelectionDirectoryBranch(ordAddr, '1', [2, 1, 0, 0]);
    const branchStore = new InMemoryConeRecordStore();
    const branchRoot = await branchStore.writeRecords(ConeRoot.empty(), [
      ...store.allRecords(basis.root).filter((r) => !r.key().equals(ordAddr.key())),
      branchOrd,
    ]);
    const skippedWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: branchStore, feed }),
      basis: new ConeBasis(branchRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(new ConeNeighbourhoodCursor({ direction: 'out', path: '3', member: GraphOrdinal.fromDot('edge', new Dot('zzz', 1)), owner: 0 }));
    await expect(skippedWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory member' });

    // 6. Chunk present, but hash mask omits bob's block bit -> absent selection block rejected.
    const bobChunk = OrdinalChunk.of(bob, SelectionGeometry.chunks());
    const clearedHash = new SelectionDirectoryBucket(hashAddr, [
      new SelectionDirectoryEntry({ chunk: aliceChunk, liveBlocks: 1n }),
      new SelectionDirectoryEntry({ chunk: bobChunk, liveBlocks: 0n }),
      new SelectionDirectoryEntry({ chunk: carolChunk, liveBlocks: 1n }),
    ]);
    const badMaskStore = new InMemoryConeRecordStore();
    const badMaskRoot = await badMaskStore.writeRecords(ConeRoot.empty(), [
      ...store.allRecords(basis.root).filter((r) => !r.key().equals(hashAddr.key())),
      clearedHash,
    ]);
    const badMaskWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: badMaskStore, feed }),
      basis: new ConeBasis(badMaskRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(bobCursor);
    await expect(badMaskWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names an absent selection block' });

    // 7. Chunk and block mask present, but bitmap omits bob's ordinal -> absent selection member rejected.
    const bobBlock = new OrdinalBitmapBlock({ index, chunk: bobChunk, block: 0, offsets: [1] });
    const badBitStore = new InMemoryConeRecordStore();
    const badBitRoot = await badBitStore.writeRecords(ConeRoot.empty(), [
      ...store.allRecords(basis.root).filter((r) => !r.key().equals(bobBlock.key())),
      bobBlock,
    ]);
    const badBitWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: badBitStore, feed }),
      basis: new ConeBasis(badBitRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(bobCursor);
    await expect(badBitWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names an absent selection member' });
  });
});
