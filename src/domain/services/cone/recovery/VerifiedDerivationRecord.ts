import type ConeBasis from '../ConeBasis.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import type ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import type ConeRoot from '../ConeRoot.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';

/** Fields required to construct a frozen frontier-relative verified derivation record (#1479). */
export type VerifiedDerivationRecordFields = Readonly<{
  readonly lane: string;
  readonly derivationId: string | null;
  readonly derivationRef: string | null;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly predecessorRevision: string | null;
  readonly patchesValidated: number;
}>;

/** Immutable domain record of a law-bound, frontier-relative derived cone basis (#1479). */
export default class VerifiedDerivationRecord {
  readonly lane: string;
  readonly derivationId: string | null;
  readonly derivationRef: string | null;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly predecessorRevision: string | null;
  readonly patchesValidated: number;

  constructor(fields: VerifiedDerivationRecordFields) {
    this.lane = fields.lane;
    this.derivationId = fields.derivationId;
    this.derivationRef = fields.derivationRef;
    this.stored = fields.stored;
    this.admissionLaw = fields.admissionLaw;
    this.derivationLaw = fields.derivationLaw;
    this.predecessorRevision = fields.predecessorRevision;
    this.patchesValidated = fields.patchesValidated;
    Object.freeze(this);
  }

  get basis(): ConeBasis {
    return this.stored.basis;
  }

  get frontier(): ConeFrontier {
    return this.stored.basis.frontier;
  }

  get root(): ConeRoot {
    return this.stored.basis.root;
  }

  get revision(): string {
    return this.stored.revision;
  }

  get ownedReferences(): ConeOwnedReferenceMark {
    return this.stored.basis.ownedReferences;
  }
}
