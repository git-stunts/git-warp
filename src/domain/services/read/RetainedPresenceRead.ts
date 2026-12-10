import Coordinate from '../../api/Coordinate.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import type WarpReadGrant from '../../api/WarpReadGrant.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type CryptoPort from '../../../ports/CryptoPort.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import { textEncode } from '../../utils/bytes.ts';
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

type PresenceRun = {
  readonly request: WarpReadRequest;
  readonly grant: WarpReadGrant;
  readonly basis: string;
  readonly execution: OpticExecution;
};

/** Presence reads depend only on records in their retained basis. They open no external asset. */
export default class RetainedPresenceRead {
  readonly #open: () => Promise<ObservationCustodyService>;
  readonly #crypto: CryptoPort;

  constructor(open: () => Promise<ObservationCustodyService>, crypto: CryptoPort) {
    this.#open = open;
    this.#crypto = crypto;
  }

  execution(run: PresenceRun): OpticExecution {
    return { ...run.execution, readings: cancelled => this.#readings(run, cancelled) };
  }

  async *#readings(run: PresenceRun, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const custody = await this.#open();
    const admission = await custody.begin(await this.#bindings(run));
    if (!(admission instanceof ObservationAdmitted)) { return run.execution.failed('retention-reservation-failed'); }
    let settled = false;
    try {
      const prepared = await custody.prepare(admission.attempt, { dependencies: noExternalDependencies() });
      if (!(prepared instanceof ObservationPrepared)) { return run.execution.failed('retention-preparation-failed'); }
      if (cancelled()) { return run.execution.cancelled(); }
      const outcome = yield* capturePresence(run.execution, cancelled);
      if (!(outcome.receipt instanceof CompletedObservationReceipt) || cancelled()) { return outcome.receipt; }
      const core = presenceCore(run.request, outcome.receipt, outcome.answer);
      const retained = await custody.settle(admission.attempt, { core, publication: null });
      if (!(retained instanceof RetainedObservation)) { return run.execution.failed('retention-settlement-failed'); }
      settled = true;
      return new CompletedObservationReceipt({ ...outcome.receipt, coordinate: Coordinate.parse(retained.coordinate.toString()) });
    } finally {
      if (!settled) { await custody.cancel(admission.attempt); }
    }
  }

  async #bindings(run: PresenceRun): Promise<ObservationBindings> {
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
  return { graph: request.graph, strandId: request.strandId, question: request.question, subject: request.subject, edge: request.edge };
}

function presenceCore(request: WarpReadRequest, receipt: CompletedObservationReceipt, answer: OpticAnswer | null): ObservationReceiptCore {
  const outcome = { target: targetOf(request), answer, records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate };
  return new ObservationReceiptCore({ family: 'observation', variant: 'completed', outcome: textEncode(canonicalStringify(outcome)) });
}

async function* capturePresence(execution: OpticExecution, cancelled: () => boolean) {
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
