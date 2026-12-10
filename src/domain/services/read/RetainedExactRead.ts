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

/** Node, property and edge reads require only records in their retained basis. */
export default class RetainedExactRead {
  readonly #open: () => Promise<ObservationCustodyService>;
  readonly #crypto: CryptoPort;
  readonly #encodeReading: (answer: OpticAnswer) => Uint8Array;

  constructor(open: () => Promise<ObservationCustodyService>, crypto: CryptoPort, encodeReading: (answer: OpticAnswer) => Uint8Array) {
    this.#open = open;
    this.#crypto = crypto;
    this.#encodeReading = encodeReading;
  }

  execution(run: ExactRun): OpticExecution {
    return { ...run.execution, readings: cancelled => this.#readings(run, cancelled) };
  }

  async *#readings(run: ExactRun, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const custody = await this.#open();
    const admission = await custody.begin(await this.#bindings(run));
    if (!(admission instanceof ObservationAdmitted)) { return run.execution.failed('retention-reservation-failed'); }
    let settled = false;
    try {
      const prepared = await custody.prepare(admission.attempt, { dependencies: noExternalDependencies() });
      if (!(prepared instanceof ObservationPrepared)) { return run.execution.failed('retention-preparation-failed'); }
      if (cancelled()) { return run.execution.cancelled(); }
      const outcome = yield* captureAnswer(run.execution, cancelled);
      if (!(outcome.receipt instanceof CompletedObservationReceipt) || cancelled()) { return outcome.receipt; }
      const core = exactCore(run.request, outcome.receipt, outcome.answer === null ? null : this.#encodeReading(outcome.answer));
      const retained = await custody.settle(admission.attempt, { core, publication: null });
      if (!(retained instanceof RetainedObservation)) { return run.execution.failed('retention-settlement-failed'); }
      settled = true;
      return new CompletedObservationReceipt({ ...outcome.receipt, coordinate: Coordinate.parse(retained.coordinate.toString()) });
    } finally {
      if (!settled) { await custody.cancel(admission.attempt); }
    }
  }

  async #bindings(run: ExactRun): Promise<ObservationBindings> {
    const { request, grant, basis } = run;
    const authority = await digestOf(this.#crypto, textEncode(grant.authority));
    const target = await digestOf(this.#crypto, textEncode(canonicalStringify(targetOf(request))));
    return new ObservationBindings({
      basis, observer: request.observer.toString(), purpose: request.purpose.toString(),
      question: new ObservationQuestion(request.question, 1), budget: new ObservationBudget(grant.budget),
      evidence: [new ObservationEvidenceBinding('authority', authority), new ObservationEvidenceBinding('dependency', target)],
      dependencies: ObservationDependencyClaim.NONE, writePremise: null,
    });
  }
}

async function* noExternalDependencies(): AsyncGenerator<never> { /* The pinned basis supplies every presence record. */ }

function targetOf(request: WarpReadRequest) {
  return { graph: request.graph, strandId: request.strandId, question: request.question, subject: request.subject, key: request.key, edge: request.edge };
}

function exactCore(request: WarpReadRequest, receipt: CompletedObservationReceipt, answer: Uint8Array | null): ObservationReceiptCore {
  const outcome = { target: targetOf(request), encodedReading: answer === null ? null : hexEncode(answer), records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate };
  return new ObservationReceiptCore({ family: 'observation', variant: 'completed', outcome: textEncode(canonicalStringify(outcome)) });
}

async function* captureAnswer(execution: OpticExecution, cancelled: () => boolean) {
  const iterator = execution.readings(cancelled);
  let answer: OpticAnswer | null = null;
  try {
    let next = await iterator.next();
    while (!next.done) {
      answer = next.value;
      yield answer;
      next = await iterator.next();
    }
    return { answer, receipt: next.value };
  } finally {
    await iterator.return(execution.cancelled());
  }
}
