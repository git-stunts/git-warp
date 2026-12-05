import { expect } from 'vitest';
import CompleteCoverage from '../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../src/domain/api/ContinuedCoverage.ts';
import type { OpticAnswer } from '../../src/domain/api/OpticAnswer.ts';
import type OpticObservation from '../../src/domain/api/OpticObservation.ts';
import type OpticReceipt from '../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../src/domain/api/PageContinuation.ts';
import PageSize from '../../src/domain/api/PageSize.ts';

/** The page sizes the pagination transparency law compares (#1052, traversal ruling 2). */
export const TRANSPARENCY_PAGE_SIZES: readonly number[] = Object.freeze([1, 10, 100]);

/** The most pages the witness reads at one size; a read with more fails instead of hanging. */
const MAX_PAGES = 10_000;

/** Every page of one paged read: the readings of each page, in order, and each page's receipt. */
export type PagedRead = {
  readonly pages: readonly (readonly OpticAnswer[])[];
  readonly receipts: readonly OpticReceipt[];
};

/** How a test asks one paged question: its first page, and the page a continuation resumes. */
export type PagedQuestion = {
  readonly first: () => Promise<OpticObservation>;
  readonly resume: (continuation: PageContinuation) => Promise<OpticObservation>;
};

/** The continuation of a page with more pages after it, or null when the page ends the read. */
function continuationOf(receipt: OpticReceipt): PageContinuation | null {
  if (receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage) {
    return receipt.coverage.continuation;
  }
  return null;
}

async function drained(observation: OpticObservation): Promise<{ readonly readings: OpticAnswer[]; readonly receipt: OpticReceipt }> {
  const readings: OpticAnswer[] = [];
  for await (const reading of observation) {
    readings.push(reading);
  }
  return { readings, receipt: await observation.receipt };
}

/**
 * Reads the first page and then each continuation until a page has none. It stops after
 * `maxPages`, so a read that never ends fails the test instead of hanging it.
 */
export async function readEveryPage(question: PagedQuestion, maxPages: number): Promise<PagedRead> {
  const pages: OpticAnswer[][] = [];
  const receipts: OpticReceipt[] = [];
  let page = await drained(await question.first());
  for (;;) {
    pages.push(page.readings);
    receipts.push(page.receipt);
    const continuation = continuationOf(page.receipt);
    if (continuation === null || pages.length >= maxPages) {
      return { pages, receipts };
    }
    page = await drained(await question.resume(continuation));
  }
}

/**
 * The pagination transparency law (#1052, traversal ruling 2): for one question, one captured
 * basis and enough authorization, the readings of every page joined in order are the same at
 * each page size: concat(pageSize = 1) ≡ concat(10) ≡ concat(100). No page holds more than its
 * size, every page but the last continues, and the last is complete. `ask` gives the paged
 * question at a page size; any paginated Optic read can use this witness. Returns the readings.
 */
export async function expectPaginationTransparent(ask: (pageSize: PageSize) => PagedQuestion, sizes: readonly number[] = TRANSPARENCY_PAGE_SIZES): Promise<readonly OpticAnswer[]> {
  const joined: OpticAnswer[][] = [];
  for (const size of sizes) {
    const read = await readEveryPage(ask(PageSize.of(size)), MAX_PAGES);
    const last = read.receipts.at(-1);
    expect(read.pages.every((page) => page.length <= size)).toBe(true);
    expect(read.receipts.slice(0, -1).every((receipt) => continuationOf(receipt) !== null)).toBe(true);
    expect(last instanceof CompletedObservationReceipt ? last.coverage : last).toBe(CompleteCoverage.INSTANCE);
    joined.push(read.pages.flat());
  }
  for (const readings of joined) {
    expect(readings).toEqual(joined[0]);
  }
  return joined[0] ?? [];
}
