import type Coordinate from '../../api/Coordinate.ts';
import { coneObstructionFailure } from '../../api/ConeObstructionFailure.ts';
import type { CreateOpaqueId } from '../../api/createOpaqueId.ts';
import EdgesAroundQuestion from '../../api/EdgesAroundQuestion.ts';
import EntityInventoryQuestion from '../../api/EntityInventoryQuestion.ts';
import type ObserverIdentity from '../../api/ObserverIdentity.ts';
import OpticObservation, { type OpticExecution } from '../../api/OpticObservation.ts';
import OpticReceipt from '../../api/OpticReceipt.ts';
import type OpticQuestion from '../../api/OpticQuestion.ts';
import type PageContinuation from '../../api/PageContinuation.ts';
import PagedOpticQuestion from '../../api/PagedOpticQuestion.ts';
import type Purpose from '../../api/Purpose.ts';
import ReadAccounting from '../../api/ReadAccounting.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import WarpReadGrant from '../../api/WarpReadGrant.ts';
import WarpReadRequest from '../../api/WarpReadRequest.ts';
import MeteredAdmissionInventory from '../../entity/MeteredAdmissionInventory.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../errors/DerivedBasisRebuildRequiredError.ts';
import HistoricalBasisUnavailableError from '../../errors/HistoricalBasisUnavailableError.ts';
import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import ConeFrontier from '../cone/ConeFrontier.ts';
import ConeOwnedReferenceObstruction from '../cone/ConeOwnedReferenceObstruction.ts';
import ConeReader from '../cone/ConeReader.ts';
import type StoredConeBasis from '../cone/StoredConeBasis.ts';
import type HistoricalBasisResolver from '../cone/recovery/HistoricalBasisResolver.ts';
import type VerifiedDerivationRecord from '../cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../cone/recovery/WitnessedFrontierDerivation.ts';
import type { OpenCapturedContent } from './ConeContentReader.ts';
import ConeExactReader, { type ExactQuestion } from './ConeExactReader.ts';
import ConeInventoryPager from './ConeInventoryPager.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from './ConeNeighbourhoodPager.ts';
import EdgesAroundRule from './EdgesAroundRule.ts';
import ObservationReceipts from './ObservationReceipts.ts';
import PagerSession from './PagerSession.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';
import ReadPageRefusal from './ReadPageRefusal.ts';
import type ReadPageSession from './ReadPageSession.ts';
import ReadPageSessions from './ReadPageSessions.ts';
import readQuestionTarget from './ReadQuestionTarget.ts';
import reportUnseenReadDefect from './reportUnseenReadDefect.ts';

/** Discriminated target locating a pinned historical basis without fallback replay (#1484). */
export type HistoricalReadTarget =
  | Readonly<{ readonly kind: 'coordinate'; readonly coordinate: Coordinate | string }>
  | Readonly<{ readonly kind: 'revision'; readonly revision: string }>
  | Readonly<{ readonly kind: 'derivation'; readonly derivationId: string }>
  | Readonly<{
    readonly kind: 'verified';
    readonly derivation: VerifiedDerivationRecord | WitnessedFrontierDerivation;
    readonly expectedFrontier?: ConeFrontier | ReadonlyMap<string, string>;
  }>;

/** Request to execute one bounded `OpticQuestion` against a pinned historical basis (#1484). */
export type HistoricalConeReadRequest = Readonly<{
  readonly target: HistoricalReadTarget;
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion;
  readonly continuation?: PageContinuation | null;
  readonly onSettled?: () => void;
}>;

/** Constructor options for `HistoricalConeReadExecutor` (#1484). */
export type HistoricalConeReadExecutorOptions = Readonly<{
  readonly graph: string;
  readonly store: ConeRecordStorePort;
  readonly access: Pick<WarpAccessPort, 'authorizeRead'>;
  readonly resolver: HistoricalBasisResolver;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly createId?: CreateOpaqueId;
  readonly openContent?: (request: WarpReadRequest, handle: string) => ReturnType<OpenCapturedContent>;
  readonly logger?: LoggerPort;
}>;

type HistoricalQuestion = ExactQuestion | EdgesAroundQuestion | EntityInventoryQuestion;

/**
 * Runs bounded Optic reads against a pinned historical basis resolved in O(1)
 * via `HistoricalBasisResolver` (#1484). Authorization always runs before
 * storage resolution, `writerTips` and `[0..H]` replay are never invoked, and
 * unmaterialized or pre-epoch bases settle as failed receipts with zero charges.
 */
