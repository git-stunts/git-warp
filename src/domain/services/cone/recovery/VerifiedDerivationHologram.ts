import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import type ConeBasis from '../ConeBasis.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import { requireCount } from '../ConeRecordValidation.ts';
import type ConeRoot from '../ConeRoot.ts';
import StoredConeBasis from '../StoredConeBasis.ts';

const REVISION_PATTERN = /^[0-9a-f]{4,64}$/u;
const REF_PREFIX = 'refs/';

/** Fields needed to construct a law-bound, frontier-relative derived basis. */
export type VerifiedDerivationHologramFields = Readonly<{
  readonly lane: string;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly predecessorRevision: string | null;
  readonly derivationRef: string | null;
  readonly patchesValidated: number;
}>;

/**
 * Immutable value object representing a law-bound, frontier-relative derived
 * cone basis. Validity is bound to the exact frontier stored inside `stored`
 * and the admission and derivation laws that produced it.
 */
export default class VerifiedDerivationHologram {
  readonly lane: string;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly predecessorRevision: string | null;
  readonly derivationRef: string | null;
  readonly patchesValidated: number;

  /** Constructs and validates a frozen verified derivation hologram. */
  constructor(fields: VerifiedDerivationHologramFields) {
    validateGraphName(fields.lane);
    requireStoredBasis(fields.stored);
    requireLawName(fields.admissionLaw, 'admissionLaw');
    requireLawName(fields.derivationLaw, 'derivationLaw');
    requireOptionalRevision(fields.predecessorRevision);
    requireOptionalRef(fields.derivationRef);
    this.lane = fields.lane;
    this.stored = fields.stored;
    this.admissionLaw = fields.admissionLaw;
    this.derivationLaw = fields.derivationLaw;
    this.predecessorRevision = fields.predecessorRevision;
    this.derivationRef = fields.derivationRef;
    this.patchesValidated = requireCount(fields.patchesValidated, 'patchesValidated');
    Object.freeze(this);
  }

  /** The derived cone basis stored inside this hologram. */
  get basis(): ConeBasis {
    return this.stored.basis;
  }

  /** The exact writer frontier covered by this hologram. */
  get frontier(): ConeFrontier {
    return this.stored.basis.frontier;
  }

  /** The immutable record trie root of this hologram. */
  get root(): ConeRoot {
    return this.stored.basis.root;
  }

  /** The storage tree revision OID of this hologram. */
  get revision(): string {
    return this.stored.revision;
  }
}

function requireStoredBasis(stored: StoredConeBasis): void {
  if (!(stored instanceof StoredConeBasis)) {
    throw new ConeRecordError('Verified derivation hologram requires a StoredConeBasis');
  }
}

function requireLawName(law: string, field: string): void {
  if (typeof law !== 'string' || law.trim().length === 0) {
    throw new ConeRecordError(`Verified derivation hologram requires a non-empty ${field}`);
  }
}

function requireOptionalRevision(revision: string | null): void {
  if (revision !== null && !REVISION_PATTERN.test(revision)) {
    throw new ConeRecordError('Predecessor revision must be null or a hex object id', {
      context: { revision },
    });
  }
}

function requireOptionalRef(ref: string | null): void {
  if (ref !== null && (!ref.startsWith(REF_PREFIX) || ref.length <= REF_PREFIX.length)) {
    throw new ConeRecordError('Derivation ref must be null or a Git ref under refs/', {
      context: { ref },
    });
  }
}
