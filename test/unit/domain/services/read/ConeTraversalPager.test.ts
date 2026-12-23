import { describe, expect, it } from 'vitest';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import TraversalPhysicalGuardError, { E_TRAVERSAL_PHYSICAL_GUARD } from '../../../../../src/domain/errors/TraversalPhysicalGuardError.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeTraversalPager from '../../../../../src/domain/services/read/ConeTraversalPager.ts';
import PhysicalReadGuard, { DEFAULT_MAX_PHYSICAL_RECORDS } from '../../../../../src/domain/services/read/PhysicalReadGuard.ts';
import readOperationalFailure from '../../../../../src/domain/services/read/ReadOperationalFailure.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import TraversalCursor from '../../../../../src/domain/services/read/TraversalCursor.ts';
import TraversalVisits from '../../../../../src/domain/services/read/TraversalVisits.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1052, traversal ruling 1: the walk state of one traversal session, and its bounds. */
async function pager(maxDepth: number): Promise<ConeTraversalPager> {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('a', new Dot('alice', 1)), new NodeAdd('b', new Dot('alice', 2)), new EdgeAdd({ from: 'a', to: 'b', label: 'links', dot: new Dot('alice', 3) })]);
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('expected an open basis');
  }
  return new ConeTraversalPager({ cone, basis, aperture: TraversalAperture.of({ origin: 'a', maxDepth }) });
}

describe('ConeTraversalPager', () => {
  it('stops at the start, keeping nothing, when the session has no record left for the origin', async () => {
    const page = (await pager(2)).page(TraversalCursor.START, 10, new ReadMeter(0));

    const step = await page.next();

    expect(step.done).toBe(true);
    expect(step.value).toBeInstanceOf(ReadBudgetStop);
    expect(step.value instanceof ReadBudgetStop ? step.value.resume : null).toBe(TraversalCursor.START);
  });
});

/** Reads edge posting records at an older root, so a list can mark an edge live that the edge record does not. */
class StalePostings extends InMemoryConeRecordStore {
  stale: ConeRoot | null = null;

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): ReturnType<InMemoryConeRecordStore['readRecords']> {
    const posting = keys.every((key) => key.family === 'posting');
    return await super.readRecords(posting && this.stale !== null ? this.stale : root, keys);
  }
}

describe('ConeTraversalPager over a posting list that disagrees with its edge records', () => {
  it('refuses an edge that its list marks live and its record does not', async () => {
    const feed = new MemoryConeFeed('graph');
    const added = new Dot('alice', 3);
    feed.append('alice', [new NodeAdd('a', new Dot('alice', 1)), new NodeAdd('b', new Dot('alice', 2)), new EdgeAdd({ from: 'a', to: 'b', label: 'links', dot: added })]);
    const store = new StalePostings();
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const before = await cone.advance();
    feed.append('bob', [new EdgeRemove({ from: 'a', to: 'b', label: 'links', observedDots: [Dot.encode(added)] })]);
    const basis = await cone.advance();
    if (!(before instanceof ConeBasis) || !(basis instanceof ConeBasis)) {
      throw new TypeError('expected two open bases');
    }
    const read = async (): Promise<number> => {
      const walked = new ConeTraversalPager({ cone, basis, aperture: TraversalAperture.of({ origin: 'a', maxDepth: 1 }) });
      let readings = 0;
      for await (const _reading of walked.page(TraversalCursor.START, 10, new ReadMeter(10))) {
        readings += 1;
      }
      return readings;
    };

    // The honest list marks the removed edge, and the pager does not open its record.
    expect(await read()).toBe(0);
    store.stale = before.root;
    await expect(read()).rejects.toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
  });
});

