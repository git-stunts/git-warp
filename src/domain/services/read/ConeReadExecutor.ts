import type LoggerPort from '../../../ports/LoggerPort.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import { coneObstructionFailure } from '../../api/ConeObstructionFailure.ts';
import OpticObservation, { type OpticExecution } from '../../api/OpticObservation.ts';
import OpticReading from '../../api/OpticReading.ts';
import OpticReceipt, { type OpticReceiptStatus } from '../../api/OpticReceipt.ts';
import type { Plurality } from '../../api/Plurality.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';
import type OpticQuestion from '../../api/OpticQuestion.ts';
import type { OpticValue } from '../../api/OpticValue.ts';
import type ObserverIdentity from '../../api/ObserverIdentity.ts';
import type Purpose from '../../api/Purpose.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import RegisterPlurality from '../../api/RegisterPlurality.ts';
import WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import ImmutableBytes from '../snapshot/ImmutableBytes.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import { textEncode } from '../../utils/bytes.ts';
import nullLogger from '../../utils/nullLogger.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeObstruction from '../cone/ConeObstruction.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { createStateReader } from '../state/StateReader.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';

export type ConeReadRequest = {
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion;
  readonly onSettled?: () => void;
};

const RECORDS_PER_EXACT_READ = 1;

/**
 * Runs one bounded read (#1052). Access is decided before the basis is touched, and
 * the basis is fixed when `read` starts, so a read neither asks for repair nor
 * falls back on whole state. It reads only the subject's record.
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
    const { onSettled } = asked;
    const request = this.#fixed(asked);
    const receipt = this.#receipts(request);
    const grant = await this.#access.authorizeRead(request);
    if (!(grant instanceof WarpReadGrant)) {
      return new OpticObservation(receipt('refused', { cause: deniedCause(grant) }), onSettled);
    }
    const cone = await this.#openCone(receipt, onSettled);
    if (cone instanceof OpticObservation) {
      return cone;
    }
    const basis = await this.#advance(cone, receipt, onSettled);
    if (basis instanceof OpticObservation) { return basis; }
    if (basis instanceof ConeObstruction) {
      const failure = coneObstructionFailure(basis);
      return new OpticObservation(receipt('failed', { cause: failure.reason, repairHints: failure.repairHints }), onSettled);
    }
    return new OpticObservation(this.#execution({ request, grant, cone, basis, receipt }), onSettled);
  }

  /**
   * Reads the caller's question once, before access decides it. The port decides this frozen
   * request, and the read answers it, so a caller that changes its question object afterwards
   * changes nothing.
   */
  #fixed(asked: ConeReadRequest): WarpReadRequest {
    const { observer, purpose, budget, question } = asked;
    const { subject, key } = questionTarget(question);
    return new WarpReadRequest({ graph: this.#graph, observer, purpose, question: question.name, subject, key, budget });
  }

  async #advance(cone: ConeLaneBasis, receipt: ReceiptMaker, onSettled?: () => void): Promise<ConeBasis | ConeObstruction | OpticObservation> {
    try {
      return await cone.advance();
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return new OpticObservation(receipt('failed', { cause }), onSettled);
    }
  }

  async #openCone(receipt: ReceiptMaker, onSettled?: () => void): Promise<ConeLaneBasis | OpticObservation> {
    try {
      return await this.#cone();
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'opening') : null;
      if (cause === null) { throw error; }
      return new OpticObservation(receipt('failed', { cause }), onSettled);
    }
  }

  #execution(run: {
    readonly request: WarpReadRequest;
    readonly grant: WarpReadGrant;
    readonly cone: ConeLaneBasis;
    readonly basis: ConeBasis;
    readonly receipt: ReceiptMaker;
  }): OpticExecution {
    const { receipt } = run;
    const answered = this.#reading.bind(this);
    let records = 0;
    return {
      cancelled: () => receipt('cancelled', { cause: 'cancelled', records }),
      failed: (cause: string) => receipt('failed', { cause, records }),
      reportDefect: (error: Error) => { this.#reportDefect(run.request, error); },
      async *readings(): AsyncGenerator<OpticReading, OpticReceipt, undefined> {
        const reading = await answered(run.request, run, receipt);
        if (reading instanceof OpticReceipt) { return reading; }
        records += RECORDS_PER_EXACT_READ;
        if (encodedSize(reading) > run.grant.budget.bytes) {
          return receipt('budget-exhausted', { cause: 'budget-exhausted', records: RECORDS_PER_EXACT_READ });
        }
        yield reading;
        return receipt('completed', { cause: null, records: RECORDS_PER_EXACT_READ });
      },
    };
  }

  async #reading(request: WarpReadRequest, scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, receipt: ReceiptMaker): Promise<OpticReading | OpticReceipt> {
    try {
      return await this.#answered(request, scope.cone, scope.basis);
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return receipt('failed', { cause });
    }
  }

  async #answered(request: WarpReadRequest, cone: ConeLaneBasis, basis: ConeBasis): Promise<OpticReading> {
    const { subject, key } = request;
    const record = await cone.reader.node(basis.root, subject);
    const state = createStateReader(hydrateConeState([record], []));
    const alive = state.hasNode(subject);
    if (key === null) {
      return new OpticReading({ subject, key: null, present: alive, value: null, plurality: raced([ConePluralityReader.node(record)]) });
    }
    const props = alive ? state.getNodeProps(subject) : null;
    const plurality = raced([ConePluralityReader.register(record, key), ConePluralityReader.node(record)]);
    return propertyReading({ subject, key, props, plurality });
  }

  #reportDefect(request: WarpReadRequest, error: Error): void {
    this.#logger.error('A read nobody iterated failed with a defect; its receipt says observation-failed', {
      error, graph: request.graph, observer: request.observer.toString(), purpose: request.purpose.toString(), question: request.question,
    });
  }

  #receipts(request: WarpReadRequest): ReceiptMaker {
    return (status, detail) => new OpticReceipt({
      status, graph: request.graph, observer: request.observer.toString(), purpose: request.purpose.toString(),
      question: request.question, cause: detail.cause, records: detail.records ?? 0,
      ...(detail.repairHints === undefined ? {} : { repairHints: detail.repairHints }),
    });
  }
}

