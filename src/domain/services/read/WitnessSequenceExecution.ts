import type WitnessSequenceQuestion from '../../api/WitnessSequenceQuestion.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import OpticReading from '../../api/OpticReading.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import { nodeReading } from './ConeExactReader.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import readingByteSize from './ReadingByteSize.ts';

type SequenceRun = {
  readonly question: WitnessSequenceQuestion;
  readonly grant: WarpReadGrant;
  readonly request: WarpReadRequest;
  readonly receipt: ObservationReceipts;
  readonly basis: ConeBasis;
  readonly cone: ConeLaneBasis;
  readonly authorize: (request: WarpReadRequest) => Promise<WarpReadGrant | null>;
};

/** Charges one shared grant and asks current permission for each target before reading its record. */
export default class WitnessSequenceExecution implements OpticExecution {
  readonly #run: SequenceRun;
  #records = 0;
  #bytes = 0;
  #traceBytes = 0;

  constructor(run: SequenceRun) { this.#run = run; }

  cancelled() { return this.#run.receipt.cancelled(this.#records, { bytes: this.#bytes }); }
  failed(cause: string) { return this.#run.receipt.failed(cause, { records: this.#records, bytes: this.#bytes }); }
  #exhausted() { return this.#run.receipt.exhausted(this.#records, undefined, this.#bytes); }

  async *readings(cancelled: () => boolean): AsyncGenerator<OpticReading, OpticReceipt, undefined> {
    const { question, grant, receipt } = this.#run;
    for await (const reading of question.targets()) {
      if (cancelled()) { return this.cancelled(); }
      if (this.#records >= Math.min(grant.budget.records, grant.budget.work)) { return this.#exhausted(); }
      const target = reading.descriptor;
      if (target.kind !== 'property.get') { return this.failed('unsupported-witness-target'); }
      const projected = await this.#read(target);
      if (!(projected instanceof OpticReading)) { return projected; }
      if (cancelled()) { return this.cancelled(); }
      yield projected;
    }
    return receipt.completed(this.#records, { bytes: this.#bytes });
  }

  async #read(target: { readonly subject: string; readonly key: string }): Promise<OpticReading | OpticReceipt> {
    const { request, grant, authorize, question } = this.#run;
    const current = await authorize(new WarpReadRequest({ ...request, ...target, witnessScope: null }));
    if (current === null) { return this.failed('witness-target-refused'); }
    if (Math.min(current.budget.records, current.budget.work) < 1) { return this.#exhausted(); }
    const trace = await nodeReading(target.subject, target.key, this.#run);
    this.#records++;
    const size = readingByteSize(trace);
    if (size > Math.min(current.budget.bytes, grant.budget.bytes - this.#traceBytes)) { return this.#exhausted(); }
    this.#traceBytes += size;
    const answer = new OpticReading({ ...trace, value: question.project(trace.value) });
    const bytes = readingByteSize(answer);
    if (bytes > Math.min(current.budget.bytes, grant.budget.bytes - this.#bytes)) { return this.#exhausted(); }
    this.#bytes += bytes;
    return answer;
  }
}