describe('TraversalCursor', () => {
  it('names an expansion position, and a direction with the last emitted edge key, a direction alone, or neither', () => {
    expect(new TraversalCursor({ expanding: 3, direction: 'in', afterEdgeKey: 'a\0b\0links' })).toMatchObject({ expanding: 3, direction: 'in', afterEdgeKey: 'a\0b\0links' });
    expect(new TraversalCursor({ expanding: 1, direction: 'out', afterEdgeKey: null })).toMatchObject({ expanding: 1, direction: 'out', afterEdgeKey: null });
    expect(TraversalCursor.START).toMatchObject({ expanding: 0, direction: null, afterEdgeKey: null });
    expect(Object.isFrozen(TraversalCursor.START)).toBe(true);
  });

  it('refuses a negative or fractional position, an edge key without a direction, an unknown direction and an empty edge key', () => {
    expect(() => new TraversalCursor({ expanding: -1, direction: null, afterEdgeKey: null })).toThrow(ConeRecordError);
    expect(() => new TraversalCursor({ expanding: 0.5, direction: null, afterEdgeKey: null })).toThrow(ConeRecordError);
    expect(() => new TraversalCursor({ expanding: 0, direction: null, afterEdgeKey: 'a\0b\0links' })).toThrow(ConeRecordError);
    // @ts-expect-error a direction is `out` or `in`
    expect(() => new TraversalCursor({ expanding: 0, direction: 'both', afterEdgeKey: null })).toThrow(ConeRecordError);
    expect(() => new TraversalCursor({ expanding: 0, direction: 'out', afterEdgeKey: '' })).toThrow(ConeRecordError);
    // @ts-expect-error an edge key is a string
    expect(() => new TraversalCursor({ expanding: 0, direction: 'out', afterEdgeKey: 7 })).toThrow(ConeRecordError);
  });
});

describe('PhysicalReadGuard', () => {
  it('counts reads up to its ceiling, and refuses the read that would pass it without counting it', () => {
    const guard = new PhysicalReadGuard({ maxPhysicalRecords: 3 });
    guard.admit(2);
    guard.admit(1);

    expect(guard.total).toBe(3);
    expect(() => { guard.admit(1); }).toThrow(expect.objectContaining({ code: E_TRAVERSAL_PHYSICAL_GUARD }));
    expect(guard.total).toBe(3);
    expect(readOperationalFailure(new TraversalPhysicalGuardError(), 'reading')).toBe('traversal-physical-guard-exceeded');
  });

  it('has an internal default ceiling, and refuses a ceiling that is not a non-negative integer', () => {
    expect(new PhysicalReadGuard().maxRecords).toBe(DEFAULT_MAX_PHYSICAL_RECORDS);
    expect(new PhysicalReadGuard({}).maxRecords).toBe(100_000);
    expect(() => new PhysicalReadGuard({ maxPhysicalRecords: -1 })).toThrow(ConeRecordError);
    expect(() => new PhysicalReadGuard({ maxPhysicalRecords: 1.5 })).toThrow(ConeRecordError);
  });
});

describe('ReadMeter.chargeReading', () => {
  it('spends records and bytes together, or neither', () => {
    const meter = new ReadMeter(3, 10);

    expect(meter.chargeReading(2, 6)).toBe(true);
    expect(meter.chargeReading(1, 5)).toBe(false);
    expect([meter.spent, meter.bytes, meter.byteExhausted]).toEqual([2, 6, true]);
    expect(meter.chargeReading(2, 1)).toBe(false);
    expect([meter.spent, meter.bytes]).toEqual([2, 6]);
    expect(meter.chargeReading(1, 4)).toBe(true);
    expect([meter.spent, meter.bytes]).toEqual([3, 10]);
  });

  it('spends nothing once the read is cancelled', () => {
    const meter = new ReadMeter(3, 10, () => true);

    expect(meter.chargeReading(1, 1)).toBe(false);
    expect([meter.spent, meter.bytes, meter.byteExhausted]).toEqual([0, 0, false]);
  });
});

describe('TraversalVisits', () => {
  it('keeps each node once, in order, and knows which nodes are expanded before another', () => {
    const visits = new TraversalVisits();
    visits.add('a', 0);
    visits.add('b', 1);

    expect(visits.size).toBe(2);
    expect(visits.at(1)).toEqual({ node: 'b', depth: 1 });
    expect(visits.at(2)).toBeNull();
    expect(visits.has('a')).toBe(true);
    expect(visits.has('c')).toBe(false);
    expect(visits.expandedBefore('a', 1)).toBe(true);
    expect(visits.expandedBefore('b', 1)).toBe(false);
    expect(visits.expandedBefore('c', 1)).toBe(false);
  });
});
