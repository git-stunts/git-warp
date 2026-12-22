import { describe, expect, it, vi } from 'vitest';
import authorizeWarpRead from '../../../../../src/domain/services/read/authorizeWarpRead.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RefusedObservationReceipt from '../../../../../src/domain/api/RefusedObservationReceipt.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1052, traversal ruling 4: the port sees the whole aperture on every page, and a grant that
 * authorizes less than the requested aperture refuses the read before anything is read. Effective
 * aperture = requested aperture ∩ authorized aperture.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

/** Gives each read in turn the next decision of `decisions`; the last one repeats. */
const WIDE = TraversalAperture.of({ origin: 'a', maxDepth: 10, direction: TraversalDirection.BOTH });

class Access extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  records = 1000;
  readonly #decisions: readonly (TraversalAperture | null | 'deny')[];

  constructor(decisions: readonly (TraversalAperture | null | 'deny')[] = [WIDE]) {
    super();
    this.#decisions = decisions;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied> {
    const decision = this.#decisions[Math.min(this.asked.length, this.#decisions.length - 1)] ?? null;
    this.asked.push(request);
    if (decision === 'deny') {
      return Promise.resolve(new WarpAccessDenied('revoked'));
    }
    const budget = ReadBudget.of({ records: this.records, bytes: 4096, work: 1 });
    const fields = { authority: 'reader', budget };
    return Promise.resolve(decision === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture: decision }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

type Page = { readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

/** `a` links to `b` and `c`; `b` links to `d` with label `secret`. */
type HiddenScope = 'label' | 'incoming' | 'outgoing' | 'depth';

const HIDDEN_ENDS: Readonly<Record<HiddenScope, { readonly from: string; readonly to: string }>> = {
  label: { from: 'a', to: 'd' },
  incoming: { from: 'd', to: 'a' },
  outgoing: { from: 'a', to: 'd' },
  depth: { from: 'b', to: 'd' },
};

function feed(hidden = 0, exclusion: HiddenScope = 'label'): MemoryConeFeed {
  const graph = new MemoryConeFeed('graph');
  let counter = 0;
  const ops: PatchOp[] = ['a', 'b', 'c', 'd'].map((node) => new NodeAdd(node, new Dot('alice', ++counter)));
  ops.push(new EdgeAdd({ from: 'a', to: 'b', label: 'links', dot: new Dot('alice', ++counter) }));
  const ends = HIDDEN_ENDS[exclusion];
  for (let edge = 0; edge < hidden; edge += 1) {
    ops.push(new EdgeAdd({ ...ends, label: `hidden-${edge}`, dot: new Dot('alice', ++counter) }));
  }
  ops.push(new EdgeAdd({ from: 'a', to: 'c', label: 'links', dot: new Dot('alice', ++counter) }));
  ops.push(new EdgeAdd({ from: 'b', to: 'd', label: 'secret', dot: new Dot('alice', ++counter) }));
  graph.append('alice', ops);
  return graph;
}

/** The executor, and how many times it opened the cone. */
function setup(access: Pick<WarpAccessPort, 'authorizeRead'>, hidden = 0, exclusion: HiddenScope = 'label'): { readonly executor: ConeReadExecutor; readonly opened: () => number } {
  const store = new InMemoryConeRecordStore();
  const patches = feed(hidden, exclusion);
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: patches });
  let opened = 0;
  const executor = new ConeReadExecutor({ graph: 'graph', access, captureTraversal: async () => await captureMemoryConeBasis('graph', store, patches), cone: async () => { opened += 1; return await Promise.resolve(basis); } });
  return { executor, opened: () => opened };
}

function aperture(bounds: { readonly maxDepth: number; readonly direction?: TraversalDirection; readonly labels?: readonly string[]; readonly origin?: string }): TraversalAperture {
  return TraversalAperture.of({ origin: 'a', ...bounds });
}

function question(asked: TraversalAperture, size = 100): TraversalQuestion {
  return new TraversalQuestion(asked, PageSize.of(size));
}

async function page(executor: ConeReadExecutor, asked: TraversalQuestion, continuation: PageContinuation | null = null): Promise<Page> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: asked, continuation });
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

const NOT_AUTHORIZED = 'access-denied: the grant authorizes less than the requested traversal aperture';
const CAPTURE_UNAVAILABLE = 'captured-traversal-basis-unavailable';
const LABEL_GRANT_UNAVAILABLE = 'access-denied: traversal grants restricted by edge label are unavailable';