type ReceiptDetail = {
  readonly cause: string | null;
  readonly records?: number;
  readonly repairHints?: OpticReceipt['repairHints'];
};
type ReceiptMaker = (status: OpticReceiptStatus, detail: ReceiptDetail) => OpticReceipt;

/** The node and property a question names, for the access boundary to decide. */
function questionTarget(question: OpticQuestion): { readonly subject: string; readonly key: string | null } {
  if (question instanceof NodePropertyQuestion) {
    return { subject: question.subject, key: question.key };
  }
  if (question instanceof NodeQuestion) {
    return { subject: question.subject, key: null };
  }
  throw new OpticQuestionError('A cone read answers a node or node property question');
}

function propertyReading(answer: {
  readonly subject: string;
  readonly key: string;
  readonly props: Readonly<Record<string, OpticValue>> | null;
  readonly plurality: readonly Plurality[];
}): OpticReading {
  const { subject, key, props, plurality } = answer;
  const present = props !== null && Object.hasOwn(props, key);
  const value = present ? (props[key] ?? null) : null;
  return new OpticReading({ subject, key, present, value, plurality });
}

/** The pluralities that hold; the reader answers null for an element nothing raced. */
function raced(candidates: ReadonlyArray<Plurality | null>): Plurality[] {
  return candidates.filter((candidate) => candidate !== null);
}

function deniedCause(decision: WarpAccessDenied | WarpReadGrant): string {
  return `access-denied: ${decision instanceof WarpAccessDenied ? decision.cause : 'the access boundary gave no grant'}`;
}

/** The bytes a reading emits: its present value plus every value its register pluralities carry. */
function encodedSize(reading: OpticReading): number {
  const value = reading.key === null || !reading.present ? 0 : valueByteLength(reading.value);
  return reading.plurality.reduce((total, plurality) => total + pluralityByteLength(plurality), value);
}

/** A register plurality carries its winner's value and each sibling's; a lifecycle plurality carries none. */
function pluralityByteLength(plurality: Plurality): number {
  if (!(plurality instanceof RegisterPlurality)) {
    return 0;
  }
  return plurality.siblings.reduce((total, sibling) => total + valueByteLength(sibling.value), valueByteLength(plurality.winner.value));
}

function isOpticValueArray(value: OpticValue | null): value is readonly OpticValue[] {
  return Array.isArray(value);
}

function valueByteLength(value: OpticValue | null): number {
  if (value instanceof ImmutableBytes) {
    return value.length;
  }
  if (isOpticValueArray(value)) {
    return arrayByteLength(value);
  }
  if (value !== null && typeof value === 'object') {
    return objectByteLength(value);
  }
  return textEncode(canonicalStringify(value)).length;
}

function arrayByteLength(items: readonly OpticValue[]): number {
  let total = 2;
  for (const item of items) {
    total += valueByteLength(item) + 1;
  }
  return items.length > 0 ? total - 1 : 2;
}

function objectByteLength(record: { readonly [key: string]: OpticValue }): number {
  const entries = Object.entries(record);
  let total = 2;
  for (const [key, val] of entries) {
    total += textEncode(canonicalStringify(key)).length + 1 + valueByteLength(val) + 1;
  }
  return entries.length > 0 ? total - 1 : 2;
}
