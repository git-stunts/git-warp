import { CompletedObservationReceipt, ContinuedCoverage, Optic, OpticEdgeReading, PageSize, type Warp } from '../../index.ts';
import { COMMENT_LABEL, THREAD_LABEL, commentNode, documentNode, threadNode } from './MarginCorpus.ts';
import { Margins, MarginsUnavailable, type MarginsRead } from './Margins.ts';
import MarginReadError from './MarginReadError.ts';
import { MARGIN_OBSERVER, MARGIN_PURPOSE } from './WitnessAccess.ts';

const PAGE_LIMIT = PageSize.of(100);
const PAGE_COUNT_LIMIT = 100;

export default class MarginReader {
  readonly #optic;

  constructor(warp: Warp) {
    this.#optic = Optic(warp.forObserver(MARGIN_OBSERVER)).forPurpose(MARGIN_PURPOSE);
  }

  async margins(documentId: string): Promise<MarginsRead> {
    const threads = await this.#neighbors(documentNode(documentId), THREAD_LABEL, 'thread:');
    if (threads instanceof MarginsUnavailable) {
      return threads;
    }
    const comments = new Map<string, readonly string[]>();
    for (const threadId of threads) {
      const page = await this.#neighbors(threadNode(threadId), COMMENT_LABEL, commentNode(''));
      if (page instanceof MarginsUnavailable) {
        return page;
      }
      comments.set(threadId, page);
    }
    return new Margins(documentId, comments);
  }

  async #neighbors(subject: string, label: string, prefix: string): Promise<readonly string[] | MarginsUnavailable> {
    const initial = this.#optic.node(subject).edgesAround().page(PAGE_LIMIT);
    let query = initial;
    const neighbors = new Set<string>();
    for (let page = 0; page < PAGE_COUNT_LIMIT; page++) {
      const observation = await query.read();
      for await (const edge of observation) {
        if (!(edge instanceof OpticEdgeReading)) throw new MarginReadError('expected an edge reading');
        if (!edge.present || edge.from !== subject || edge.label !== label) continue;
        if (!edge.to.startsWith(prefix)) throw new MarginReadError('unexpected margins target ' + edge.to);
        const target = edge.to.slice(prefix.length);
        if (neighbors.has(target)) throw new MarginReadError('a margins read repeated a neighbour identity');
        neighbors.add(target);
      }
      const receipt = await observation.receipt;
      if (!(receipt instanceof CompletedObservationReceipt)) {
        return new MarginsUnavailable(receipt.observer, receipt.status, receipt.cause ?? receipt.status);
      }
      if (!(receipt.coverage instanceof ContinuedCoverage)) return [...neighbors];
      query = initial.resume(receipt.coverage.continuation);
    }
    throw new MarginReadError('the bounded margins page reserve is exhausted');
  }
}