/** What the observer sees of a page, without the identity of its continuation. */
function publicTrace({ readings, receipt }: Page): object {
  return {
    readings, status: receipt.status, records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate,
    coverage: receipt instanceof CompletedObservationReceipt ? receipt.coverage.constructor.name : null,
  };
}

describe('Shipped traversal noninterference', () => {
  const HIDDEN = [1, 50, 500, 3_000];
  const BUDGETS = [1, 2, 3, 4, 5, 1_000];
  const SIZES = [1, 10, 100];
  const guard = (access: Access): Pick<WarpAccessPort, 'authorizeRead'> => ({ authorizeRead: (request: WarpReadRequest) => authorizeWarpRead(access, request) });

  it.each([
    { exclusion: 'incoming' as const, direction: TraversalDirection.OUT, to: ['b', 'c'] },
    { exclusion: 'outgoing' as const, direction: TraversalDirection.IN, to: [] },
    { exclusion: 'depth' as const, direction: TraversalDirection.BOTH, to: ['b', 'c'] },
    { exclusion: 'label' as const, direction: TraversalDirection.BOTH, labels: ['links'], to: ['b', 'c'] },
  ])('keeps the public trace independent of hidden adjacency for $exclusion and $direction.name under a grant of every label', async ({ exclusion, direction, labels, to }) => {
    const bounds = { direction, ...(labels === undefined ? {} : { labels }) };
    // The grant authorizes every label; a label filter is the question's.
    const access = new Access([aperture({ maxDepth: 1, direction })]);
    const baseline = setup(guard(access), 0, exclusion);
    const changed = HIDDEN.map((hidden) => setup(guard(access), hidden, exclusion));

    for (const records of BUDGETS) {
      access.records = records;
      for (const size of SIZES) {
        const zero = question(aperture({ maxDepth: 0, ...bounds }), size);
        const positive = question(aperture({ maxDepth: 1, ...bounds }), size);
        const complete = await page(baseline.executor, zero);
        const walked = await page(baseline.executor, positive);

        expect(complete).toMatchObject({ readings: [], receipt: { status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 0, bytes: 0 } });
        // The origin, then one record for each reading: the full walk needs 1 + readings.
        const affordable = Math.min(to.length, Math.max(0, records - 1), size);
        expect(walked.readings.map((reading) => reading.to)).toEqual(to.slice(0, affordable));
        expect(walked.receipt.records).toBe(Math.min(records, 1 + affordable));
        expect(walked.receipt.status).toBe(records >= 1 + to.length || affordable === size ? 'completed' : 'budget-exhausted');
        for (const { executor } of changed) {
          expect(await page(executor, zero)).toEqual(complete);
          expect(publicTrace(await page(executor, positive))).toEqual(publicTrace(walked));
        }
      }
    }
  });

  it('refuses a positive-depth traversal under a label-restricted grant before opening a cone, for every hidden count', async () => {
    const restricted = aperture({ maxDepth: 1, direction: TraversalDirection.BOTH, labels: ['links'] });
    const access = new Access([restricted]);
    const fixtures = [0, ...HIDDEN].map((hidden) => setup(guard(access), hidden, 'label'));

    for (const records of BUDGETS) {
      access.records = records;
      for (const { executor } of fixtures) {
        expect(await page(executor, question(aperture({ maxDepth: 0, direction: TraversalDirection.BOTH, labels: ['links'] }))))
          .toMatchObject({ readings: [], receipt: { status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 0, bytes: 0 } });
        expect(await page(executor, question(restricted, 1)))
          .toMatchObject({ readings: [], receipt: { status: 'refused', cause: LABEL_GRANT_UNAVAILABLE, records: 0, bytes: 0 } });
      }
    }
    expect(fixtures.map(({ opened }) => opened())).toEqual([0, 0, 0, 0, 0]);
  });

  it('refuses a held continuation whose new grant is restricted by label, with its prior accounting and captured revision', async () => {
    const asked = aperture({ maxDepth: 2, labels: ['links'] });
    const access = new Access([WIDE, asked]);
    const { executor, opened } = setup(guard(access));
    const first = await page(executor, question(asked, 1));

    const resumed = await page(executor, question(asked, 1), continuationOf(first.receipt));

    expect(first).toMatchObject({ readings: [{ from: 'a', to: 'b' }], receipt: { status: 'completed' } });
    expect(resumed).toMatchObject({ readings: [], receipt: { status: 'refused', cause: LABEL_GRANT_UNAVAILABLE, records: 0, aggregate: first.receipt.aggregate } });
    expect(access.asked).toHaveLength(2);
    expect(access.asked[1]?.revision).toBe(access.asked[0]?.revision);
    expect(opened()).toBe(1);
  });
});

