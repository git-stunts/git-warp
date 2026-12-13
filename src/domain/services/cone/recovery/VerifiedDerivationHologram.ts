import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import type ConeBasis from '../ConeBasis.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import { requireCount } from '../ConeRecordValidation.ts';
import type ConeRoot from '../ConeRoot.ts';
import StoredConeBasis from '../StoredConeBasis.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';

const REVISION_PATTERN = /^[0-9a-f]{4,64}$/u;
const REF_PREFIX = 'refs/';

/** Legacy admission law label used to model an unverified pre-epoch derivation. */
export const LEGACY_UNVERIFIED_ADMISSION_LAW = 'legacy-unverified/0';

/** Whether the derivation itself passed an active verification law when built. */
export type VerificationStatus = 'verified' | 'unverified';

/** Fields needed to construct a law-bound, frontier-relative derived basis. */
export type VerifiedDerivationHologramFields = Readonly<{
  readonly lane: string;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly verificationStatus?: VerificationStatus;
  readonly causalClosure?: CausalClosureWitness;
  readonly dotMembership?: ExactDotMembershipWitness;
  readonly predecessorRevision: string | null;
  readonly derivationRef: string | null;
  readonly patchesValidated: number;
}>;

/**
 * Immutable value object representing a law-bound, frontier-relative derived
 * cone basis. Validity is bound to the exact frontier stored inside `stored`,
 * its intrinsic `verificationStatus`, its genesis-to-frontier `causalClosure`
 * and `dotMembership` witnesses (both defaulting fail-closed to `unwitnessed`),
 * and the admission and derivation laws that produced it.
 */
export default class VerifiedDerivationHologram {
  readonly lane: string;
  readonly stored: StoredConeBasis;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly verificationStatus: VerificationStatus;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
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
    this.verificationStatus = resolveVerificationStatus(fields.admissionLaw, fields.verificationStatus);
    this.causalClosure = resolveCausalClosure(fields.causalClosure);
    this.dotMembership = resolveDotMembership(fields.dotMembership);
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

function resolveCausalClosure(explicit: CausalClosureWitness | undefined): CausalClosureWitness {
  if (explicit === undefined) {
    return CausalClosureWitness.unwitnessed();
  }
  if (!(explicit instanceof CausalClosureWitness)) {
    throw new ConeRecordError('Verified derivation hologram requires a CausalClosureWitness');
  }
  return explicit;
}

function resolveDotMembership(explicit: ExactDotMembershipWitness | undefined): ExactDotMembershipWitness {
  if (explicit === undefined) {
    return ExactDotMembershipWitness.unwitnessed();
  }
  if (!(explicit instanceof ExactDotMembershipWitness)) {
    throw new ConeRecordError('Verified derivation hologram requires an ExactDotMembershipWitness');
  }
  return explicit;
}

function resolveVerificationStatus(
  admissionLaw: string,
  explicit: VerificationStatus | undefined,
): VerificationStatus {
  if (explicit === undefined) {
    return admissionLaw === LEGACY_UNVERIFIED_ADMISSION_LAW ? 'unverified' : 'verified';
  }
  if (explicit !== 'verified' && explicit !== 'unverified') {
    throw new ConeRecordError('Verification status must be verified or unverified');
  }
  return explicit;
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
