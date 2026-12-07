import { describe, expect, it } from 'vitest';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import type PageSize from '../../../../../src/domain/api/PageSize.ts';
import type PagedOpticQuestion from '../../../../../src/domain/api/PagedOpticQuestion.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import { expectPaginationTransparent, type PagedQuestion } from '../../../../helpers/paginationTransparency.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1052, traversal ruling 2, the pagination transparency law: for one question, one captured
 * basis and enough authorization, concat(pageSize = 1) ≡ concat(10) ≡ concat(100).
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

class Access extends WarpAccessPort {
  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    const fields = { authority: 'reader', budget: ReadBudget.of({ records: 1_000_000, bytes: 4096, work: 1 }) };
    const aperture = TraversalAperture.of({ origin: 'n0', maxDepth: 4, direction: TraversalDirection.BOTH });
    return Promise.resolve(request.aperture === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

/**
 * A graph of `size` nodes `n0`..`n(size-1)`. Node `i` links to `(i * 3 + 1) % size`,
 * `(i * 7 + 2) % size` and itself every fifth node, so it has cycles, converging paths,
 * self-loops and a hub `n0` whose neighbourhood spans several pages.
 */
function tangle(size: number): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  let counter = 0;
  const ops: PatchOp[] = [];
  for (let i = 0; i < size; i += 1) {
    ops.push(new NodeAdd(`n${i}`, new Dot('alice', ++counter)));
  }
  const link = (from: number, to: number, label: string): void => {
    ops.push(new EdgeAdd({ from: `n${from}`, to: `n${to}`, label, dot: new Dot('alice', ++counter) }));
  };
  for (let i = 0; i < size; i += 1) {
    link(i, (i * 3 + 1) % size, 'next');
    link(i, (i * 7 + 2) % size, 'jump');
    if (i % 5 === 0) {
      link(i, i, 'self');
    }
  }
  for (let i = 1; i < size; i += 2) {
    link(0, i, 'hub');
  }
  feed.append('alice', ops);
  return feed;
}

function executor(): ConeReadExecutor {
  const store = new InMemoryConeRecordStore();
  const feed = tangle(40);
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
  const ready = basis.advance().then(() => basis);
  return new ConeReadExecutor({ graph: 'graph', access: new Access(), captureTraversal: async () => { await ready; return await captureMemoryConeBasis('graph', store, feed); }, cone: async () => await ready });
}

/** The paged question `make(pageSize)` asks of one executor, so every page size reads one basis. */
function paged(reader: ConeReadExecutor, make: (pageSize: PageSize) => PagedOpticQuestion): (pageSize: PageSize) => PagedQuestion {
  return (pageSize) => {
    const question = make(pageSize);
    return {
      first: async () => await reader.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question }),
      resume: async (continuation: PageContinuation) => await reader.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation }),
    };
  };
}

describe('Paginated Optic reads obey the pagination transparency law', () => {
  it.each([
    { direction: TraversalDirection.OUT, labels: undefined },
    { direction: TraversalDirection.IN, labels: undefined },
    { direction: TraversalDirection.BOTH, labels: undefined },
    { direction: TraversalDirection.BOTH, labels: ['next', 'self'] },
  ])('joins traversal pages of every size into one answer ($direction.name, labels $labels)', async ({ direction, labels }) => {
    const reader = executor();
    const aperture = TraversalAperture.of({ origin: 'n0', maxDepth: 4, direction, ...(labels === undefined ? {} : { labels }) });

    const readings = (await expectPaginationTransparent(paged(reader, (pageSize) => new TraversalQuestion(aperture, pageSize)))).map(edgeReadingOf);

    // Unfiltered, the walk spans many pages of size 1 and 10; the label filter keeps a short chain.
    expect(readings.length).toBeGreaterThan(labels === undefined ? 10 : 2);
    expect(readings.every((reading) => labels === undefined || labels.includes(reading.label))).toBe(true);
    const keys = readings.map((reading) => `${reading.from}>${reading.to}:${reading.label}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(readings.every((reading) => reading.depth !== null && reading.depth >= 1 && reading.depth <= 4)).toBe(true);
  });

  it('joins edgesAround pages of every size into one answer', async () => {
    const reader = executor();

    const readings = (await expectPaginationTransparent(paged(reader, (pageSize) => new EdgesAroundQuestion('n0', pageSize)))).map(edgeReadingOf);

    expect(readings.length).toBeGreaterThan(20);
    expect(readings.every((reading) => reading.depth === null)).toBe(true);
  });
});
