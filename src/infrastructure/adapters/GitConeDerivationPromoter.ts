import type ConeBasisHead from '../../domain/services/cone/ConeBasisHead.ts';
import type VerifiedDerivationRecord from '../../domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import type { FrontierRelation } from '../../domain/services/cone/recovery/FrontierDominance.ts';
import type CheckpointStorePort from '../../ports/CheckpointStorePort.ts';
import type ConeRecordStorePort from '../../ports/ConeRecordStorePort.ts';
import type GitBasisRefPublication from './GitBasisRefPublication.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';

export type DerivationPromotionResult =
  | Readonly<{ readonly status: 'promoted'; readonly revision: string; readonly archived: string | null }>
  | Readonly<{ readonly status: 'already-current'; readonly revision: string }>
  | Readonly<{ readonly status: 'refused-dominated'; readonly currentRevision: string; readonly relation: FrontierRelation }>
  | Readonly<{ readonly status: 'refused-incomparable'; readonly currentRevision: string; readonly relation: FrontierRelation }>;

export type CheckpointPromotionCandidate = Readonly<{
  readonly graph: string;
  readonly checkpointSha: string;
  readonly frontier: ReadonlyMap<string, string>;
  readonly stateHash: string;
}>;

export type GitConeDerivationPromoterOptions = Readonly<{
  readonly history: Pick<GitTimelineHistoryAdapter, 'readRef' | 'isAncestor'>;
  readonly store: Pick<ConeRecordStorePort, 'readBasisAt'>;
  readonly checkpoints: Pick<CheckpointStorePort, 'loadBasis'>;
  readonly publication: Pick<GitBasisRefPublication, 'publish'>;
}>;

/** Archive-first single-ref CAS promoter enforcing strict partial-order frontier dominance (#1479). */
export default class GitConeDerivationPromoter {
  readonly #options: GitConeDerivationPromoterOptions;

  constructor(options: GitConeDerivationPromoterOptions) {
    this.#options = options;
    Object.freeze(this);
  }

  async promoteConeHead(
    _head: ConeBasisHead,
    _candidate: VerifiedDerivationRecord,
  ): Promise<DerivationPromotionResult> {
    // RED stub: implemented in the GREEN commit.
    void this.#options;
    return await Promise.resolve({ status: 'refused-incomparable', currentRevision: '', relation: 'incomparable' });
  }

  async promoteCheckpoint(_candidate: CheckpointPromotionCandidate): Promise<DerivationPromotionResult> {
    // RED stub: implemented in the GREEN commit.
    void this.#options;
    return await Promise.resolve({ status: 'refused-incomparable', currentRevision: '', relation: 'incomparable' });
  }
}
