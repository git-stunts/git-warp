import ConeContendedObstruction from '../cone/ConeContendedObstruction.ts';
import ConeOwnedReferenceObstruction from '../cone/ConeOwnedReferenceObstruction.ts';
import StructuralObserver from '../../api/StructuralObserver.ts';
import StructuralFoldExecution from './StructuralFoldExecution.ts';
import WitnessSequenceQuestion from '../../api/WitnessSequenceQuestion.ts';
import WitnessSequenceExecution from './WitnessSequenceExecution.ts';
import WitnessPropertyQuestion from '../../api/WitnessPropertyQuestion.ts';
import OpticReading from '../../api/OpticReading.ts';
import type RetainedConeRead from './RetainedConeRead.ts';
import type { CreateOpaqueId } from '../../api/createOpaqueId.ts';
import EntityInventoryQuestion from '../../api/EntityInventoryQuestion.ts';
import MeteredAdmissionInventory from '../../entity/MeteredAdmissionInventory.ts';
import ConeInventoryPager from './ConeInventoryPager.ts';
import reportUnseenReadDefect from './reportUnseenReadDefect.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import type { OpenCapturedContent } from './ConeContentReader.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import { coneObstructionFailure } from '../../api/ConeObstructionFailure.ts';
import OpticObservation, { type OpticExecution } from '../../api/OpticObservation.ts';
import OpticReceipt from '../../api/OpticReceipt.ts';
import type OpticQuestion from '../../api/OpticQuestion.ts';
import type ObserverIdentity from '../../api/ObserverIdentity.ts';
import type Purpose from '../../api/Purpose.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpTraversalReadGrant from '../../api/WarpTraversalReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import TraversalApertureError from '../../errors/TraversalApertureError.ts';
import WarpReadGrantError from '../../errors/WarpReadGrantError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import StrandTraversalCapture from '../cone/StrandTraversalCapture.ts';
import type CapturedConeBasis from '../cone/CapturedConeBasis.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import ConeCapturedBasisObstruction from '../cone/ConeCapturedBasisObstruction.ts';
import ConeWritePremise from '../cone/ConeWritePremise.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeObstruction from '../cone/ConeObstruction.ts';
import ConeExactReader, { type ExactQuestion } from './ConeExactReader.ts';
import ObservationReceipts from './ObservationReceipts.ts';
import readingByteSize from './ReadingByteSize.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';
import readQuestionTarget, { type AnswerableQuestion } from './ReadQuestionTarget.ts';
import ReadPageRefusal from './ReadPageRefusal.ts';
import type { default as ReadPageSession, SessionPageRun } from './ReadPageSession.ts';
import ReadPageSessions from './ReadPageSessions.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from './ConeNeighbourhoodPager.ts';
import ConeTraversalPager from './ConeTraversalPager.ts';
import EdgesAroundRule from './EdgesAroundRule.ts';
import EffectiveAperture from './EffectiveAperture.ts';
import PagerSession from './PagerSession.ts';
import TraversalCursor from './TraversalCursor.ts';
import EdgesAroundQuestion from '../../api/EdgesAroundQuestion.ts';
import type PageContinuation from '../../api/PageContinuation.ts';
import PagedOpticQuestion from '../../api/PagedOpticQuestion.ts';
import ReadAccounting from '../../api/ReadAccounting.ts';
import TraversalQuestion from '../../api/TraversalQuestion.ts';

function readObstructionHints(obstruction: ConeObstruction) {
  if (obstruction instanceof ConeOwnedReferenceObstruction) {
    return [{ code: 'await_owned_reference_admission', message: 'This version cannot read owned graph references.' }];
  }
  if (obstruction instanceof ConeContendedObstruction) {
    return [{ code: 'retry_read', message: 'Concurrent changes interrupted the read. Retry the read.' }];
  }
  return [];
}

