import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, Coordinate, ObserverIdentity, Optic, PageSize, Purpose, RefusedObservationReceipt } from '../../../index.ts';
import type { OpticEdgeReading, OpticObservation, OpticQuery, OpticReceipt, PageContinuation, Warp } from '../../../index.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import RuntimeHost from '../../../src/domain/RuntimeHost.ts';
import { edgeReadingOf } from '../../helpers/opticAnswers.ts';
import { composed, disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/** #1052, decision D1: `edgesAround` pages through a node's edges with explicit continuation and aggregate accounting. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function drained(observation: OpticObservation): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

/** `project` links to five tasks. */
async function project(warp: Warp): Promise<void> {
  const tasks = ['a', 'b', 'c', 'd', 'e'];
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'project' }),
    ...tasks.map((task) => intent.node.add({ subject: `task:${task}` })),
    ...tasks.map((task) => intent.edge.add({ from: 'project', to: `task:${task}`, label: 'has' })),
  ]));
}

function around(warp: Warp): OpticQuery {
  return Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('project').edgesAround().page(PageSize.of(2));
}

describe('Optic edgesAround pages through Warp', () => {
  it('reads a 3-page neighbourhood and reports the aggregate across pages, with no whole-state materialization', async () => {
    const warp = await open(await repository());
    await project(warp);
    const materialize = vi.spyOn(RuntimeHost.prototype, 'materialize');
    const query = around(warp);

    const first = await drained(await query.read());
    const second = await drained(await query.resume(continuationOf(first.receipt)).read());
    const third = await drained(await query.resume(continuationOf(second.receipt)).read());

    expect([first, second, third].map((page) => page.readings.length)).toEqual([2, 2, 1]);
    expect(new Set([first, second, third].flatMap((page) => page.readings.map((reading) => reading.to))).size).toBe(5);
    expect(third.receipt instanceof CompletedObservationReceipt ? third.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    const records = [first, second, third].map((page) => page.receipt.records);
    expect(third.receipt.aggregate).toMatchObject({ pages: 3, records: records[0]! + records[1]! + records[2]!, bytes: 0 });
    expect(materialize).not.toHaveBeenCalled();
  });

  it('retains distinct Coordinates at the same basis across a resumed neighbourhood', async () => {
    const path = await repository();
    const warp = await open(path);
    await project(warp);
    const query = around(warp).withCoordinate();
    const first = await drained(await query.read());
    expect(first.receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate) });
    const continuation = continuationOf(first.receipt);
    retained(await warp.as('alice').execute(intent.node.remove({ subject: 'project' })));
    const second = await drained(await query.resume(continuation).read());
    expect(second.readings).toHaveLength(2);
    expect(second.receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate), aggregate: { pages: 2 } });
    assert(first.receipt instanceof CompletedObservationReceipt);
    assert(second.receipt instanceof CompletedObservationReceipt);
    assert(first.receipt.coordinate instanceof Coordinate);
    assert(second.receipt.coordinate instanceof Coordinate);
    const coordinates = [first.receipt.coordinate, second.receipt.coordinate];
    expect(first.receipt.coordinate.toString()).not.toBe(second.receipt.coordinate.toString());
    await warp.close();
    const reopened = await composed(path);
    try {
      const custody = await reopened.openCustody();
      const bases: string[] = [];
      for (const saved of coordinates) {
        const coordinate = ObservationCoordinate.parse(saved.toString());
        assert(coordinate !== null, 'Missing page Coordinate');
        const resolved = await custody.resolve(coordinate);
        assert(resolved instanceof ResolvedObservation, 'Missing retained page evidence');
        bases.push(resolved.preparation.bindings.basis);
      }
      expect(bases[1]).toBe(bases[0]);
    } finally {
      await reopened.close();
    }
  });

  it('cancels a retained neighbourhood after the first reading with the charged counts', async () => {
    const warp = await open(await repository());
    await project(warp);
    const observation = await around(warp).withCoordinate().read();
    const iterator = observation[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(false);
    const cancelled = await observation.cancel();
    expect(cancelled).toMatchObject({ status: 'cancelled' });
    expect(cancelled.records).toBeGreaterThan(0);
    expect(await observation.receipt).toBe(cancelled);
  });

  it('refuses a resume after the Warp closes, and a second resume of one continuation', async () => {
    const warp = await open(await repository());
    await project(warp);
    const query = around(warp);
    const first = await drained(await query.read());
    const continuation = continuationOf(first.receipt);
    await drained(await query.resume(continuation).read());

    const again = await drained(await query.resume(continuation).read());
    const second = await drained(await query.read());
    await warp.close();
    const afterClose = await drained(await query.resume(continuationOf(second.receipt)).read());

    expect(again.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(again.receipt.cause).toBe('continuation-consumed');
    expect(afterClose.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(afterClose.receipt.cause).toBe('continuation-session-closed');
    await expect(query.read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  });
});
