import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose, ReadBudget,
  RefusedObservationReceipt, TraversalAperture, TraversalDirection, WarpReadGrant, WarpTraversalReadGrant,
} from '../../../index.ts';
import type { OpticEdgeReading, OpticObservation, OpticQuery, OpticReceipt, PageContinuation, Warp, WarpReadRequest } from '../../../index.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import { edgeReadingOf } from '../../helpers/opticAnswers.ts';
import { expectPaginationTransparent } from '../../helpers/paginationTransparency.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

/** #1052, traversal rulings (https://github.com/git-stunts/git-warp/issues/1052#issuecomment-7423771833) through the public Warp. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);
const ROOMY = ReadBudget.of({ records: 10_000, bytes: 4096, work: 1 });

afterEach(async () => {
  await disposeWarpFixtures();
});

/** Records every read request, and authorizes traversals no deeper than `maxDepth`. */
class ApertureAccess extends TestAccess {
  readonly reads: WarpReadRequest[] = [];
  readonly #maxDepth: number;

  constructor(maxDepth: number) {
    super();
    this.#maxDepth = maxDepth;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    this.reads.push(request);
    const fields = { authority: 'reader', budget: request.budget ?? ROOMY };
    const aperture = TraversalAperture.of({ origin: 'epic', maxDepth: this.#maxDepth, direction: TraversalDirection.BOTH });
    return Promise.resolve(request.aperture === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture }));
  }
}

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

/** Two writers build `epic -> story:1, story:2 -> task:a`, with `task:a -> epic` closing a cycle. */
async function backlog(warp: Warp): Promise<void> {
  retained(await warp.as('alice').execute([
    ...['epic', 'story:1', 'story:2', 'task:a'].map((subject) => intent.node.add({ subject })),
    intent.edge.add({ from: 'epic', to: 'story:1', label: 'has' }),
    intent.edge.add({ from: 'epic', to: 'story:2', label: 'has' }),
  ]));
  retained(await warp.as('bob').execute([
    intent.edge.add({ from: 'story:1', to: 'task:a', label: 'has' }),
    intent.edge.add({ from: 'story:2', to: 'task:a', label: 'has' }),
    intent.edge.add({ from: 'task:a', to: 'epic', label: 'blocks' }),
  ]));
}

function traverse(warp: Warp, bounds: { readonly maxDepth: number; readonly direction?: TraversalDirection; readonly labels?: readonly string[] }): OpticQuery {
  return Optic(warp.forObserver(READER)).forPurpose(DISPLAY).withBudget(ROOMY).node('epic').traverse(bounds);
}

function steps(readings: readonly OpticEdgeReading[]): string[] {
  return readings.map((reading) => `${reading.from}>${reading.to}@${String(reading.depth)}`);
}

describe('Optic traversal pages through Warp', () => {
  it('walks breadth-first across writers in pages, ends on the cycle, and never materializes whole state', async () => {
    const warp = await open(await repository(), {}, new ApertureAccess(5));
    await backlog(warp);
    const traps = WholeStateTraps.arm();
    try {
      const query = traverse(warp, { maxDepth: 5 }).page(PageSize.of(2));

      const first = await drained(await query.read());
      const second = await drained(await query.resume(continuationOf(first.receipt)).read());
      const third = await drained(await query.resume(continuationOf(second.receipt)).read());

      expect(steps([first, second, third].flatMap((page) => page.readings))).toEqual(['epic>story:1@1', 'epic>story:2@1', 'story:1>task:a@2', 'story:2>task:a@2', 'task:a>epic@3']);
      expect(third.receipt instanceof CompletedObservationReceipt ? third.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
      expect(third.receipt.aggregate).toMatchObject({ pages: 3, bytes: 0 });
      expect(traps.hits).toEqual([]);
    } finally {
      traps.disarm();
    }
  });

  it('obeys the pagination transparency law through the public surface', async () => {
    const warp = await open(await repository(), {}, new ApertureAccess(5));
    await backlog(warp);

    const readings = await expectPaginationTransparent((pageSize) => {
      const query = traverse(warp, { maxDepth: 3, direction: TraversalDirection.BOTH }).page(pageSize);
      return { first: async () => await query.read(), resume: async (continuation) => await query.resume(continuation).read() };
    });

    expect(readings).toHaveLength(5);
  });

  it('shows the port the whole aperture and enforces a fixed policy', async () => {
    const access = new ApertureAccess(2);
    const warp = await open(await repository(), {}, access);
    await backlog(warp);

    const allowed = await drained(await traverse(warp, { maxDepth: 2, labels: ['has'] }).read());
    const refused = await drained(await traverse(warp, { maxDepth: 3 }).read());
    const wrongOrigin = await drained(await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('story:1').traverse({ maxDepth: 2 }).read());

    expect(steps(allowed.readings)).toEqual(['epic>story:1@1', 'epic>story:2@1', 'story:1>task:a@2', 'story:2>task:a@2']);
    expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(refused.readings).toEqual([]);
    expect(wrongOrigin.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(wrongOrigin.readings).toEqual([]);
    const traversals = access.reads.filter((request) => request.question === 'node.traverse/v1');
    expect(traversals.map((request) => request.aperture?.maxDepth)).toEqual([2, 3, 2]);
    expect(traversals[0]?.aperture?.labels.labels).toEqual(['has']);
  });
});