const CAPTURE_UNAVAILABLE = 'captured-traversal-unavailable';
const BINDING_MISMATCH = 'continuation-binding-mismatch';
const TRAVERSAL_GRANT_REQUIRED = 'access-denied: traversal requires an explicit valid aperture grant';
const LABEL_RESTRICTED_GRANT = 'access-denied: traversal grants restricted by edge label are unavailable';
const APERTURE_NOT_AUTHORIZED = 'access-denied: the grant authorizes less than the requested traversal aperture';

export type ConeReadRequest = {
  readonly retention?: 'coordinate';
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion;
  /** The continuation of a paged read this read resumes; omitted or null for a first read. */
  readonly continuation?: PageContinuation | null;
  readonly onSettled?: () => void;
};

type TraversalCapture = CapturedConeBasis | StrandTraversalCapture;

type ReadGrant = WarpReadGrant | WarpTraversalReadGrant;

/** One read before access decides it. */
type AdmissionRead = {
  readonly resumed: ReadPageSession | null;
  readonly capture: TraversalCapture | null;
  readonly question: AnswerableQuestion;
  readonly request: WarpReadRequest;
  readonly receipt: ObservationReceipts;
};

/** One read access granted, and the session it resumes, if any. */
type GrantedRead = AdmissionRead & { readonly grant: ReadGrant };

type ExactRun = {
  readonly openContent: OpenCapturedContent;
  readonly request: WarpReadRequest;
  readonly question: ExactQuestion;
  readonly grant: ReadGrant;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly receipt: ObservationReceipts;
};

/**
 * Runs one bounded read (#1052). A traversal captures ref metadata before authorization.
 * Only an authorized page opens the cone or reads its payloads and records. A resume
 * authorizes the first page's basis identity and keeps reading the same root.
 */
export default class ConeReadExecutor {
  readonly #openContent: ((request: WarpReadRequest, handle: string) => ReturnType<OpenCapturedContent>) | undefined;
  readonly #createId: CreateOpaqueId | undefined;
  readonly #retention: RetainedConeRead | undefined;
  readonly #graph: string;
  readonly #strandId: string | null;
  readonly #access: Pick<WarpAccessPort, 'authorizeRead'>;
  readonly #cone: () => Promise<ConeLaneBasis>;
  readonly #captureTraversal: (() => Promise<TraversalCapture>) | null;
  readonly #logger: LoggerPort;
  readonly #sessions = new ReadPageSessions();

  /** `logger` hears defects on reads nobody iterates (#1052); without one they are not reported. */
  constructor(fields: {
    readonly retention?: RetainedConeRead;
    readonly createId?: CreateOpaqueId;
    readonly openContent?: (request: WarpReadRequest, handle: string) => ReturnType<OpenCapturedContent>;
    readonly graph: string;
    readonly strandId?: string;
    readonly access: Pick<WarpAccessPort, 'authorizeRead'>;
    readonly cone: () => Promise<ConeLaneBasis>;
    readonly captureTraversal?: () => Promise<TraversalCapture>;
    readonly logger?: LoggerPort;
  }) {
    this.#retention = fields.retention;
    this.#createId = fields.createId;
    this.#openContent = fields.openContent;
    this.#graph = fields.graph;
    this.#strandId = fields.strandId ?? null;
    this.#access = fields.access;
    this.#cone = fields.cone;
    this.#captureTraversal = fields.captureTraversal ?? null;
    this.#logger = fields.logger ?? nullLogger;
    Object.freeze(this);
  }

  async read(asked: ConeReadRequest): Promise<OpticObservation> {
    const { onSettled, question } = asked;
    if (!answerable(question)) {
      throw new OpticQuestionError('A cone read answers a node, node property, edge, edges-around or traversal question');
    }
    const admitted = await this.#admit(asked, question);
    if (admitted instanceof OpticReceipt) {
      return new OpticObservation(admitted, onSettled);
    }
    const grant = await this.#authorized(admitted);
    if (grant instanceof OpticReceipt) {
      return new OpticObservation(grant, onSettled);
    }
    if (admitted.request.retention === 'coordinate') {
      return await this.#retained({ ...admitted, grant }, onSettled);
    }
    return await this.#granted({ ...admitted, grant }, onSettled);
  }

