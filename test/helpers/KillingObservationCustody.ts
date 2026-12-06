import type { CustodyTransition } from '../../src/domain/services/custody/CustodyOutcome.ts';
import type ObservationCustodyIdentity from '../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import type ObservationCustodyPage from '../../src/domain/services/custody/ObservationCustodyPage.ts';
import type ObservationCustodyPort from '../../src/ports/ObservationCustodyPort.ts';
import FaultingObservationCustody from './FaultingObservationCustody.ts';

/**
 * Where a write process dies, each after its attempt arms (#1077):
 * - `armed`: custody armed the attempt; nothing published yet.
 * - `published`: the commit landed; custody was never asked to settle.
 * - `settled`: custody settled; the journal never finalized the attempt.
 */
export const KILL_POINTS = Object.freeze(['armed', 'published', 'settled'] as const);
export type KillPoint = (typeof KILL_POINTS)[number];

/** Ends the process at once. The child process passes a real SIGKILL of itself. */
export type ProcessDeath = (point: KillPoint, attempt: string) => never;

/**
 * Real custody that kills its process at one defined point of a write, from a fault hook rather
 * than from timing. It fires only while enabled, so a sweep the process runs first never dies.
 */
export default class KillingObservationCustody extends FaultingObservationCustody {
  readonly #point: KillPoint;
  readonly #death: ProcessDeath;
  #enabled = false;

  constructor(inner: ObservationCustodyPort, fields: { readonly point: KillPoint; readonly death: ProcessDeath }) {
    super(inner);
    this.#point = fields.point;
    this.#death = fields.death;
  }

  /** Arms the hook for the next write. */
  enable(): void {
    this.#enabled = true;
  }

  override async arm(identity: ObservationCustodyIdentity): Promise<CustodyTransition> {
    const armed = await super.arm(identity);
    this.#dieAt('armed', identity);
    return armed;
  }

  override async settle(identity: ObservationCustodyIdentity, page: ObservationCustodyPage): Promise<CustodyTransition> {
    this.#dieAt('published', identity);
    const settled = await super.settle(identity, page);
    this.#dieAt('settled', identity);
    return settled;
  }

  #dieAt(point: KillPoint, identity: ObservationCustodyIdentity): void {
    if (this.#enabled && this.#point === point) {
      this.#death(point, identity.attemptId.value);
    }
  }
}
