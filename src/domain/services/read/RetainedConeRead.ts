import GrantLimitedContinuedCoverage from '../../api/GrantLimitedContinuedCoverage.ts';
import PageSizeContinuedCoverage from '../../api/PageSizeContinuedCoverage.ts';
import RetentionStoreOpenError from '../../errors/RetentionStoreOpenError.ts';
import Coordinate from '../../api/Coordinate.ts';
import EdgeSelection from '../../api/EdgeSelection.ts';
import type NodeSelection from '../../api/NodeSelection.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import OpticReceipt from '../../api/OpticReceipt.ts';
import type WarpReadGrant from '../../api/WarpReadGrant.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import nullLogger from '../../utils/nullLogger.ts';
import ObservationKnownUnpublished from '../custody/ObservationKnownUnpublished.ts';
import ObservationIndeterminate from '../custody/ObservationIndeterminate.ts';
import ObservationRefused from '../custody/ObservationRefused.ts';
import type CryptoPort from '../../../ports/CryptoPort.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import { hexEncode, textEncode } from '../../utils/bytes.ts';
import ObservationAdmitted from '../custody/ObservationAdmitted.ts';
import ObservationBindings from '../custody/ObservationBindings.ts';
import ObservationBudget from '../custody/ObservationBudget.ts';
import type ObservationAttempt from '../custody/ObservationAttempt.ts';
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

type ActiveRead = {
  readonly iterator: ReturnType<OpticExecution['readings']>;
  readonly first: IteratorResult<OpticAnswer, OpticReceipt>;
  readonly cancelled: () => boolean;
  readonly beginSettlement: () => void;
};

type Reservation = {
  readonly custody: ObservationCustodyService;
  readonly attempt: ObservationAttempt;
  readonly dependencies: readonly ObservationDependency[];
};

/** Prepares custody before yielding a cone reading and settles one Coordinate per completed page. */
export default class RetainedConeRead {
  readonly #open: () => Promise<ObservationCustodyService>;
  readonly #crypto: CryptoPort;
  readonly #record: RetainedReadingFormat;

  readonly #logger: LoggerPort;

  constructor(fields: {
    readonly open: () => Promise<ObservationCustodyService>;
    readonly crypto: CryptoPort;
    readonly record: RetainedReadingFormat;
    readonly logger?: LoggerPort | undefined;
  }) {
    const { open, crypto, record, logger = nullLogger } = fields;
    this.#open = open;
    this.#crypto = crypto;
    this.#record = record;
    this.#logger = logger;
  }

  execution(run: RetainedRun): OpticExecution {
    const { execution } = run;
    let settling = false;
    const beginSettlement = () => { settling = true; };
    return {
      readings: cancelled => this.#readings(run, cancelled, beginSettlement),
      settling: () => settling,
      ...(execution.releaseAfter && { releaseAfter: execution.releaseAfter.bind(execution) }),
      cancelled: () => execution.cancelled(),
      failed: cause => execution.failed(cause),
      reportDefect: error => execution.reportDefect?.(error),
    };
  }

