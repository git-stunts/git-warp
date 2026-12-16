import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { buildConeDerivationRef } from '../../../utils/ConeRefLayout.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import type ConeBasis from '../ConeBasis.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import type ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import { requireCount } from '../ConeRecordValidation.ts';
import type ConeRoot from '../ConeRoot.ts';
import StoredConeBasis from '../StoredConeBasis.ts';
import HistoricalVerificationStatus, { requireLawIdentity } from './HistoricalVerificationStatus.ts';
import LawCompatibility, {
  type LawCompatibilityRequirements,
  type LawSupportEvaluation,
} from './LawCompatibility.ts';

const REVISION_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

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
    validateGraphName(fields.lane);
    requireStoredBasis(fields.stored);
    requireLawIdentity(fields.admissionLaw, 'admissionLaw');
    requireLawIdentity(fields.derivationLaw, 'derivationLaw');
    requireOptionalRevision(fields.predecessorRevision);
    requireDerivationBinding(fields.lane, fields.derivationId, fields.derivationRef);
    this.lane = fields.lane;
    this.derivationId = fields.derivationId;
    this.derivationRef = fields.derivationRef;
    this.stored = fields.stored;
    this.admissionLaw = fields.admissionLaw;
    this.derivationLaw = fields.derivationLaw;
    this.predecessorRevision = fields.predecessorRevision;
    this.patchesValidated = requireCount(fields.patchesValidated, 'patchesValidated');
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

  /** Historical verification status derived from this record's recorded admission law (#1480). */
  get historicalVerification(): HistoricalVerificationStatus {
    return HistoricalVerificationStatus.forRecordedAdmissionLaw(this.admissionLaw);
  }

  /** Evaluates this record's recorded laws against optional caller-requested laws (#1480). */
  evaluateLawCompatibility(requirements?: LawCompatibilityRequirements): LawCompatibility {
    return LawCompatibility.evaluate(this, requirements);
  }

  /** Evaluates combined historical verification and requested-law support for this record (#1480). */
  evaluateLawSupport(requirements?: LawCompatibilityRequirements): LawSupportEvaluation {
    return LawCompatibility.evaluateSupport(
      this.historicalVerification,
      this.evaluateLawCompatibility(requirements),
    );
  }
}

function requireStoredBasis(stored: StoredConeBasis): void {
  if (!(stored instanceof StoredConeBasis)) {
    throw new ConeRecordError('Verified derivation record requires a StoredConeBasis', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function requireOptionalRevision(revision: string | null): void {
  if (revision !== null && !REVISION_PATTERN.test(revision)) {
    throw new ConeRecordError('Verified derivation predecessorRevision must be a full Git OID or null', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { revision },
    });
  }
}

function requireDerivationBinding(lane: string, derivationId: string | null, derivationRef: string | null): void {
  if (derivationId === null) {
    if (derivationRef !== null) {
      throw new ConeRecordError('Unanchored derivation record must have a null derivationRef', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { derivationRef },
      });
    }
    return;
  }
  const expected = buildConeDerivationRef(lane, derivationId);
  if (derivationRef !== expected) {
    throw new ConeRecordError('Verified derivation ref must match its lane and derivationId', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { derivationId, derivationRef, expected },
    });
  }
}
