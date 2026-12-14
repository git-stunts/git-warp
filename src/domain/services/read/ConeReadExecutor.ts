import StructuralObserver from '../../api/StructuralObserver.ts';
import StructuralFoldExecution from './StructuralFoldExecution.ts';
import WitnessSequenceQuestion from '../../api/WitnessSequenceQuestion.ts';
import WitnessSequenceExecution from './WitnessSequenceExecution.ts';
import type RetainedConeRead from './RetainedConeRead.ts';
import type { CreateOpaqueId } from '../../api/createOpaqueId.ts';
import EntityInventoryQuestion from '../../api/EntityInventoryQuestion.ts';
import MeteredAdmissionInventory from '../../entity/MeteredAdmissionInventory.ts';
import ConeInventoryPager from './ConeInventoryPager.ts';
import reportUnseenReadDefect from './reportUnseenReadDefect.ts';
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
import InvalidWriterRefNamespaceError from '../../errors/InvalidWriterRefNamespaceError.ts';
import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import TraversalApertureError from '../../errors/TraversalApertureError.ts';
import WarpReadGrantError from '../../errors/WarpReadGrantError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import StrandTraversalCapture from '../cone/StrandTraversalCapture.ts';
import type CapturedConeBasis from '../cone/CapturedConeBasis.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import ConeCapturedBasisObstruction from '../cone/ConeCapturedBasisObstruction.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeObstruction from '../cone/ConeObstruction.ts';
import type { AcquisitionAndExtensionGuardOptions } from '../cone/recovery/AcquisitionAndExtensionGuard.ts';
import ConeExactReader from './ConeExactReader.ts';
import ObservationReceipts from './ObservationReceipts.ts';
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

