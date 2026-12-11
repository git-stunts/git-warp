import { ObserverIdentity, Purpose, ReadBudget, WarpReadGrant, type WarpReadRequest, WarpAccessDenied, WarpAccessPort, WarpWriteGrant, type WarpWriteRequest } from '../../index.ts';

import { MARGINS_LANE } from './MarginCorpus.ts';

export const MARGIN_OBSERVER = ObserverIdentity.of('benchmark', 'cone-showcase');
export const MARGIN_PURPOSE = Purpose.of('cone-showcase', 'read-margins', 1);
const READ_BUDGET = ReadBudget.of({ records: 32_768, bytes: 4_096, work: 32_768 });

/** Generous enough for a bulk-load patch of 50 threads; every measured save is far below it. */
const WITNESS_BUDGET = Object.freeze({ records: 100_000, bytes: 64 * 1024 * 1024, work: 1_000_000 });

/** The witness's access boundary: it grants the witness writers one fixed policy decision. */
export default class WitnessAccess extends WarpAccessPort {
  readonly #writers: ReadonlySet<string>;

  constructor(writers: readonly string[]) {
    super();
    this.#writers = new Set(writers);
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    const admitted = request.graph === MARGINS_LANE && request.observer.toString() === MARGIN_OBSERVER.toString()
      && request.purpose.toString() === MARGIN_PURPOSE.toString() && request.question === 'node.edges-around/v1'
      && (request.subject?.startsWith('document:') === true || request.subject?.startsWith('thread:') === true);
    return Promise.resolve(admitted
      ? new WarpReadGrant({ authority: 'cone-showcase-witness', budget: READ_BUDGET })
      : new WarpAccessDenied('outside the margins read grant'));
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant | WarpAccessDenied> {
    return Promise.resolve(this.#writers.has(request.writer)
      ? new WarpWriteGrant({ authority: 'cone-showcase-witness', budget: WITNESS_BUDGET })
      : new WarpAccessDenied(`the witness has no writer named ${request.writer}`));
  }
}
