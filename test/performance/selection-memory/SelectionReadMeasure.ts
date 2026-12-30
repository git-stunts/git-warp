import process from 'node:process';
import CompleteCoverage from '../../../src/domain/api/CompleteCoverage.ts';
import SelectionDirectoryLayout from '../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeFrontier from '../../../src/domain/services/cone/ConeFrontier.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import type ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionPager from '../../../src/domain/services/read/ConeSelectionPager.ts';
import ReadMeter from '../../../src/domain/services/read/ReadMeter.ts';
import type { PageEnd } from '../../../src/domain/services/read/ReadPager.ts';
import SelectionCursor from '../../../src/domain/services/read/SelectionCursor.ts';
import type SelectionPlan from '../../../src/domain/services/read/SelectionPlan.ts';
import type ConeRecordStorePort from '../../../src/ports/ConeRecordStorePort.ts';
import coneBasisFixture from '../../helpers/coneBasisFixture.ts';

/** The elements of one page, and what the observer of a page may spend: more than a page costs. */
const PAGE_SIZE = 1_000;
const AMPLE = 1_000_000_000;

/** What paging through one whole selection gave and held (#816 S4). */
export type SelectionReadResult = {
  readonly selection: string;
  readonly expected: number;
  readonly selected: number;
  readonly pages: number;
  readonly peakRssBytes: number;
  readonly peakHeapUsedBytes: number;
  readonly peakArrayBuffersBytes: number;
};

/**
 * Pages through a selection to its end, as `nodesWith` and `edgesWith` do, and keeps the count of
 * its elements and the highest memory use at an element, never the elements.
 */
export default class SelectionReadMeasure {
  readonly #store: ConeRecordStorePort;
  readonly #root: ConeRoot;

  constructor(store: ConeRecordStorePort, root: ConeRoot) {
    this.#store = store;
    this.#root = root;
    Object.freeze(this);
  }

  async run<Reading>(selection: string, plan: SelectionPlan<Reading>, expected: number): Promise<SelectionReadResult> {
    const directory = SelectionDirectoryLayout.CURRENT;
    const pager = new ConeSelectionPager({ cone: { reader: new ConeReader(this.#store, directory), directory }, basis: coneBasisFixture(this.#root, ConeFrontier.empty()), plan });
    const seen = { selected: 0, pages: 0, peakRssBytes: 0, peakHeapUsedBytes: 0, peakArrayBuffersBytes: 0 };
    let end: PageEnd<SelectionCursor> = SelectionCursor.START;
    while (end instanceof SelectionCursor) {
      const page = pager.page(end, PAGE_SIZE, new ReadMeter(AMPLE, AMPLE));
      let next = await page.next();
      while (next.done !== true) {
        seen.selected += 1;
        sample(seen);
        next = await page.next();
      }
      seen.pages += 1;
      sample(seen);
      end = next.value;
    }
    if (end !== CompleteCoverage.INSTANCE) {
      throw new RangeError(`the selection ${selection} stopped before its end`);
    }
    return { selection, expected, ...seen };
  }
}

function sample(seen: { peakRssBytes: number; peakHeapUsedBytes: number; peakArrayBuffersBytes: number }): void {
  const usage = process.memoryUsage();
  seen.peakRssBytes = Math.max(seen.peakRssBytes, usage.rss);
  seen.peakHeapUsedBytes = Math.max(seen.peakHeapUsedBytes, usage.heapUsed);
  seen.peakArrayBuffersBytes = Math.max(seen.peakArrayBuffersBytes, usage.arrayBuffers);
}