export default class HistoricalConeReadExecutor {
  readonly #graph: string;
  readonly #reader: ConeReader;
  readonly #access: Pick<WarpAccessPort, 'authorizeRead'>;
  readonly #resolver: HistoricalBasisResolver;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #createId: CreateOpaqueId | undefined;
  readonly #openContent: ((request: WarpReadRequest, handle: string) => ReturnType<OpenCapturedContent>) | undefined;
  readonly #logger: LoggerPort;
  readonly #sessions = new ReadPageSessions();
  readonly #requestTargets = new WeakMap<WarpReadRequest, string>();

  constructor(options: HistoricalConeReadExecutorOptions) {
    this.#graph = options.graph;
    this.#reader = new ConeReader(options.store);
    this.#access = options.access;
    this.#resolver = options.resolver;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    this.#createId = options.createId;
    this.#openContent = options.openContent;
    this.#logger = options.logger ?? nullLogger;
    Object.freeze(this);
  }

  async read(asked: HistoricalConeReadRequest): Promise<OpticObservation> {
    const { onSettled, question } = asked;
    if (!isHistoricalQuestion(question)) {
      throw new OpticQuestionError('A historical cone read answers an exact, edges-around, or entity-inventory question');
    }
    const request = this.#buildRequest(asked, question);
    const targetKey = canonicalHistoricalTargetKey(asked.target);
    this.#requestTargets.set(request, targetKey);
    const receipt = new ObservationReceipts(request);
    const resumed = await this.#resumed(asked.continuation ?? null, { request, target: asked.target, targetKey });
    if (resumed instanceof ReadPageRefusal) {
      return new OpticObservation(receipt.refused(resumed.cause, resumed.spent), onSettled);
    }
    const grant = await this.#grantPage(request, receipt, resumed);
    if (grant instanceof OpticReceipt) {
      return new OpticObservation(grant, onSettled);
    }
    return await this.#runGranted({ asked, question, request, receipt, grant, resumed });
  }

