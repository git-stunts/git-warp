import Coordinate from '../../api/Coordinate.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import type WarpReadGrant from '../../api/WarpReadGrant.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type CryptoPort from '../../../ports/CryptoPort.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import { hexEncode, textEncode } from '../../utils/bytes.ts';
import ObservationAdmitted from '../custody/ObservationAdmitted.ts';
import ObservationBindings from '../custody/ObservationBindings.ts';
import ObservationBudget from '../custody/ObservationBudget.ts';
import type ObservationCustodyService from '../custody/ObservationCustodyService.ts';
import type ObservationDependency from '../custody/ObservationDependency.ts';
import ObservationDependencyClaim from '../custody/ObservationDependencyClaim.ts';
import ObservationEvidenceBinding from '../custody/ObservationEvidenceBinding.ts';
import ObservationPrepared from '../custody/ObservationPrepared.ts';
import ObservationQuestion from '../custody/ObservationQuestion.ts';
import ObservationReceiptCore from '../custody/ObservationReceiptCore.ts';
import RetainedObservation from '../custody/RetainedObservation.ts';
import { digestOf } from '../custody/observationDigestOf.ts';

type ExactRun = {
  readonly request: WarpReadRequest;
  readonly grant: WarpReadGrant;
  readonly basis: string;
  readonly execution: OpticExecution;
};

/** Prepares durable support before publishing the exact answer. */
export default class RetainedExactRead {
  readonly #open: () => Promise<ObservationCustodyService>;
  readonly #crypto: CryptoPort;
  readonly #record: {
    encode(answer: OpticAnswer): Uint8Array;
    dependencies(answer: OpticAnswer): readonly ObservationDependency[];
  };

  constructor(open: () => Promise<ObservationCustodyService>, crypto: CryptoPort, record: { encode(answer: OpticAnswer): Uint8Array; dependencies(answer: OpticAnswer): readonly ObservationDependency[] }) {
    this.#open = open;
    this.#crypto = crypto;
    this.#record = record;
  }

  execution(run: ExactRun): OpticExecution {
    return { ...run.execution, readings: cancelled => this.#readings(run, cancelled) };
  }

  async *#readings(run: ExactRun, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const iterator = run.execution.readings(cancelled);
    try {
      const first = await iterator.next();
      if (first.done) { return first.value; }
      return yield* this.#retain(run, first.value, iterator, cancelled);
    } finally {
      await iterator.return(run.execution.cancelled());
    }
  }

  async *#retain(run: ExactRun, answer: OpticAnswer, iterator: ReturnType<OpticExecution['readings']>, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const dependencies = this.#record.dependencies(answer);
    const claim = await ObservationDependencyClaim.of(this.#crypto, dependencies);
    const custody = await this.#open();
    const admission = await custody.begin(await this.#bindings(run, claim));
    if (!(admission instanceof ObservationAdmitted)) { return run.execution.failed('retention-reservation-failed'); }
    let settled = false;
    try {
      const prepared = await custody.prepare(admission.attempt, { dependencies: dependencyStream(dependencies) });
      if (!(prepared instanceof ObservationPrepared)) { return run.execution.failed('retention-preparation-failed'); }
      if (cancelled()) { return run.execution.cancelled(); }
      yield answer;
      const terminal = await iterator.next();
      if (!terminal.done) { return run.execution.failed('unexpected-extra-reading'); }
      const receipt = terminal.value;
      if (cancelled()) { return run.execution.cancelled(); }
      if (!(receipt instanceof CompletedObservationReceipt)) { return receipt; }
      const core = exactCore(run.request, receipt, this.#record.encode(answer));
      const retained = await custody.settle(admission.attempt, { core, publication: null });
      if (!(retained instanceof RetainedObservation)) { return run.execution.failed('retention-settlement-failed'); }
      settled = true;
      return new CompletedObservationReceipt({ ...receipt, coordinate: Coordinate.parse(retained.coordinate.toString()) });
    } finally {
      if (!settled) { await custody.cancel(admission.attempt); }
    }
  }

  async #bindings(run: ExactRun, dependencies: ObservationDependencyClaim): Promise<ObservationBindings> {
    const { request, grant, basis } = run;
    const authority = await digestOf(this.#crypto, textEncode(grant.authority));
    const target = await digestOf(this.#crypto, textEncode(canonicalStringify(targetOf(request))));
    return new ObservationBindings({
      basis, observer: request.observer.toString(), purpose: request.purpose.toString(),
      question: new ObservationQuestion(request.question, 1), budget: new ObservationBudget(grant.budget),
      evidence: [new ObservationEvidenceBinding('authority', authority), new ObservationEvidenceBinding('dependency', target)],
      dependencies, writePremise: null,
    });
  }
}

async function* dependencyStream(dependencies: readonly ObservationDependency[]) { yield* dependencies; }

function targetOf(request: WarpReadRequest) {
  return { graph: request.graph, strandId: request.strandId, question: request.question, subject: request.subject, key: request.key, edge: request.edge };
}

function exactCore(request: WarpReadRequest, receipt: CompletedObservationReceipt, answer: Uint8Array): ObservationReceiptCore {
  const outcome = { target: targetOf(request), encodedReading: hexEncode(answer), records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate };
  return new ObservationReceiptCore({ family: 'observation', variant: 'completed', outcome: textEncode(canonicalStringify(outcome)) });
}
