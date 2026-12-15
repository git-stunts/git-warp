import projectWitnessReading from '../../api/projectWitnessReading.ts';
import { readStorage } from './ReadOperationalFailure.ts';
import type { ReadingDescriptor } from '../../api/Reading.ts';
import type WitnessSequenceQuestion from '../../api/WitnessSequenceQuestion.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import OpticReading from '../../api/OpticReading.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import type WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import { nodeReading } from './ConeExactReader.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import readingByteSize from './ReadingByteSize.ts';

type SequenceRun = {
  readonly reportDefect: (error: Error) => void;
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

  reportDefect(error: Error): void { this.#run.reportDefect(error); }
  cancelled() { return this.#run.receipt.cancelled(this.#records, { bytes: this.#bytes }); }
  failed(cause: string) { return this.#run.receipt.failed(cause, { records: this.#records, bytes: this.#bytes }); }
  #exhausted() { return this.#run.receipt.exhausted(this.#records, undefined, this.#bytes); }

  async *readings(cancelled: () => boolean): AsyncGenerator<OpticReading, OpticReceipt, undefined> {
    const { question, receipt } = this.#run;
    for await (const reading of question.targets()) {
      const projected = await this.#project(reading.descriptor, cancelled);
      if (!(projected instanceof OpticReading)) { return projected; }
      if (cancelled()) { return this.cancelled(); }
      yield projected;
      const stop = this.#afterDelivery(cancelled);
      if (stop !== null) { return stop; }
    }
    return receipt.completed(this.#records, { bytes: this.#bytes });
  }

  #afterDelivery(cancelled: () => boolean): OpticReceipt | null {
    if (cancelled()) { return this.cancelled(); }
    const { budget } = this.#run.grant;
    return this.#records >= Math.min(budget.records, budget.work) ? this.#exhausted() : null;
  }

  #project(target: ReadingDescriptor, cancelled: () => boolean) {
    if (cancelled()) { return this.cancelled(); }
    return target.kind === 'property.get' ? this.#read(new NodePropertyQuestion(target.subject, target.key), cancelled) : this.failed('unsupported-witness-target');
  }

  async #read(target: NodePropertyQuestion, cancelled: () => boolean): Promise<OpticReading | OpticReceipt> {
    const { request, authorize } = this.#run;
    const { subject, key } = target;
    const current = await authorize(new WarpReadRequest({ ...request, subject, key, witnessScope: null }));
    if (current === null) { return this.failed('witness-target-refused'); }
    if (cancelled()) { return this.cancelled(); }
    const trace = await readStorage(() => nodeReading(subject, key, this.#run), cause => this.failed(cause));
    if (!(trace instanceof OpticReading)) { return trace; }
    this.#records++;
    if (cancelled()) { return this.cancelled(); }
    return this.#decode(trace, current.budget.bytes);
  }

  #decode(trace: OpticReading, targetBytes: number): OpticReading | OpticReceipt {
    const { question, grant } = this.#run;
    const size = readingByteSize(trace);
    if (size > Math.min(targetBytes, grant.budget.bytes - this.#traceBytes)) { return this.#exhausted(); }
    this.#traceBytes += size;
    const answer = projectWitnessReading(trace, value => question.project(value));
    const bytes = readingByteSize(answer);
    if (bytes > Math.min(targetBytes, grant.budget.bytes - this.#bytes)) { return this.#exhausted(); }
    this.#bytes += bytes;
    return answer;
  }
}
