import type {
  CustodyEvidenceOutcome,
  CustodyObservation,
  CustodyTransition,
} from '../../src/domain/services/custody/CustodyOutcome.ts';
import type CustodyIndeterminate from '../../src/domain/services/custody/CustodyIndeterminate.ts';
import type { CustodyPhase, CustodyStage } from '../../src/domain/services/custody/CustodyVocabulary.ts';
import type ObservationCustodyIdentity from '../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import type ObservationCustodyPage from '../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';

/**
 * Delegates to a custody port and counts its ledger transitions: reserve,
 * prepare, arm, settle, cancel and reconcile. Each transition is one update of
 * the git-cas reservation index, so a cost witness can derive the objects that
 * one operation writes per trie level from this count (#1356).
 */
export default class CountingObservationCustody extends ObservationCustodyPort {
  readonly #inner: ObservationCustodyPort;
  #transitions = 0;

  constructor(inner: ObservationCustodyPort) {
    super();
    this.#inner = inner;
  }

  /** The transitions requested so far. */
  get transitions(): number {
    return this.#transitions;
  }

  override async reserve(identity: ObservationCustodyIdentity): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.reserve(identity);
  }

  override async prepare(identity: ObservationCustodyIdentity, page: ObservationCustodyPage): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.prepare(identity, page);
  }

  override async arm(identity: ObservationCustodyIdentity): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.arm(identity);
  }

  override async settle(identity: ObservationCustodyIdentity, page: ObservationCustodyPage): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.settle(identity, page);
  }

  override async cancel(identity: ObservationCustodyIdentity): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.cancel(identity);
  }

  override async reconcile(identity: ObservationCustodyIdentity): Promise<CustodyTransition> {
    this.#transitions += 1;
    return await this.#inner.reconcile(identity);
  }

  override async inspect(identity: ObservationCustodyIdentity): Promise<CustodyObservation> {
    return await this.#inner.inspect(identity);
  }

  override attempts(phase: CustodyPhase): AsyncGenerator<ObservationCustodyIdentity | CustodyIndeterminate, void, undefined> {
    return this.#inner.attempts(phase);
  }

  override async readEvidence(identity: ObservationCustodyIdentity, stage: CustodyStage): Promise<CustodyEvidenceOutcome> {
    return await this.#inner.readEvidence(identity, stage);
  }
}