  async #runGranted(run: Readonly<{
    readonly asked: HistoricalConeReadRequest;
    readonly question: HistoricalQuestion;
    readonly request: WarpReadRequest;
    readonly receipt: ObservationReceipts;
    readonly grant: WarpReadGrant;
    readonly resumed: ReadPageSession | null;
  }>): Promise<OpticObservation> {
    const { asked, question, request, receipt, grant, resumed } = run;
    if (resumed !== null && question instanceof PagedOpticQuestion) {
      const reportDefect = (error: Error) => { reportUnseenReadDefect(this.#logger, resumed.request, error); };
      const execution = resumed.execution({
        pageSize: question.pageSize, grant: grant.budget, sessions: this.#sessions, receipt, reportDefect,
      });
      return new OpticObservation(execution, asked.onSettled);
    }
    const basis = await this.#resolveBasis(asked.target, receipt);
    if (basis instanceof OpticReceipt) {
      return new OpticObservation(basis, asked.onSettled);
    }
    const execution = await this.#execute({ question, request, grant, receipt, basis });
    return new OpticObservation(execution, asked.onSettled);
  }

  async #resumed(
    continuation: PageContinuation | null,
    binding: Readonly<{ readonly request: WarpReadRequest; readonly target: HistoricalReadTarget; readonly targetKey: string }>,
  ): Promise<ReadPageSession | ReadPageRefusal | null> {
    if (continuation === null) {
      return null;
    }
    const session = this.#sessions.take(continuation);
    if (session instanceof ReadPageRefusal) {
      return session;
    }
    return await this.#validateResumedSession(session, binding);
  }

  async #validateResumedSession(
    session: ReadPageSession,
    binding: Readonly<{ readonly request: WarpReadRequest; readonly target: HistoricalReadTarget; readonly targetKey: string }>,
  ): Promise<ReadPageSession | ReadPageRefusal> {
    try {
      if (this.#bindsSession(session, binding)) {
        return session;
      }
    } catch (error) {
      await session.releasePin(this.#sessions);
      throw error;
    }
    await session.releasePin(this.#sessions);
    return new ReadPageRefusal('continuation-binding-mismatch', session.spent);
  }

  #bindsSession(
    session: ReadPageSession,
    binding: Readonly<{ readonly request: WarpReadRequest; readonly target: HistoricalReadTarget; readonly targetKey: string }>,
  ): boolean {
    if (!session.binds(binding.request) || this.#requestTargets.get(session.request) !== binding.targetKey) {
      return false;
    }
    return binding.target.kind !== 'verified' || this.#validVerifiedTarget(binding.target);
  }

  #validVerifiedTarget(target: Extract<HistoricalReadTarget, { readonly kind: 'verified' }>): boolean {
    try {
      const stored = this.#resolver.fromVerifiedDerivation(target.derivation, target.expectedFrontier);
      return this.#ownedReferencesAdmitted(stored);
    } catch (error) {
      if (error instanceof Error && isVerifiedTargetMismatchError(error)) {
        return false;
      }
      throw error;
    }
  }

  #ownedReferencesAdmitted(stored: StoredConeBasis): boolean {
    if (!stored.basis.ownedReferences.holdsOwnedFacts) {
      return true;
    }
    return this.#admission.markObstruction(`historical cone basis ${stored.revision}`) === null;
  }

  async #grantPage(
    request: WarpReadRequest,
    receipt: ObservationReceipts,
    resumed: ReadPageSession | null,
  ): Promise<WarpReadGrant | OpticReceipt> {
    let granted = false;
    try {
      const grant = await this.#authorize(request, receipt, resumed?.spent);
      granted = !(grant instanceof OpticReceipt);
      return grant;
    } finally {
      if (!granted) {
        await resumed?.releasePin(this.#sessions);
      }
    }
  }

  close(): void {
    this.#sessions.close();
  }

  releasePins(): Promise<void> {
    return this.#sessions.releasePins();
  }

  #buildRequest(asked: HistoricalConeReadRequest, question: HistoricalQuestion): WarpReadRequest {
    const target = readQuestionTarget(question);
    return new WarpReadRequest({
      graph: this.#graph,
      observer: asked.observer,
      purpose: asked.purpose,
      question: question.name,
      ...target,
      budget: asked.budget,
    });
  }

  async #authorize(
    request: WarpReadRequest,
    receipt: ObservationReceipts,
    spent?: ReadAccounting,
  ): Promise<WarpReadGrant | OpticReceipt> {
    const decision = await this.#access.authorizeRead(request);
    if (decision instanceof WarpAccessDenied) {
      return receipt.refused(`access-denied: ${decision.cause}`, spent);
    }
    return decision instanceof WarpReadGrant
      ? decision
      : receipt.refused('access-denied: the access boundary gave no grant', spent);
  }

  async #resolveBasis(target: HistoricalReadTarget, receipt: ObservationReceipts): Promise<ConeBasis | OpticReceipt> {
    try {
      const stored = await resolveTarget(this.#resolver, target);
      return this.#admitOwnedReferences(stored, receipt);
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'opening') : null;
      if (cause === null) {
        throw error;
      }
      return receipt.failed(cause);
    }
  }

  #admitOwnedReferences(stored: StoredConeBasis, receipt: ObservationReceipts): ConeBasis | OpticReceipt {
    if (!stored.basis.ownedReferences.holdsOwnedFacts) {
      return stored.basis;
    }
    const refusal = this.#admission.markObstruction(`historical cone basis ${stored.revision}`);
    if (refusal === null) {
      return stored.basis;
    }
    const failure = coneObstructionFailure(new ConeOwnedReferenceObstruction(refusal));
    return receipt.failed(failure.reason, { repairHints: failure.repairHints });
  }

  async #execute(run: Readonly<{
    readonly question: HistoricalQuestion;
    readonly request: WarpReadRequest;
    readonly grant: WarpReadGrant;
    readonly receipt: ObservationReceipts;
    readonly basis: ConeBasis;
  }>): Promise<OpticExecution | OpticReceipt> {
    const { question, request, grant, receipt, basis } = run;
    const reportDefect = (error: Error) => { reportUnseenReadDefect(this.#logger, request, error); };
    const cone = Object.freeze({ reader: this.#reader });
    if (question instanceof EntityInventoryQuestion) {
      return await this.#inventoryExecution({ question, request, grant, receipt, basis, reportDefect });
    }
    if (question instanceof EdgesAroundQuestion) {
      const pager = new ConeNeighbourhoodPager({ cone, basis, subject: question.subject, rule: EdgesAroundRule.INSTANCE });
      const session = new PagerSession({ request, budget: grant.budget, spent: ReadAccounting.NONE, cursor: ConeNeighbourhoodCursor.START, pager });
      return session.execution({ pageSize: question.pageSize, grant: grant.budget, sessions: this.#sessions, receipt, reportDefect });
    }
    return this.#exactExecution({ cone, basis, receipt, request, grant, question, reportDefect });
  }

  #exactExecution(run: Readonly<{
    readonly cone: Readonly<{ readonly reader: ConeReader }>;
    readonly basis: ConeBasis;
    readonly receipt: ObservationReceipts;
    readonly request: WarpReadRequest;
    readonly grant: WarpReadGrant;
    readonly question: ExactQuestion;
    readonly reportDefect: (error: Error) => void;
  }>): OpticExecution {
    return ConeExactReader.execution({
      cone: run.cone,
      basis: run.basis,
      receipt: run.receipt,
      budget: run.grant.budget,
      question: run.question,
      reportDefect: run.reportDefect,
      openContent: (handle) => {
        if (!this.#openContent) {
          throw new OpticQuestionError('Content streams are unavailable');
        }
        return this.#openContent(run.request, handle);
      },
    });
  }

  async #inventoryExecution(run: Readonly<{
    readonly question: EntityInventoryQuestion;
    readonly request: WarpReadRequest;
    readonly grant: WarpReadGrant;
    readonly receipt: ObservationReceipts;
    readonly basis: ConeBasis;
    readonly reportDefect: (error: Error) => void;
  }>): Promise<OpticExecution | OpticReceipt> {
    if (!this.#createId) {
      throw new OpticQuestionError('Inventory identity provider is unavailable');
    }
    const cursor = new MeteredAdmissionInventory(this.#reader, run.basis);
    const pager = new ConeInventoryPager(cursor, run.request.graph, this.#createId);
    const failure = await this.#pinRoot(pager, run.basis);
    if (failure !== null) {
      return run.receipt.failed(failure);
    }
    const session = new PagerSession({ request: run.request, budget: run.grant.budget, spent: ReadAccounting.NONE, cursor: 0, pager });
    return session.execution({
      pageSize: run.question.pageSize,
      grant: run.grant.budget,
      sessions: this.#sessions,
      receipt: run.receipt,
      reportDefect: run.reportDefect,
    });
  }

  async #pinRoot(owner: object, basis: ConeBasis): Promise<string | null> {
    if (basis.root.isEmpty()) {
      return null;
    }
    try {
      this.#sessions.holdPin(owner, await this.#reader.pinReadRoot(basis.root));
      return null;
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) {
        throw error;
      }
      return cause;
    }
  }
}

function isHistoricalQuestion(question: OpticQuestion): question is HistoricalQuestion {
  return ConeExactReader.answers(question)
    || question instanceof EdgesAroundQuestion
    || question instanceof EntityInventoryQuestion;
}

async function resolveTarget(
  resolver: HistoricalBasisResolver,
  target: HistoricalReadTarget,
): Promise<StoredConeBasis> {
  if (target.kind === 'coordinate') {
    return await resolver.fromCoordinate(target.coordinate);
  }
  if (target.kind === 'revision') {
    return await resolver.fromRevision(target.revision);
  }
  if (target.kind === 'derivation') {
    return await resolver.fromDerivationId(target.derivationId);
  }
  return resolver.fromVerifiedDerivation(target.derivation, target.expectedFrontier);
}

function canonicalHistoricalTargetKey(target: HistoricalReadTarget): string {
  if (target.kind === 'coordinate') {
    const raw = typeof target.coordinate === 'string' ? target.coordinate : target.coordinate.toString();
    return `coordinate:${raw}`;
  }
  if (target.kind === 'revision') {
    return `revision:${target.revision}`;
  }
  if (target.kind === 'derivation') {
    return `derivation:${target.derivationId}`;
  }
  return canonicalVerifiedTargetKey(target.derivation, target.expectedFrontier);
}

function canonicalVerifiedTargetKey(
  derivation: VerifiedDerivationRecord | WitnessedFrontierDerivation,
  expectedFrontier?: ConeFrontier | ReadonlyMap<string, string>,
): string {
  const record = derivation instanceof WitnessedFrontierDerivation ? derivation.derivation : derivation;
  const derivationId = record.derivationId ?? '';
  return [
    'verified',
    framePart(record.lane),
    framePart(record.revision),
    framePart(derivationId),
    framePart(record.admissionLaw),
    framePart(record.derivationLaw),
    framePart(record.root.isEmpty() ? '' : record.root.revision()),
    canonicalRecordFrontierKey(record.frontier),
    framePart(record.ownedReferences.holdsOwnedFacts ? 'held' : 'none'),
    canonicalFrontierKey(expectedFrontier),
  ].join(':');
}

function canonicalRecordFrontierKey(frontier: ConeFrontier): string {
  const entries = frontier.entries().map(
    ([writer, pos]) => `${framePart(writer)}=${framePart(pos.sha)}@${framePart(String(pos.lamport))}`,
  );
  return `frontier:${entries.join(',')}`;
}

function canonicalFrontierKey(expected?: ConeFrontier | ReadonlyMap<string, string>): string {
  if (expected === undefined) {
    return 'none';
  }
  const pairs = expected instanceof ConeFrontier
    ? expected.entries().map(([writer, pos]) => `${framePart(writer)}=${framePart(pos.sha)}`)
    : [...expected.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([writer, sha]) => `${framePart(writer)}=${framePart(sha)}`);
  return `set:${pairs.join(',')}`;
}

function isVerifiedTargetMismatchError(error: Error): boolean {
  return error instanceof ConeRecordError
    || error instanceof DerivedBasisRebuildRequiredError
    || error instanceof HistoricalBasisUnavailableError;
}

function framePart(value: string): string {
  return `${value.length}:${value}`;
}
