import GrantLimitedContinuedCoverage from '../../api/GrantLimitedContinuedCoverage.ts';
import PageSizeContinuedCoverage from '../../api/PageSizeContinuedCoverage.ts';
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

type RetainedReadingFormat = {
  encode(answer: OpticAnswer): Uint8Array;
  dependencies(answer: OpticAnswer): readonly ObservationDependency[];
};

type RetainedRun = {
  readonly request: WarpReadRequest;
  readonly grant: WarpReadGrant;
  readonly basis: string;
  readonly execution: OpticExecution;
};

/** Prepares custody before yielding a cone reading and settles one Coordinate per completed page. */
export default class RetainedConeRead {
  readonly #open: () => Promise<ObservationCustodyService>;
  readonly #crypto: CryptoPort;
  readonly #record: RetainedReadingFormat;

  constructor(open: () => Promise<ObservationCustodyService>, crypto: CryptoPort, record: RetainedReadingFormat) {
    this.#open = open;
    this.#crypto = crypto;
    this.#record = record;
  }

  execution(run: RetainedRun): OpticExecution {
    const execution = run.execution;
    return {
      readings: cancelled => this.#readings(run, cancelled),
      cancelled: () => execution.cancelled(),
      failed: cause => execution.failed(cause),
      reportDefect: error => execution.reportDefect?.(error),
    };
  }

  async *#readings(run: RetainedRun, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const iterator = run.execution.readings(cancelled);
    try {
      const first = await iterator.next();
      if (first.done && !(first.value instanceof CompletedObservationReceipt)) { return first.value; }
      return yield* this.#retain(run, first, iterator, cancelled);
    } finally {
      await iterator.return(run.execution.cancelled());
    }
  }

  async *#retain(run: RetainedRun, first: IteratorResult<OpticAnswer, OpticReceipt>, iterator: ReturnType<OpticExecution['readings']>, cancelled: () => boolean): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const dependencies = first.done ? [] : this.#record.dependencies(first.value);
    const claim = await ObservationDependencyClaim.of(this.#crypto, dependencies);
    const custody = await this.#open();
    const admission = await custody.begin(await this.#bindings(run, claim));
    if (!(admission instanceof ObservationAdmitted)) { return run.execution.failed('retention-reservation-failed'); }
    let settled = false;
    try {
      const prepared = await custody.prepare(admission.attempt, { dependencies: dependencyStream(dependencies) });
      if (!(prepared instanceof ObservationPrepared)) { return run.execution.failed('retention-preparation-failed'); }
      if (cancelled()) { return run.execution.cancelled(); }
      const readings: string[] = [];
      let next = first;
      while (!next.done) {
        readings.push(hexEncode(this.#record.encode(next.value)));
        yield next.value;
        if (cancelled()) { return run.execution.cancelled(); }
        next = await iterator.next();
      }
      const receipt = next.value;
      if (cancelled()) { return run.execution.cancelled(); }
      if (!(receipt instanceof CompletedObservationReceipt)) { return receipt; }
      const core = observationCore(run.request, receipt, readings);
      const retained = await custody.settle(admission.attempt, { core, publication: null });
      if (!(retained instanceof RetainedObservation)) { return run.execution.failed('retention-settlement-failed'); }
      settled = true;
      return new CompletedObservationReceipt({ ...receipt, coordinate: Coordinate.parse(retained.coordinate.toString()) });
    } finally {
      if (!settled) { await custody.cancel(admission.attempt); }
    }
  }

  async #bindings(run: RetainedRun, dependencies: ObservationDependencyClaim): Promise<ObservationBindings> {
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
  const aperture = request.aperture;
  return {
    projection: request.projection?.toConfig() ?? null, witnessScope: request.witnessScope,
    graph: request.graph, strandId: request.strandId, question: request.question,
    subject: request.subject, key: request.key, edge: request.edge, revision: request.revision,
    aperture: aperture === null ? null : {
      origin: aperture.origin, maxDepth: aperture.maxDepth, direction: aperture.direction.name, labels: aperture.labels.labels,
    },
  };
}

function observationCore(request: WarpReadRequest, receipt: CompletedObservationReceipt, encodedReadings: readonly string[]): ObservationReceiptCore {
  const coverage = receipt.coverage;
  const pageEnd = coverage instanceof PageSizeContinuedCoverage ? { kind: 'page-size', records: coverage.pageSize.records }
    : coverage instanceof GrantLimitedContinuedCoverage ? { kind: 'grant-limit', records: coverage.recordLimit }
    : { kind: 'complete' };
  const outcome = { pageEnd, target: targetOf(request), encodedReadings, records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate };
  return new ObservationReceiptCore({ family: 'observation', variant: 'completed', outcome: textEncode(canonicalStringify(outcome)) });
}
