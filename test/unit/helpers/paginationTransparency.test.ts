import { describe, expect, it } from 'vitest';
import CompletedObservationReceipt from '../../../src/domain/api/CompletedObservationReceipt.ts';
import OpticEdgeReading from '../../../src/domain/api/OpticEdgeReading.ts';
import OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import type OpticReceipt from '../../../src/domain/api/OpticReceipt.ts';
import PageContinuation from '../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../src/domain/api/PageSize.ts';
import PageSizeContinuedCoverage from '../../../src/domain/api/PageSizeContinuedCoverage.ts';
import ReadAccounting from '../../../src/domain/api/ReadAccounting.ts';
import { expectPaginationTransparent, readEveryPage, type PagedQuestion } from '../../helpers/paginationTransparency.ts';

/** The pagination transparency witness reads every page, and fails a read whose pages disagree. */
const READ = { graph: 'g', observer: 'person:reader', purpose: 'tasks:display:1', question: 'node.traverse/v1', records: 0 };

function edge(to: string): OpticEdgeReading {
  return new OpticEdgeReading({ from: 'a', to, label: 'links', present: true });
}

/** One page: its readings, then a receipt that continues when `continued` is true. */
function observation(readings: readonly OpticEdgeReading[], continued: boolean, page: number): OpticObservation {
  const aggregate = new ReadAccounting({ pages: page, records: 0, bytes: 0 });
  const receipt: OpticReceipt = continued
    ? new CompletedObservationReceipt({ ...READ, aggregate, coverage: new PageSizeContinuedCoverage({ continuation: new PageContinuation(), pageSize: PageSize.of(1) }) })
    : new CompletedObservationReceipt({ ...READ, aggregate });
  return new OpticObservation({
    async *readings() {
      yield* readings;
      return await Promise.resolve(receipt);
    },
    cancelled: () => receipt,
    failed: () => receipt,
  });
}

/** A paged read of `edges` in pages of `size`, or a read whose pages never end. */
function pagedEdges(edges: readonly string[], size: number): PagedQuestion {
  let next = 0;
  const pageAt = async (): Promise<OpticObservation> => {
    const start = next * size;
    next += 1;
    const slice = edges.slice(start, start + size).map(edge);
    return await Promise.resolve(observation(slice, start + size < edges.length, next));
  };
  return { first: pageAt, resume: pageAt };
}

describe('pagination transparency witness', () => {
  it('reads every page in order until a page has no continuation', async () => {
    const read = await readEveryPage(pagedEdges(['b', 'c', 'd'], 2), 10);

    expect(read.pages.map((page) => page.length)).toEqual([2, 1]);
    expect(read.receipts).toHaveLength(2);
  });

  it('stops after the page limit, so a read that never ends cannot hang the test', async () => {
    const endless: PagedQuestion = { first: async () => await Promise.resolve(observation([edge('b')], true, 1)), resume: async () => await Promise.resolve(observation([edge('b')], true, 1)) };

    const read = await readEveryPage(endless, 3);

    expect(read.pages).toHaveLength(3);
  });

  it('returns the joined readings when every page size agrees', async () => {
    const edges = ['b', 'c', 'd', 'e'];

    const readings = await expectPaginationTransparent((pageSize) => pagedEdges(edges, pageSize.records), [1, 3]);

    expect(readings).toEqual(edges.map(edge));
  });

  it('fails when one page size loses a reading', async () => {
    const lossy = (pageSize: PageSize): PagedQuestion => pagedEdges(pageSize.records === 1 ? ['b', 'c'] : ['b', 'c', 'd'], pageSize.records);

    await expect(expectPaginationTransparent(lossy, [1, 10])).rejects.toThrow();
  });

  it('returns no readings when it compares no page size', async () => {
    expect(await expectPaginationTransparent((pageSize) => pagedEdges([], pageSize.records), [])).toEqual([]);
  });
});
