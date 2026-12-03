import type LoggerPort from '../../../ports/LoggerPort.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import { coneObstructionFailure } from '../../api/ConeObstructionFailure.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import OpticObservation, { type OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReading from '../../api/OpticReading.ts';
import OpticReceipt from '../../api/OpticReceipt.ts';
import type OpticQuestion from '../../api/OpticQuestion.ts';
import type ObserverIdentity from '../../api/ObserverIdentity.ts';
import type Purpose from '../../api/Purpose.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeObstruction from '../cone/ConeObstruction.ts';
import ConeExactReader, { type ExactQuestion } from './ConeExactReader.ts';
import ObservationReceipts from './ObservationReceipts.ts';
import readingByteSize from './ReadingByteSize.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';
import readQuestionTarget from './ReadQuestionTarget.ts';

export type ConeReadRequest = {
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion;
  readonly onSettled?: () => void;
};

type ExactRun = {
  readonly request: WarpReadRequest;
  readonly question: ExactQuestion;
  readonly grant: WarpReadGrant;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly receipt: ObservationReceipts;
};

/**
 * Runs one bounded read (#1052). Access is decided before the basis is touched, and
 * the basis is fixed when `read` starts, so a read neither asks for repair nor
 * falls back on whole state. It reads only the records its question names.
 */
export default class ConeReadExecutor {
  readonly #graph: string;
  readonly #access: WarpAccessPort;
  readonly #cone: () => Promise<ConeLaneBasis>;
  readonly #logger: LoggerPort;

  /** `logger` hears defects on reads nobody iterates (#1052); without one they are not reported. */
  constructor(fields: {
    readonly graph: string;
    readonly access: WarpAccessPort;
    readonly cone: () => Promise<ConeLaneBasis>;
    readonly logger?: LoggerPort;
  }) {
    this.#graph = fields.graph;
    this.#access = fields.access;
    this.#cone = fields.cone;
    this.#logger = fields.logger ?? nullLogger;
    Object.freeze(this);
  }

  async read(asked: ConeReadRequest): Promise<OpticObservation> {
    const { onSettled, question } = asked;
    if (!ConeExactReader.answers(question)) {
      throw new OpticQuestionError('A cone read answers a node, node property or edge question');
    }
    const request = this.#fixed(asked, question);
    const receipt = new ObservationReceipts(request);
    const grant = await this.#access.authorizeRead(request);
    if (!(grant instanceof WarpReadGrant)) {
      return new OpticObservation(receipt.refused(deniedCause(grant)), onSettled);
    }
    const opened = await this.#basis(receipt, onSettled);
    if (opened instanceof OpticObservation) {
      return opened;
    }
    return new OpticObservation(this.#execution({ request, question, grant, ...opened, receipt }), onSettled);
  }

  /** Opens the cone and fixes the read's basis, or settles the read as failed. */
  async #basis(receipt: ObservationReceipts, onSettled?: () => void): Promise<{ readonly cone: ConeLaneBasis; readonly basis: ConeBasis } | OpticObservation> {
    const cone = await this.#openCone(receipt, onSettled);
    if (cone instanceof OpticObservation) {
      return cone;
    }
    const basis = await this.#advance(cone, receipt, onSettled);
    if (basis instanceof ConeObstruction) {
      const failure = coneObstructionFailure(basis);
      return new OpticObservation(receipt.failed(failure.reason, { repairHints: failure.repairHints }), onSettled);
    }
    return basis instanceof OpticObservation ? basis : { cone, basis };
  }

  /**
   * Reads the caller's question once, before access decides it. The port decides this frozen
   * request, and the read answers it, so a caller that changes its question object afterwards
   * changes nothing.
   */
  #fixed(asked: ConeReadRequest, question: ExactQuestion): WarpReadRequest {
    const { observer, purpose, budget } = asked;
    const target = readQuestionTarget(question);
    return new WarpReadRequest({ graph: this.#graph, observer, purpose, question: question.name, ...target, budget });
  }

  async #advance(cone: ConeLaneBasis, receipt: ObservationReceipts, onSettled?: () => void): Promise<ConeBasis | ConeObstruction | OpticObservation> {
    try {
      return await cone.advance();
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return new OpticObservation(receipt.failed(cause), onSettled);
    }
  }

  async #openCone(receipt: ObservationReceipts, onSettled?: () => void): Promise<ConeLaneBasis | OpticObservation> {
    try {
      return await this.#cone();
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'opening') : null;
      if (cause === null) { throw error; }
      return new OpticObservation(receipt.failed(cause), onSettled);
    }
  }

  /** One exact answer: its records are charged before it reads, and its bytes before it is emitted. */
  #execution(run: ExactRun): OpticExecution {
    const { receipt } = run;
    const cost = ConeExactReader.cost(run.question);
    let records = 0;
    return {
      cancelled: () => receipt.cancelled(records),
      failed: (cause: string) => receipt.failed(cause, { records }),
      reportDefect: (error: Error) => { this.#reportDefect(run.request, error); },
      async *readings(): AsyncGenerator<OpticReading | OpticEdgeReading, OpticReceipt, undefined> {
        if (cost > run.grant.budget.records) {
          return receipt.exhausted(records);
        }
        const reading = await exactReading(run);
        if (reading instanceof OpticReceipt) { return reading; }
        records += cost;
        if (readingByteSize(reading) > run.grant.budget.bytes) {
          return receipt.exhausted(records);
        }
        yield reading;
        return receipt.completed(records);
      },
    };
  }

  #reportDefect(request: WarpReadRequest, error: Error): void {
    this.#logger.error('A read nobody iterated failed with a defect; its receipt says observation-failed', {
      error, graph: request.graph, observer: request.observer.toString(), purpose: request.purpose.toString(), question: request.question,
    });
  }
}

/** The exact answer, or a failed receipt when the store reports a known operational failure. */
async function exactReading(run: ExactRun): Promise<OpticReading | OpticEdgeReading | OpticReceipt> {
  try {
    return await ConeExactReader.answer(run.question, run);
  } catch (error) {
    const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
    if (cause === null) { throw error; }
    return run.receipt.failed(cause);
  }
}

function deniedCause(decision: WarpAccessDenied | WarpReadGrant): string {
  return `access-denied: ${decision instanceof WarpAccessDenied ? decision.cause : 'the access boundary gave no grant'}`;
}