  async #retained(run: GrantedRead, onSettled?: () => void): Promise<OpticObservation> {
    const { question, receipt } = run;
    if (!this.#retention) {
      return new OpticObservation(receipt.failed('retention-unavailable'), onSettled);
    }
    if (run.resumed !== null && question instanceof PagedOpticQuestion) {
      const session = run.resumed;
      if (session.retainedRevision === null) { return new OpticObservation(receipt.failed('retention-unavailable'), onSettled); }
      const execution = session.execution(this.#pageRun({ ...run, question, first: session.request }));
      return new OpticObservation(this.#retention.execution({ ...run, execution, basis: session.retainedRevision }), onSettled);
    }
    return await this.#firstRetained(run, this.#retention, onSettled);
  }

  async #firstRetained(run: GrantedRead, retention: RetainedConeRead, onSettled?: () => void): Promise<OpticObservation> {
    const { question, receipt } = run;
    const cone = await this.#openCone(receipt, onSettled);
    if (cone instanceof OpticObservation) { return cone; }
    const stored = await this.#storedBasis(cone, run);
    if (stored instanceof OpticReceipt) { return new OpticObservation(stored, onSettled); }
    const execution = isZeroDepthTraversal(question) ? {
      // A zero-depth execution returns its terminal receipt without emitting a reading.
      // eslint-disable-next-line require-yield, @typescript-eslint/require-await
      async *readings() { return receipt.completed(0); },
      cancelled: () => receipt.cancelled(0), failed: (cause: string) => receipt.failed(cause),
    } : this.#firstPage(run, { cone, basis: stored.basis }, stored.revision);
    return new OpticObservation(retention.execution({ ...run, execution, basis: stored.revision }), onSettled);
  }

