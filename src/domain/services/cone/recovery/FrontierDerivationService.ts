import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeObstruction from '../ConeObstruction.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';

/** Callback that anchors a stored basis under `refs/warp/<lane>/cone/derivations/<id>`. */
export type AnchorDerivationRef = (derivationId: string, stored: StoredConeBasis) => Promise<string>;

export type FrontierDerivationServiceOptions = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly anchorDerivation?: AnchorDerivationRef;
}>;

export type VerifyFrontierRequest = Readonly<{
  readonly frontier: ReadonlyMap<string, string>;
  readonly derivationId?: string;
  readonly admissionLaw?: string;
  readonly derivationLaw?: string;
  readonly writerOrder?: readonly string[];
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

/** Replays a pinned frontier from genesis into an immutable verified derivation record (#1479). */
export default class FrontierDerivationService {
  readonly #lane: string;
  readonly #store: ConeRecordStorePort;

  constructor(options: FrontierDerivationServiceOptions) {
    this.#lane = options.lane;
    this.#store = options.store;
    Object.freeze(this);
  }

  async verifyFrontier(request: VerifyFrontierRequest): Promise<VerifiedDerivationRecord | ConeObstruction> {
    // RED stub: full replay implemented in the GREEN commit.
    const stored = await this.#store.storeBasis(ConeBasis.empty());
    return new VerifiedDerivationRecord({
      lane: this.#lane,
      derivationId: request.derivationId ?? null,
      derivationRef: null,
      stored,
      admissionLaw: request.admissionLaw ?? DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: request.derivationLaw ?? this.#store.recordLayout(),
      predecessorRevision: null,
      patchesValidated: 0,
    });
  }
}