  async *#readings(run: RetainedRun, cancelled: () => boolean, beginSettlement: () => void): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const iterator = run.execution.readings(cancelled);
    try {
      const first = await iterator.next();
      if (first.done === true && !(first.value instanceof CompletedObservationReceipt)) { return first.value; }
      const active = { first, iterator, cancelled, beginSettlement };
      if (cancelled()) { return run.execution.cancelled(); }
      const reservation = await this.#reserve(run, active);
      if (reservation instanceof OpticReceipt) { return reservation; }
      return yield* this.#retain(run, active, reservation);
    } finally {
      await iterator.return(run.execution.cancelled());
    }
  }

  async #reserve(run: RetainedRun, { first, cancelled }: ActiveRead): Promise<Reservation | OpticReceipt> {
    const dependencies = first.done === true ? [] : this.#record.dependencies(first.value);
    const claim = await ObservationDependencyClaim.of(this.#crypto, dependencies);
    const bindings = await this.#bindings(run, claim);
    if (cancelled()) { return run.execution.cancelled(); }
    return await this.#admit(run, { bindings, dependencies, cancelled });
  }

  async #admit(run: RetainedRun, reservation: {
    readonly bindings: ObservationBindings;
    readonly dependencies: readonly ObservationDependency[];
    readonly cancelled: () => boolean;
  }): Promise<Reservation | OpticReceipt> {
    const { bindings, dependencies, cancelled } = reservation;
    let custody: ObservationCustodyService;
    try {
      custody = await this.#open();
    } catch (error) {
      if (error instanceof RetentionStoreOpenError) { return run.execution.failed(error.code); }
      throw error;
    }
    if (cancelled()) { return run.execution.cancelled(); }
    const admission = await custody.begin(bindings);
    if (!(admission instanceof ObservationAdmitted)) { return run.execution.failed('retention-reservation-failed'); }
    return { custody, attempt: admission.attempt, dependencies };
  }

  async *#retain(run: RetainedRun, active: ActiveRead, reservation: Reservation): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    const { custody, attempt, dependencies } = reservation;
    let settled = false;
    try {
      if (active.cancelled()) { return run.execution.cancelled(); }
      const prepared = await custody.prepare(attempt, { dependencies: dependencyStream(dependencies) });
      if (!(prepared instanceof ObservationPrepared)) { return run.execution.failed('retention-preparation-failed'); }
      const readings: string[] = [];
      const receipt = yield* this.#collect(run, active, readings);
      if (!(receipt instanceof CompletedObservationReceipt)) { return receipt; }
      const core = observationCore(run.request, receipt, readings);
      const terminal = await this.#settle(run, active, { reservation, receipt, core });
      settled = terminal instanceof CompletedObservationReceipt;
      return terminal;
    } finally {
      if (!settled) { await this.#cancelReservation(reservation); }
    }
  }

  async #cancelReservation(reservation: Reservation): Promise<void> {
    const { custody, attempt } = reservation;
    const result = await custody.cancel(attempt);
    if (result instanceof ObservationKnownUnpublished) { return; }
    const detail = result instanceof ObservationIndeterminate
      ? { error: result.cause }
      : { reason: result instanceof ObservationRefused ? result.reason : 'reconcile-only' };
    this.#logger.error('Custody did not confirm release of a retained read reservation', {
      attempt: attempt.identity.attemptId.value, ...detail,
    });
  }

  async #settle(run: RetainedRun, active: ActiveRead, completion: {
    readonly reservation: Reservation;
    readonly receipt: CompletedObservationReceipt;
    readonly core: ObservationReceiptCore;
  }): Promise<OpticReceipt> {
    const { reservation, receipt, core } = completion;
    if (active.cancelled()) { return run.execution.cancelled(); }
    active.beginSettlement();
    const retained = await reservation.custody.settle(reservation.attempt, { core, publication: null });
    return retained instanceof RetainedObservation
      ? new CompletedObservationReceipt({ ...receipt, coordinate: Coordinate.parse(retained.coordinate.toString()) })
      : run.execution.failed('retention-settlement-failed');
  }

  async *#collect(run: RetainedRun, active: ActiveRead, readings: string[]): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
    let next = active.first;
    while (!active.cancelled()) {
      if (next.done === true) { return next.value; }
      readings.push(hexEncode(this.#record.encode(next.value)));
      yield next.value;
      if (active.cancelled()) { break; }
      next = await active.iterator.next();
    }
    return run.execution.cancelled();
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

// The custody port consumes an async iterable even when one reading supplies all dependencies.
// eslint-disable-next-line @typescript-eslint/require-await
async function* dependencyStream(dependencies: readonly ObservationDependency[]) { yield* dependencies; }

function targetOf(request: WarpReadRequest) {
  const { aperture, selection } = request;
  return {
    projection: request.projection?.toConfig() ?? null, witnessScope: request.witnessScope,
    graph: request.graph, strandId: request.strandId, question: request.question,
    subject: request.subject, key: request.key, edge: request.edge, revision: request.revision,
    aperture: aperture === null ? null : {
      origin: aperture.origin, maxDepth: aperture.maxDepth, direction: aperture.direction.name, labels: aperture.labels.labels,
    },
    // Only a selection names this, so the evidence of every other question keeps its bytes.
    ...(selection !== null && { selection: selectionTarget(selection) }),
  };
}

function selectionTarget(selection: NodeSelection | EdgeSelection) {
  const { properties, content } = selection;
  return selection instanceof EdgeSelection ? { label: selection.label, properties, content } : { properties, content };
}

function observationCore(request: WarpReadRequest, receipt: CompletedObservationReceipt, encodedReadings: readonly string[]): ObservationReceiptCore {
  const { coverage } = receipt;
  const pageEnd = coverage instanceof PageSizeContinuedCoverage ? { kind: 'page-size', records: coverage.pageSize.records }
    : coverage instanceof GrantLimitedContinuedCoverage ? { kind: 'grant-limit', records: coverage.recordLimit }
    : { kind: 'complete' };
  const outcome = { pageEnd, target: targetOf(request), encodedReadings, records: receipt.records, bytes: receipt.bytes, aggregate: receipt.aggregate };
  return new ObservationReceiptCore({ family: 'observation', variant: 'completed', outcome: textEncode(canonicalStringify(outcome)) });
}