  async #storedBasis(cone: ConeLaneBasis, run: GrantedRead) {
    try {
      const capture = await resolveTraversalCapture(run.capture);
      const result = await retentionBasis(cone, capture);
      return result instanceof ConeObstruction ? run.receipt.failed(coneObstructionFailure(result).reason) : result;
    } catch (error) {
      if (!(error instanceof Error)) { throw error; }
      return readingFailure(error, run.receipt);
    }
  }

  async #admit(asked: ConeReadRequest, question: AnswerableQuestion): Promise<AdmissionRead | OpticReceipt> {
    const request = this.#fixed(asked, question);
    const receipt = new ObservationReceipts(request);
    const resumed = this.#resumed(asked.continuation ?? null, request);
    if (resumed instanceof ReadPageRefusal) {
      return receipt.refused(resumed.cause, resumed.spent);
    }
    const pending = { resumed, capture: null, question, request, receipt };
    return question instanceof TraversalQuestion ? await this.#admitTraversal(pending) : pending;
  }

  async #admitTraversal(read: AdmissionRead): Promise<AdmissionRead | OpticReceipt> {
    const { receipt, resumed } = read;
    if (resumed !== null) {
      const identity = resumed.request.revision;
      return identity === null ? receipt.failed(CAPTURE_UNAVAILABLE) : boundAdmission(read, identity);
    }
    const capture = await this.#captureBasis(receipt);
    return capture instanceof OpticReceipt ? capture : boundAdmission({ ...read, capture }, capture.identity);
  }

  async #captureBasis(receipt: ObservationReceipts): Promise<TraversalCapture | OpticReceipt> {
    if (this.#captureTraversal === null) {
      return receipt.failed(CAPTURE_UNAVAILABLE);
    }
    try {
      return await this.#captureTraversal();
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'opening') : null;
      if (cause === null) { throw error; }
      return receipt.failed(CAPTURE_UNAVAILABLE);
    }
  }

  /** The grant of a read, or its refusal, which carries `spent`: what a resumed session spent before it. */
  async #authorized(read: AdmissionRead): Promise<ReadGrant | OpticReceipt> {
    try {
      const decision = await this.#access.authorizeRead(read.request);
      return authorizedGrant(read, decision);
    } catch (error) {
      if (read.question instanceof TraversalQuestion && (error instanceof WarpReadGrantError || error instanceof TraversalApertureError)) {
        return read.receipt.refused(TRAVERSAL_GRANT_REQUIRED, previousCharges(read));
      }
      throw error;
    }
  }

  /** Ends every pagination session: a later resume is refused without reading. */
  close(): void {
    this.#sessions.close();
  }

  /** The session a continuation resumes, null for a first read, or the refusal of the resume. */
  #resumed(continuation: PageContinuation | null, request: WarpReadRequest): ReadPageSession | ReadPageRefusal | null {
    if (continuation === null) {
      return null;
    }
    const session = this.#sessions.take(continuation);
    if (session instanceof ReadPageRefusal || session.binds(request)) {
      return session;
    }
    return new ReadPageRefusal(BINDING_MISMATCH, session.spent);
  }

  async #granted(run: GrantedRead, onSettled?: () => void): Promise<OpticObservation> {
    const { question, resumed } = run;
    if (resumed !== null && question instanceof PagedOpticQuestion) {
      return new OpticObservation(resumed.execution(this.#pageRun({ ...run, question, first: resumed.request })), onSettled);
    }
    if (isZeroDepthTraversal(question)) {
      return new OpticObservation(run.receipt.completed(0), onSettled);
    }
    const opened = await this.#basis(run, onSettled);
    return opened instanceof OpticObservation ? opened : new OpticObservation(this.#firstPage(run, opened, null), onSettled);
  }

  /** The first read of a question: the first page of a paged question, which starts its session, or an exact answer. */
  #firstPage(run: GrantedRead, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, retainedRevision: string | null): OpticExecution {
    const { request, question, grant } = run;
    if (question instanceof StructuralObserver) {
      return new StructuralFoldExecution({ ...opened, receipt: run.receipt, question, budget: grant.budget });
    }
    if (question instanceof WitnessSequenceQuestion) {
      return new WitnessSequenceExecution({ ...run, ...opened, question, authorize: target => this.#authorizeWitnessTarget(target) });
    }
    if (pagedQuestion(question)) {
      return this.#pagedExecution({ ...run, question }, opened, retainedRevision);
    }
    return this.#execution({ ...run, question, ...opened, openContent: (handle) => {
      if (!this.#openContent) { throw new OpticQuestionError('Content streams are unavailable'); }
      return this.#openContent(request, handle);
    } });
  }

  async #authorizeWitnessTarget(target: WarpReadRequest) {
    const decision = await this.#access.authorizeRead(target);
    return decision instanceof WarpReadGrant ? decision : null;
  }

  #pagedExecution(run: GrantedRead & { question: EntityInventoryQuestion | EdgesAroundQuestion | TraversalQuestion }, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, retainedRevision: string | null): OpticExecution {
    const { request, question, grant } = run;
    const first = { retainedRevision, request, budget: grant.budget, spent: ReadAccounting.NONE };
    if (question instanceof EntityInventoryQuestion) {
      if (!this.#createId) { throw new OpticQuestionError('Inventory identity provider is unavailable'); }
      const cursor = new MeteredAdmissionInventory(opened.cone.reader, opened.basis);
      const pager = new ConeInventoryPager(cursor, request.graph, this.#createId);
      return new PagerSession({ ...first, cursor: 0, pager }).execution(this.#pageRun({ ...run, question, first: request }));
    }
    if (question instanceof EdgesAroundQuestion) {
      const pager = new ConeNeighbourhoodPager({ ...opened, subject: question.subject, rule: EdgesAroundRule.INSTANCE });
      return new PagerSession({ ...first, cursor: ConeNeighbourhoodCursor.START, pager }).execution(this.#pageRun({ ...run, question, first: request }));
    }
    const pager = new ConeTraversalPager({ ...opened, aperture: question.aperture });
    return new PagerSession({ ...first, cursor: TraversalCursor.START, pager }).execution(this.#pageRun({ ...run, question, first: request }));
  }

  /** What one page needs under `grant`, the grant access gave this read: the first one, or a resume's new one. */
  #pageRun(page: { readonly question: PagedOpticQuestion; readonly grant: ReadGrant; readonly receipt: ObservationReceipts; readonly first: WarpReadRequest }): SessionPageRun {
    const { question, grant, receipt, first } = page;
    return {
      pageSize: question.pageSize, grant: grant.budget, sessions: this.#sessions, receipt,
      reportDefect: (error: Error) => { reportUnseenReadDefect(this.#logger, first, error); },
    };
  }

  /** Opens the cone and fixes the read's basis, or settles the read as failed. */
  async #basis(run: GrantedRead, onSettled?: () => void): Promise<{ readonly cone: ConeLaneBasis; readonly basis: ConeBasis } | OpticObservation> {
    const { receipt } = run;
    const cone = await this.#openCone(receipt, onSettled);
    if (cone instanceof OpticObservation) {
      return cone;
    }
    const basis = await this.#advance(cone, run);
    if (basis instanceof ConeCapturedBasisObstruction) {
      return new OpticObservation(receipt.failed(CAPTURE_UNAVAILABLE), onSettled);
    }
    if (basis instanceof ConeObstruction) {
      const failure = coneObstructionFailure(basis);
      return new OpticObservation(receipt.failed(failure.reason, { repairHints: readObstructionHints(basis) }), onSettled);
    }
    return basis instanceof OpticReceipt ? new OpticObservation(basis, onSettled) : { cone, basis };
  }

  /**
   * Reads the caller's question once, before access decides it. The port decides this frozen
   * request, and the read answers it, so a caller that changes its question object afterwards
   * changes nothing.
   */
  #fixed(asked: ConeReadRequest, question: AnswerableQuestion): WarpReadRequest {
    const { observer, purpose, budget } = asked;
    const target = readQuestionTarget(question);
    return new WarpReadRequest({ projection: question instanceof StructuralObserver ? question.plan : null, witnessScope: question instanceof StructuralObserver ? 'fold' : question instanceof WitnessSequenceQuestion ? 'sequence' : null, graph: this.#graph, strandId: this.#strandId, retention: asked.retention ?? null, observer, purpose, question: question.name, ...target, budget });
  }

  async #advance(cone: ConeLaneBasis, run: GrantedRead): Promise<ConeBasis | ConeObstruction | OpticReceipt> {
    try {
      const capture = await resolveTraversalCapture(run.capture);
      return capture === null ? await cone.advance() : await cone.advanceCaptured(capture);
    } catch (error) {
      if (!(error instanceof Error)) { throw error; }
      return readingFailure(error, run.receipt);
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

  /**
   * One exact answer: its records are charged before it reads, and its bytes before it is
   * delivered. Its receipts report the charged bytes, so a cancel that arrives while the
   * consumer's `next()` is pending reports bytes that were charged but not delivered.
   */
  #execution(run: ExactRun): OpticExecution {
    const { receipt } = run;
    const cost = ConeExactReader.cost(run.question);
    let records = 0;
    let bytes = 0;
    return {
      cancelled: () => receipt.cancelled(records, { bytes }),
      failed: (cause: string) => receipt.failed(cause, { records, bytes }),
      reportDefect: (error: Error) => { reportUnseenReadDefect(this.#logger, run.request, error); },
      async *readings(): AsyncGenerator<OpticAnswer, OpticReceipt, undefined> {
        if (cost > run.grant.budget.records) {
          return receipt.exhausted(records);
        }
        const reading = await exactReading(run);
        if (reading instanceof OpticReceipt) { return reading; }
        records += cost;
        const answer = projectedAnswer(run, reading);
        if (answer === null) { return receipt.exhausted(records); }
        const size = readingByteSize(answer);
        if (size > run.grant.budget.bytes) {
          return receipt.exhausted(records);
        }
        // Charged, not yet delivered: the consumer receives the reading at its next `next()`.
        bytes = size;
        yield answer;
        return receipt.completed(records, { bytes });
      },
    };
  }

}

/** A decoder may inspect its trace only when that trace fits the observer's grant. */
function projectedAnswer(run: ExactRun, trace: OpticAnswer): OpticAnswer | null {
  if (!(run.question instanceof WitnessPropertyQuestion)) { return trace; }
  if (!(trace instanceof OpticReading)) { throw new OpticQuestionError('Expected a property trace'); }
  return readingByteSize(trace) > run.grant.budget.bytes ? null : run.question.project(trace);
}

/** The exact answer, or a failed receipt when the store reports a known operational failure. */
async function exactReading(run: ExactRun): Promise<OpticAnswer | OpticReceipt> {
  try {
    return await ConeExactReader.answer(run.question, run);
  } catch (error) {
    const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
    if (cause === null) { throw error; }
    return run.receipt.failed(cause);
  }
}

function answerable(question: OpticQuestion): question is AnswerableQuestion {
  return pagedQuestion(question) || question instanceof StructuralObserver || question instanceof WitnessSequenceQuestion || ConeExactReader.answers(question);
}

function pagedQuestion(question: OpticQuestion): question is EntityInventoryQuestion | EdgesAroundQuestion | TraversalQuestion {
  return question instanceof EntityInventoryQuestion || question instanceof EdgesAroundQuestion || question instanceof TraversalQuestion;
}

function boundAdmission(read: AdmissionRead, identity: string): AdmissionRead {
  const request = new WarpReadRequest({ ...read.request, revision: identity });
  return { ...read, request, receipt: new ObservationReceipts(request) };
}

function previousCharges(read: AdmissionRead): ReadAccounting | undefined {
  return read.resumed?.spent;
}

function authorizedGrant(read: AdmissionRead, decision: ReadGrant | WarpAccessDenied): ReadGrant | OpticReceipt {
  const spent = previousCharges(read);
  if (decision instanceof WarpAccessDenied) {
    return read.receipt.refused(`access-denied: ${decision.cause}`, spent);
  }
  if (read.question instanceof TraversalQuestion) {
    const refusal = traversalRefusal(read.question, decision);
    return refusal === null ? decision : read.receipt.refused(refusal, spent);
  }
  return decision instanceof WarpReadGrant ? decision : read.receipt.refused('access-denied: the access boundary gave no grant', spent);
}

function traversalRefusal(question: TraversalQuestion, grant: ReadGrant): string | null {
  if (!WarpTraversalReadGrant.is(grant)) {
    return TRAVERSAL_GRANT_REQUIRED;
  }
  if (grant.aperture.labels.labels !== null && question.aperture.maxDepth > 0) {
    // Selection records are shared across labels. Refuse before their costs can disclose excluded adjacency.
    return LABEL_RESTRICTED_GRANT;
  }
  return new EffectiveAperture(question.aperture, grant.aperture).evaluable() === null ? APERTURE_NOT_AUTHORIZED : null;
}

function isZeroDepthTraversal(question: AnswerableQuestion): boolean {
  return question instanceof TraversalQuestion && question.aperture.maxDepth === 0;
}

async function retentionBasis(cone: ConeLaneBasis, capture: CapturedConeBasis | null) {
  if (capture !== null) { return await cone.storedCapture(capture); }
  const premise = await cone.writePremise();
  return premise instanceof ConeWritePremise ? premise.stored : premise;
}

async function resolveTraversalCapture(capture: TraversalCapture | null): Promise<CapturedConeBasis | null> {
  return capture instanceof StrandTraversalCapture ? await capture.resolve() : capture;
}

function readingFailure(error: Error, receipts: ObservationReceipts): OpticReceipt {
  const cause = readOperationalFailure(error, 'reading');
  if (cause === null) { throw error; }
  return receipts.failed(cause);
}
