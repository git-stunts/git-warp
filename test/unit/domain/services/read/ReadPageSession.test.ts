import { describe, expect, it } from 'vitest';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadAccounting from '../../../../../src/domain/api/ReadAccounting.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import ReadBudgetError from '../../../../../src/domain/errors/ReadBudgetError.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from '../../../../../src/domain/services/read/ConeNeighbourhoodPager.ts';
import EdgesAroundRule from '../../../../../src/domain/services/read/EdgesAroundRule.ts';
import PagerSession from '../../../../../src/domain/services/read/PagerSession.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1052, maintainer ruling on r4799958562: a continuation preserves progress, not permission. */
function records(limit: number): ReadBudget {
  return ReadBudget.of({ records: limit, bytes: 4096, work: 1 });
}

/** A session whose first grant allowed `budget` records and whose pages spent `spent`. */
async function session(budget: number, spent: number): Promise<PagerSession<ConeNeighbourhoodCursor>> {
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed: new MemoryConeFeed('graph') });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('expected an open basis');
  }
  const request = new WarpReadRequest({
    graph: 'graph', observer: ObserverIdentity.of('person', 'reader'), purpose: Purpose.of('tasks', 'display', 1),
    question: 'node.edges-around/v1', subject: 'h', key: null, budget: null,
  });
  const pager = new ConeNeighbourhoodPager({ cone, basis, subject: 'h', rule: EdgesAroundRule.INSTANCE });
  return new PagerSession({ request, budget: records(budget), spent: new ReadAccounting({ pages: 1, records: spent, bytes: 0 }), cursor: ConeNeighbourhoodCursor.START, pager });
}

describe('ReadPageSession limits each resumed page', () => {
  it.each([
    { current: 100, limit: 40, why: 'an unchanged grant leaves the session remainder' },
    { current: 20, limit: 20, why: 'a narrower grant is the ceiling of the page' },
    { current: 500, limit: 40, why: 'a wider grant does not extend the session' },
  ])('allows $limit records on a page under a grant of $current after 60 of 100 are spent: $why', async ({ current, limit }) => {
    expect((await session(100, 60)).pageRecordLimit(records(current))).toBe(limit);
  });

  it.each([
    { current: 20, limited: true },
    { current: 40, limited: false },
    { current: 500, limited: false },
  ])('says whether a grant of $current, not the 40 records the session has left, limits the page: $limited', async ({ current, limited }) => {
    expect((await session(100, 60)).grantLimits(records(current))).toBe(limited);
  });

  it('allows no record on a page once the session has spent its whole first grant, whatever the new grant', async () => {
    const spent = await session(100, 100);

    expect(spent.pageRecordLimit(records(500))).toBe(0);
    expect(spent.remainingRecords()).toBe(0);
  });

  it('has no grant of 0 records: a withdrawn grant is a denial, which refuses the resume', () => {
    expect(() => records(0)).toThrow(ReadBudgetError);
  });

  it('keeps the first grant and the incurred cost when a page advances the session', async () => {
    const first = await session(100, 60);
    const next = first.next(first.spent.withPage({ records: 20, bytes: 0 }), ConeNeighbourhoodCursor.START);

    expect(next.budget.records).toBe(100);
    expect(next.spent.records).toBe(80);
    expect(next.pageRecordLimit(records(500))).toBe(20);
    expect(next.pageRecordLimit(records(5))).toBe(5);
  });
});