describe('ConeReadExecutor authorizes the whole traversal aperture', () => {
  it('fails before authorization or opening a cone when capture is unavailable', async () => {
    const access = new Access();
    const cone = vi.fn(() => Promise.reject(new Error('the cone must stay closed')));
    const capture = vi.fn(() => Promise.reject(new PersistenceError('private ref detail', PersistenceError.E_REF_IO)));
    const unconfigured = new ConeReadExecutor({ graph: 'graph', access, cone });
    const unavailable = new ConeReadExecutor({ graph: 'graph', access, cone, captureTraversal: capture });

    for (const executor of [unconfigured, unavailable]) {
      const { readings, receipt } = await page(executor, question(aperture({ maxDepth: 2 })));
      expect(readings).toEqual([]);
      expect(receipt).toMatchObject({ status: 'failed', cause: CAPTURE_UNAVAILABLE, records: 0 });
    }
    expect(capture).toHaveBeenCalledOnce();
    expect(access.asked).toEqual([]);
    expect(cone).not.toHaveBeenCalled();
  });

  it.each([new Error('capture invariant'), 'non-Error capture failure'])(
    'keeps an unexpected capture failure visible to the caller', async (failure) => {
      const access = new Access();
      const cone = vi.fn(() => Promise.reject(new Error('the cone must stay closed')));
      const executor = new ConeReadExecutor({ graph: 'graph', access, cone, captureTraversal: () => Promise.reject(failure) });

      await expect(page(executor, question(aperture({ maxDepth: 2 })))).rejects.toBe(failure);
      expect(access.asked).toEqual([]);
      expect(cone).not.toHaveBeenCalled();
    },
  );

  it('propagates an unexpected access-port failure without opening the cone', async () => {
    const failure = new Error('access port invariant');
    const access = new Access();
    vi.spyOn(access, 'authorizeRead').mockRejectedValue(failure);
    const { executor, opened } = setup(access);

    await expect(page(executor, question(aperture({ maxDepth: 2 })))).rejects.toBe(failure);
    expect(opened()).toBe(0);
  });

  it('reports an unavailable basis when a fold cannot reach the authorized tip', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('graph');
    vi.spyOn(feed, 'writerTips').mockResolvedValue(new Map([['w1', 'f'.repeat(40)]]));
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const access = new Access();
    const capture = await CapturedConeBasis.of(new NodeCryptoAdapter(), 'graph', {
      seedRevision: null, tips: new Map([['w1', 'f'.repeat(40)]]),
    });
    const executor = new ConeReadExecutor({ graph: 'graph', access, cone: () => Promise.resolve(basis), captureTraversal: () => Promise.resolve(capture) });

    const { readings, receipt } = await page(executor, question(aperture({ maxDepth: 2 })));

    expect(readings).toEqual([]);
    expect(receipt).toMatchObject({ status: 'failed', cause: CAPTURE_UNAVAILABLE, records: 0 });
    expect(access.asked[0]?.revision).toBe(capture.identity);
  });

  it('shows the port the origin, maxDepth, direction and labels on every page, including resumes', async () => {
    const access = new Access();
    const { executor } = setup(access);
    const asked = aperture({ maxDepth: 2, direction: TraversalDirection.OUT, labels: ['secret', 'links'] });

    const first = await page(executor, question(asked, 1));
    await page(executor, question(asked, 1), continuationOf(first.receipt));

    expect(access.asked).toHaveLength(2);
    for (const request of access.asked) {
      expect(request).toMatchObject({ question: 'node.traverse/v1', subject: 'a', key: null, edge: null });
      expect(request.aperture?.equals(asked)).toBe(true);
      expect(request.revision).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  it('refuses a point grant before opening the cone', async () => {
    const { executor, opened } = setup(new Access([null]));
    const { readings, receipt } = await page(executor, question(aperture({ maxDepth: 2 })));

    expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(receipt.records).toBe(0);
    expect(readings).toEqual([]);
    expect(opened()).toBe(0);
  });

  it('refuses an invalid aperture returned by a JavaScript access port before opening the cone', async () => {
    const access = new class extends Access {
      override authorizeRead(): Promise<WarpTraversalReadGrant> {
        const budget = ReadBudget.of({ records: 1000, bytes: 4096, work: 1 });
        return Promise.resolve(new WarpTraversalReadGrant({
          authority: 'reader', budget,
          // @ts-expect-error Test the runtime response to an invalid JavaScript grant.
          aperture: { origin: 'a', maxDepth: 2 },
        }));
      }
    }();
    const { executor, opened } = setup(access);
    const { readings, receipt } = await page(executor, question(aperture({ maxDepth: 2 })));

    expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(receipt.records).toBe(0);
    expect(readings).toEqual([]);
    expect(opened()).toBe(0);
  });

  it('evaluates a request covered by an explicit wider aperture', async () => {
    const wider = aperture({ maxDepth: 5, direction: TraversalDirection.BOTH });
    const { readings, receipt } = await page(setup(new Access([wider])).executor, question(aperture({ maxDepth: 2 })));

    expect(readings.map((reading) => reading.to)).toEqual(['b', 'c', 'd']);
    expect(receipt instanceof CompletedObservationReceipt ? receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
  });

  it.each([0, 1, 50, 500, 3_000])('refuses a label-restricted grant before opening a cone with %s excluded edges', async (hidden) => {
    const restricted = aperture({ maxDepth: 2, labels: ['links'] });
    const { executor, opened } = setup(new Access([restricted]), hidden);
    const { readings, receipt } = await page(executor, question(restricted, 1));

    expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(receipt.records).toBe(0);
    expect(readings).toEqual([]);
    expect(opened()).toBe(0);
  });

  it.each([
    { why: 'a smaller depth', authorized: aperture({ maxDepth: 1 }) },
    { why: 'another direction', authorized: aperture({ maxDepth: 2, direction: TraversalDirection.IN }) },
    { why: 'another origin', authorized: aperture({ maxDepth: 2, origin: 'b' }) },
  ])('refuses before reading when the grant authorizes $why, rather than truncating the walk', async ({ authorized }) => {
    const { executor, opened } = setup(new Access([authorized]));

    const { readings, receipt } = await page(executor, question(aperture({ maxDepth: 2 })));

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(receipt).toMatchObject({ cause: NOT_AUTHORIZED, records: 0 });
    expect(opened()).toBe(0);
  });

  it('refuses a resume whose new grant narrows the aperture, and keeps what the session spent', async () => {
    const { executor } = setup(new Access([WIDE, aperture({ maxDepth: 1 })]));
    const asked = question(aperture({ maxDepth: 2 }), 1);

    const first = await page(executor, asked);
    const second = await page(executor, asked, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(second.receipt).toMatchObject({ cause: NOT_AUTHORIZED, records: 0, aggregate: first.receipt.aggregate });
  });

  it('refuses a resumed traversal when the new grant omits traversal authority', async () => {
    const { executor, opened } = setup(new Access([WIDE, null]));
    const asked = question(aperture({ maxDepth: 2 }), 1);

    const first = await page(executor, asked);
    const second = await page(executor, asked, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 0, aggregate: first.receipt.aggregate });
    expect(second.readings).toEqual([]);
    expect(opened()).toBe(1);
  });

  it('refuses a resume after access is revoked', async () => {
    const { executor } = setup(new Access([WIDE, 'deny']));
    const asked = question(aperture({ maxDepth: 2 }), 1);

    const first = await page(executor, asked);
    const second = await page(executor, asked, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(second.receipt.cause).toBe('access-denied: revoked');
  });

  it.each([
    { why: 'a deeper horizon', changed: aperture({ maxDepth: 3 }) },
    { why: 'another direction', changed: aperture({ maxDepth: 2, direction: TraversalDirection.BOTH }) },
    { why: 'a label filter', changed: aperture({ maxDepth: 2, labels: ['links'] }) },
  ])('refuses a continuation that asks $why than the first page', async ({ changed }) => {
    const { executor } = setup(new Access());

    const first = await page(executor, question(aperture({ maxDepth: 2 }), 1));
    const resumed = await page(executor, question(changed, 1), continuationOf(first.receipt));

    expect(resumed.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(resumed.receipt.cause).toBe('continuation-binding-mismatch');
  });

  it('keeps excluded edges out of readings under a grant that authorizes every label', async () => {
    const { executor } = setup(new Access());

    const filtered = await page(executor, question(aperture({ maxDepth: 3, labels: ['links'] })));

    expect(filtered.readings.map((reading) => `${reading.from}>${reading.to}:${reading.label}@${String(reading.depth)}`)).toEqual(['a>b:links@1', 'a>c:links@1']);
  });
});
