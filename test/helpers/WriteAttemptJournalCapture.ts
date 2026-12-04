import type { CustodyTransition } from '../../src/domain/services/custody/CustodyOutcome.ts';
import type ObservationCustodyIdentity from '../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import type ObservationCustodyPage from '../../src/domain/services/custody/ObservationCustodyPage.ts';
import { buildWriteAttemptRef, buildWriteOutcomesRef } from '../../src/domain/utils/WriteAttemptRefLayout.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';
import FaultingObservationCustody from './FaultingObservationCustody.ts';
import { git } from './WarpWriteFixture.ts';

/**
 * Captures exact pre-settlement journal refs, and the outcome ledger as it stood then, so a test
 * can restore the state a process leaves when it dies after settlement and before finalization.
 */
export default class WriteAttemptJournalCapture extends FaultingObservationCustody {
  readonly records = new Map<string, string>();
  /** The outcome ledger's target before the first settlement; empty when it did not exist yet. */
  ledger: string | null = null;
  readonly #path: string;
  readonly #graph: string;

  constructor(custody: ObservationCustodyPort, path: string, graph: string) {
    super(custody);
    this.#path = path;
    this.#graph = graph;
  }

  override async settle(identity: ObservationCustodyIdentity, page: ObservationCustodyPage): Promise<CustodyTransition> {
    const ref = buildWriteAttemptRef(this.#graph, identity.attemptId.value);
    this.records.set(ref, git(this.#path, ['rev-parse', ref]));
    this.ledger ??= git(this.#path, ['for-each-ref', '--format=%(objectname)', buildWriteOutcomesRef(this.#graph)]);
    return await super.settle(identity, page);
  }

  /** Puts every captured attempt ref back, and the outcome ledger as it was before the first settlement. */
  restore(): void {
    for (const [ref, oid] of this.records) {
      git(this.#path, ['update-ref', ref, oid]);
    }
    const ledger = buildWriteOutcomesRef(this.#graph);
    git(this.#path, this.ledger === null || this.ledger === '' ? ['update-ref', '-d', ledger] : ['update-ref', ledger, this.ledger]);
  }
}