const CAPTURE_UNAVAILABLE = 'captured-traversal-basis-unavailable';
const BINDING_MISMATCH = 'continuation-binding-mismatch';
const TRAVERSAL_GRANT_REQUIRED = 'access-denied: traversal requires an explicit valid aperture grant';
const LABEL_RESTRICTED_GRANT = 'access-denied: traversal grants restricted by edge label are unavailable';
const APERTURE_NOT_AUTHORIZED = 'access-denied: the grant authorizes less than the requested traversal aperture';
const RESTRICTED_STRUCTURAL_FOLD = 'access-denied: restricted structural folds are unavailable';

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
  readonly #acquisitionGuard: AcquisitionAndExtensionGuardOptions | undefined;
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
    readonly acquisitionGuard?: AcquisitionAndExtensionGuardOptions;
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
    this.#acquisitionGuard = fields.acquisitionGuard;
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
    const grant = await this.#grantPage(admitted);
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
      reportDefect: (error: Error) => { reportUnseenReadDefect(this.#logger, run.request, error); },
    } : await this.#firstPage(run, { cone, basis: stored.basis }, stored.revision);
    if (execution instanceof OpticReceipt) { return new OpticObservation(execution, onSettled); }
    return new OpticObservation(retention.execution({ ...run, execution, basis: stored.revision }), onSettled);
  }

  async #storedBasis(cone: ConeLaneBasis, run: GrantedRead) {
    try {
      const capture = await resolveTraversalCapture(run.capture);
      const result = await retentionBasis(cone, capture, this.#acquisitionGuard);
      return result instanceof ConeObstruction ? coneObstructionReceipt(result, run.receipt) : result;
    } catch (error) {
      if (!(error instanceof Error)) { throw error; }
      return readingFailure(error, run.receipt);
    }
  }

  async #grantPage(read: AdmissionRead): Promise<ReadGrant | OpticReceipt> {
    const { resumed } = read;
    let granted = false;
    try {
      const grant = await this.#authorized(read);
      granted = !(grant instanceof OpticReceipt);
      return grant;
    } finally {
      if (!granted) { await resumed?.releasePin(this.#sessions); }
    }
  }

  async #admit(asked: ConeReadRequest, question: AnswerableQuestion): Promise<AdmissionRead | OpticReceipt> {
    const request = this.#fixed(asked, question);
    const receipt = new ObservationReceipts(request);
    const resumed = await this.#resumed(asked.continuation ?? null, request);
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
    if (this.#captureTraversal === null) { return receipt.failed(CAPTURE_UNAVAILABLE); }
    try {
      return await this.#captureTraversal();
    } catch (error) {
      const cause = error instanceof Error ? captureFailureCause(error) : null;
      if (cause === null) { throw error; }
      return receipt.failed(cause);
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

  releasePins(): Promise<void> {
    return this.#sessions.releasePins();
  }

  /** The session a continuation resumes, null for a first read, or the refusal of the resume. */
  async #resumed(continuation: PageContinuation | null, request: WarpReadRequest): Promise<ReadPageSession | ReadPageRefusal | null> {
    if (continuation === null) {
      return null;
    }
    const session = this.#sessions.take(continuation);
    if (session instanceof ReadPageRefusal || session.binds(request)) {
      return session;
    }
    await session.releasePin(this.#sessions);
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
    return opened instanceof OpticObservation ? opened : new OpticObservation(await this.#firstPage(run, opened, null), onSettled);
  }

  /** The first read of a question: the first page of a paged question, which starts its session, or an exact answer. */
  async #firstPage(run: GrantedRead, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, retainedRevision: string | null): Promise<OpticExecution | OpticReceipt> {
    const { request, question, grant } = run;
    const reportDefect = (error: Error) => reportUnseenReadDefect(this.#logger, request, error);
    if (question instanceof StructuralObserver) {
      const execution = new StructuralFoldExecution({ ...opened, reportDefect, receipt: run.receipt, question, budget: grant.budget });
      return await this.#pinnedWitness(execution, opened);
    }
    if (question instanceof WitnessSequenceQuestion) {
      const execution = new WitnessSequenceExecution({ ...run, ...opened, reportDefect, question, authorize: target => this.#authorizeWitnessTarget(target) });
      return await this.#pinnedWitness(execution, opened);
    }
    if (pagedQuestion(question)) {
      return await this.#pagedExecution({ ...run, question }, opened, retainedRevision);
    }
    return ConeExactReader.execution({
      ...opened, receipt: run.receipt, budget: grant.budget, question,
      reportDefect,
      openContent: handle => {
        if (!this.#openContent) { throw new OpticQuestionError('Content streams are unavailable'); }
        return this.#openContent(request, handle);
      },
    });
  }

  async #pinnedWitness(execution: StructuralFoldExecution | WitnessSequenceExecution, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }): Promise<OpticExecution | OpticReceipt> {
    const failure = await this.#pinRoot(execution, opened);
    if (failure !== null) { return execution.failed(failure); }
    return {
      readings: cancelled => execution.readings(cancelled),
      cancelled: () => execution.cancelled(),
      failed: cause => execution.failed(cause),
      reportDefect: error => execution.reportDefect(error),
      releaseAfter: () => this.#sessions.release(execution),
    };
  }

  async #authorizeWitnessTarget(target: WarpReadRequest) {
    const decision = await this.#access.authorizeRead(target);
    return decision instanceof WarpReadGrant ? decision : null;
  }

  async #pagedExecution(run: GrantedRead & { question: EntityInventoryQuestion | EdgesAroundQuestion | TraversalQuestion }, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, retainedRevision: string | null): Promise<OpticExecution | OpticReceipt> {
    const { request, question, grant } = run;
    const first = { retainedRevision, request, budget: grant.budget, spent: ReadAccounting.NONE };
    if (question instanceof EntityInventoryQuestion) {
      return await this.#firstInventoryPage({ ...run, question }, opened, retainedRevision);
    }
    if (question instanceof EdgesAroundQuestion) {
      const pager = new ConeNeighbourhoodPager({ ...opened, subject: question.subject, rule: EdgesAroundRule.INSTANCE });
      return new PagerSession({ ...first, cursor: ConeNeighbourhoodCursor.START, pager }).execution(this.#pageRun({ ...run, question, first: request }));
    }
    const pager = new ConeTraversalPager({ ...opened, aperture: question.aperture });
    return new PagerSession({ ...first, cursor: TraversalCursor.START, pager }).execution(this.#pageRun({ ...run, question, first: request }));
  }

  async #firstInventoryPage(run: GrantedRead & { readonly question: EntityInventoryQuestion }, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }, retainedRevision: string | null): Promise<OpticExecution | OpticReceipt> {
    if (!this.#createId) { throw new OpticQuestionError('Inventory identity provider is unavailable'); }
    const { request, question, grant } = run;
    const cursor = new MeteredAdmissionInventory(opened.cone.reader, opened.basis);
    const pager = new ConeInventoryPager(cursor, request.graph, this.#createId);
    const failure = await this.#pinRoot(pager, opened);
    if (failure !== null) { return run.receipt.failed(failure); }
    const session = new PagerSession({ retainedRevision, request, budget: grant.budget, spent: ReadAccounting.NONE, cursor: 0, pager });
    return session.execution(this.#pageRun({ ...run, question, first: request }));
  }

  async #pinRoot(owner: object, opened: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }): Promise<string | null> {
    if (opened.basis.root.isEmpty()) { return null; }
    try {
      this.#sessions.holdPin(owner, await opened.cone.reader.pinReadRoot(opened.basis.root));
      return null;
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return cause;
    }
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
    if (basis instanceof ConeObstruction) {
      return new OpticObservation(coneObstructionReceipt(basis, receipt), onSettled);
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
      return capture === null ? await cone.acquireCurrentObservation(this.#acquisitionGuard) : await cone.advanceCaptured(capture, this.#acquisitionGuard);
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
  const refusal = questionGrantRefusal(read.question, decision);
  return refusal === null ? decision : read.receipt.refused(refusal, spent);
}

function questionGrantRefusal(question: AnswerableQuestion, decision: ReadGrant): string | null {
  if (question instanceof TraversalQuestion) {
    return traversalRefusal(question, decision);
  }
  if (!(decision instanceof WarpReadGrant)) {
    return 'access-denied: the access boundary gave no grant';
  }
  return isRestrictedFold(question) ? RESTRICTED_STRUCTURAL_FOLD : null;
}

function isRestrictedFold(question: AnswerableQuestion): boolean {
  return question instanceof StructuralObserver && !question.plan.matchesAllSubjects();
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

async function retentionBasis(cone: ConeLaneBasis, capture: CapturedConeBasis | null, guard?: AcquisitionAndExtensionGuardOptions) {
  return capture !== null ? await cone.storedCapture(capture, guard) : await cone.acquireRetainedCurrentObservation(guard);
}

async function resolveTraversalCapture(capture: TraversalCapture | null): Promise<CapturedConeBasis | null> {
  return capture instanceof StrandTraversalCapture ? await capture.resolve() : capture;
}

function captureFailureCause(error: Error): string | null {
  if (readOperationalFailure(error, 'opening') === null) { return null; }
  return error instanceof InvalidWriterRefNamespaceError ? error.code : CAPTURE_UNAVAILABLE;
}

function readingFailure(error: Error, receipts: ObservationReceipts): OpticReceipt {
  const cause = readOperationalFailure(error, 'reading');
  if (cause === null) { throw error; }
  return receipts.failed(cause);
}

function coneObstructionReceipt(obstruction: ConeObstruction, receipt: ObservationReceipts): OpticReceipt {
  if (obstruction instanceof ConeCapturedBasisObstruction) { return receipt.failed(CAPTURE_UNAVAILABLE); }
  const failure = coneObstructionFailure(obstruction);
  return receipt.failed(failure.reason, { repairHints: failure.repairHints });
}
