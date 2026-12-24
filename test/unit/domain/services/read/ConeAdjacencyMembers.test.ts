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
import SelectionDirectoryRoute from '../../../../../src/domain/retained/SelectionDirectoryRoute.ts';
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
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';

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
      basis: coneBasisFixture(badChunkRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(bobCursor);
    await expect(badChunkWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });

    // 4. Cursor past all chunks in bucket (entries.length === 0) -> missing chunk rejected.
    const zedCursor = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: GraphOrdinal.fromDot('edge', new Dot('zed', 1)), owner: 0 });
    await expect(new ConeAdjacencyMembers({ cone, basis, index, meter: new ReadMeter(1_000), addresses: new Map() }).from(zedCursor).next())
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });

    // 5. Multi-level branch roots (capacity 1): missing branch slot or off-prefix cursor rejected BEFORE charging child reads.
    const narrow = new SelectionDirectoryLayout(1);
    const branchFeed = new MemoryConeFeed('graph');
    branchFeed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) })]);
    branchFeed.append('dave', [new NodeAdd('d', new Dot('dave', 1)), new EdgeAdd({ from: 'h', to: 'd', label: 'links', dot: new Dot('dave', 2) })]);
    const branchStore = new InMemoryConeRecordStore();
    const branchCone = ConeLaneBasis.ofLane({ lane: 'graph', store: branchStore, feed: branchFeed, directory: narrow });
    const branchBasis = await branchCone.advance();
    if (!(branchBasis instanceof ConeBasis)) { throw new RangeError('expected branch basis'); }
    // alice (0x61 -> '1201...') and dave (0x64 -> '1210...') fork at prefix '12' (slots 0 and 1 occupied).
    // Off-prefix cursor ('Alpha', 0x41 -> '1001...') hits !start.startsWith('12') before charging child reads.
    const offPrefix = new ConeNeighbourhoodCursor({ direction: 'out', path: '0', member: GraphOrdinal.fromDot('edge', new Dot('Alpha', 1)), owner: 0 });
    await expect(new ConeAdjacencyMembers({
      cone: branchCone, basis: branchBasis, index, meter: new ReadMeter(2), addresses: new Map(),
    }).from(offPrefix).next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });
    // On-prefix but absent digit slot ('oscar', 0x6f -> '1233...') hits start.startsWith('12') && !branch.has(3) before charging child reads.
    const missingSlot = new ConeNeighbourhoodCursor({ direction: 'out', path: '123', member: GraphOrdinal.fromDot('edge', new Dot('oscar', 1)), owner: 0 });
    await expect(new ConeAdjacencyMembers({
      cone: branchCone, basis: branchBasis, index, meter: new ReadMeter(2), addresses: new Map(),
    }).from(missingSlot).next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names a missing directory chunk' });

    const narrowStore = new InMemoryConeRecordStore();
    const narrowCone = ConeLaneBasis.ofLane({ lane: 'graph', store: narrowStore, feed, directory: narrow });
    const narrowBasis = await narrowCone.advance();
    if (!(narrowBasis instanceof ConeBasis)) { throw new RangeError('expected narrow basis'); }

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
      basis: coneBasisFixture(badMaskRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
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
      basis: coneBasisFixture(badBitRoot, basis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(bobCursor);
    await expect(badBitWalk.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names an absent selection member' });

    // 8. Resumed cursor with owner > owners.length -> absent owner position rejected.
    const overOwner = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: bob, owner: 2 });
    await expect(new ConeAdjacencyMembers({ cone, basis, index, meter: new ReadMeter(1_000), addresses: new Map() }).from(overOwner).next())
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Neighbourhood cursor names an absent owner position' });

    // 9. Multi-level hash directory whose child hash bucket substitutes another chunk on the same prefix -> #mask rejects missing mask.
    const narrowHashRoot = SelectionDirectoryAddress.root({ index, set: 'edge' }, narrow, 'hash');
    const aliceHashBucket = narrowStore.allRecords(narrowBasis.root).find(
      (record): record is SelectionDirectoryBucket =>
        record instanceof SelectionDirectoryBucket && record.address.order === 'hash'
        && record.address.directory === narrowHashRoot.directory
        && record.entries.some((entry) => entry.chunk.equals(aliceChunk)),
    );
    if (aliceHashBucket === undefined) { throw new Error('expected alice hash child bucket'); }
    let substitute: OrdinalChunk | null = null;
    for (let probe = 1; probe < 10_000; probe += 1) {
      const candidate = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot(`sub${String(probe)}`, 2)), SelectionGeometry.chunks());
      if (SelectionDirectoryRoute.of(candidate, 'hash').startsWith(aliceHashBucket.address.path)) {
        substitute = candidate;
        break;
      }
    }
    if (substitute === null) { throw new Error('expected hash-prefix substitute chunk'); }
    const swappedHashStore = new InMemoryConeRecordStore();
    const swappedHashRoot = await swappedHashStore.writeRecords(ConeRoot.empty(), [
      ...narrowStore.allRecords(narrowBasis.root).filter((record) => !record.key().equals(aliceHashBucket.key())),
      new SelectionDirectoryBucket(aliceHashBucket.address, [new SelectionDirectoryEntry({ chunk: substitute, liveBlocks: 1n })]),
    ]);
    const swappedWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: swappedHashStore, feed, directory: narrow }),
      basis: coneBasisFixture(swappedHashRoot, narrowBasis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(ConeNeighbourhoodCursor.START);
    await expect(swappedWalk.next()).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory is missing the mask for an ordered chunk',
    });

    // 10. Multi-level hash branch whose counts omit alice's hash route digit -> maskChild rejects missing mask.
    const aliceHashDigit = Number(SelectionDirectoryRoute.of(aliceChunk, 'hash')[0]);
    const omittedHashBranch = new SelectionDirectoryBranch(
      narrowHashRoot, '', Array.from({ length: 4 }, (_unused, slot) => slot === (aliceHashDigit + 1) % 4 ? 2 : (slot === (aliceHashDigit + 2) % 4 ? 1 : 0)),
    );
    const missingMaskBranchStore = new InMemoryConeRecordStore();
    const missingMaskBranchRoot = await missingMaskBranchStore.writeRecords(ConeRoot.empty(), [
      ...narrowStore.allRecords(narrowBasis.root).filter((record) => !record.key().equals(narrowHashRoot.key())),
      omittedHashBranch,
    ]);
    const missingMaskBranchWalk = new ConeAdjacencyMembers({
      cone: ConeLaneBasis.ofLane({ lane: 'graph', store: missingMaskBranchStore, feed, directory: narrow }),
      basis: coneBasisFixture(missingMaskBranchRoot, narrowBasis.frontier), index, meter: new ReadMeter(1_000), addresses: new Map(),
    }).from(ConeNeighbourhoodCursor.START);
    await expect(missingMaskBranchWalk.next()).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory is missing the mask for an ordered chunk',
    });
  });
});
