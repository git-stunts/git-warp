import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import type ConeBasisHead from '../../domain/services/cone/ConeBasisHead.ts';
import type StoredConeBasis from '../../domain/services/cone/StoredConeBasis.ts';
import { compareFrontiers, type FrontierRelation } from '../../domain/services/cone/recovery/FrontierDominance.ts';
import type VerifiedDerivationRecord from '../../domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { buildCheckpointRef, REF_PREFIX } from '../../domain/utils/RefLayout.ts';
import type CheckpointStorePort from '../../ports/CheckpointStorePort.ts';
import type { CheckpointBasis } from '../../ports/CheckpointStorePort.ts';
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
}>;

export type GitConeDerivationPromoterOptions = Readonly<{
  readonly history: Pick<GitTimelineHistoryAdapter, 'readRef' | 'isAncestor' | 'getNodeInfo'>;
  readonly store: Pick<ConeRecordStorePort, 'readBasisAt'>;
  readonly checkpoints: Pick<CheckpointStorePort, 'loadBasis'>;
  readonly publication: Pick<GitBasisRefPublication, 'publish'>;
}>;

/** Archive-first single-ref CAS promoter enforcing strict partial-order frontier dominance (#1479). */
export default class GitConeDerivationPromoter {
  readonly #history: Pick<GitTimelineHistoryAdapter, 'readRef' | 'isAncestor' | 'getNodeInfo'>;
  readonly #store: Pick<ConeRecordStorePort, 'readBasisAt'>;
  readonly #checkpoints: Pick<CheckpointStorePort, 'loadBasis'>;
  readonly #publication: Pick<GitBasisRefPublication, 'publish'>;

  constructor(options: GitConeDerivationPromoterOptions) {
    this.#history = options.history;
    this.#store = options.store;
    this.#checkpoints = options.checkpoints;
    this.#publication = options.publication;
    Object.freeze(this);
  }

  /** Promotes a verified cone derivation onto `cone/head` or `cone/strands/<id>/head` under strict frontier dominance. */
  async promoteConeHead(
    head: ConeBasisHead,
    candidate: VerifiedDerivationRecord,
  ): Promise<DerivationPromotionResult> {
    requireVerifiedAdmissionLaw(head, candidate);
    const ref = head.ref();
    const previous = await this.#history.readRef(ref);
    if (previous === null) {
      return await this.#publishHead({ ref, previous: null, verified: candidate.revision, archive: archivePathForCone(head, 'none') });
    }
    const current = await this.#readExistingConeBasis(head, previous);
    if (current === null) {
      return await this.#publishHead({ ref, previous, verified: candidate.revision, archive: archivePathForCone(head, previous) });
    }
    return await this.#promoteOverVerifiedCone({ head, ref, previous, current, candidate });
  }

  /** Promotes a verified checkpoint commit onto `checkpoints/head` under strict frontier dominance. */
  async promoteCheckpoint(candidate: CheckpointPromotionCandidate): Promise<DerivationPromotionResult> {
    const resolvedSha = (await this.#history.getNodeInfo(candidate.checkpointSha)).sha;
    const verified = await this.#checkpoints.loadBasis(resolvedSha, candidate.graph);
    const ref = buildCheckpointRef(candidate.graph);
    const previous = await this.#history.readRef(ref);
    const archive = `${LOCAL_REF_PREFIX}/${candidate.graph}/basis-archive/checkpoint/${previous ?? 'none'}`;
    if (previous === null) {
      return await this.#publishHead({ ref, previous: null, verified: resolvedSha, archive });
    }
    const current = await this.#readExistingCheckpointBasis(candidate.graph, previous);
    if (current === null) {
      return await this.#publishHead({ ref, previous, verified: resolvedSha, archive });
    }
    return await this.#promoteOverVerifiedCheckpoint({
      graph: candidate.graph,
      ref,
      previous,
      archive,
      current,
      verified,
      resolvedSha,
    });
  }

  async #promoteOverVerifiedCone(args: Readonly<{
    readonly head: ConeBasisHead;
    readonly ref: string;
    readonly previous: string;
    readonly current: StoredConeBasis;
    readonly candidate: VerifiedDerivationRecord;
  }>): Promise<DerivationPromotionResult> {
    const relation = await compareFrontiers(
      args.candidate.basis.writerHeads(),
      args.current.basis.writerHeads(),
      async (anc, desc) => await this.#history.isAncestor(anc, desc),
    );
    if (relation === 'identical') {
      requireMatchingConeRoot(args.head, args.candidate, args.current);
      return Object.freeze({ status: 'already-current', revision: args.previous });
    }
    if (relation !== 'strictly-dominates') {
      return refusalOutcome(args.previous, relation);
    }
    return await this.#publishHead({
      ref: args.ref,
      previous: args.previous,
      verified: args.candidate.revision,
      archive: archivePathForCone(args.head, args.previous),
    });
  }

  async #promoteOverVerifiedCheckpoint(args: Readonly<{
    readonly graph: string;
    readonly ref: string;
    readonly previous: string;
    readonly archive: string;
    readonly current: CheckpointBasis;
    readonly verified: CheckpointBasis;
    readonly resolvedSha: string;
  }>): Promise<DerivationPromotionResult> {
    const relation = await compareFrontiers(
      args.verified.frontier,
      args.current.frontier,
      async (anc, desc) => await this.#history.isAncestor(anc, desc),
    );
    if (relation === 'identical') {
      requireMatchingCheckpointBasis(args.graph, args.verified, args.current);
      return Object.freeze({ status: 'already-current', revision: args.previous });
    }
    if (relation !== 'strictly-dominates') {
      return refusalOutcome(args.previous, relation);
    }
    return await this.#publishHead({
      ref: args.ref,
      previous: args.previous,
      verified: args.resolvedSha,
      archive: args.archive,
    });
  }

  async #readExistingConeBasis(head: ConeBasisHead, revision: string): Promise<StoredConeBasis | null> {
    try {
      return await this.#store.readBasisAt(head, revision);
    } catch (error) {
      if (error instanceof DerivedBasisRebuildRequiredError) {
        return null;
      }
      throw error;
    }
  }

  async #readExistingCheckpointBasis(graph: string, checkpointSha: string): Promise<CheckpointBasis | null> {
    try {
      return await this.#checkpoints.loadBasis(checkpointSha, graph);
    } catch (error) {
      if (error instanceof DerivedBasisRebuildRequiredError) {
        return null;
      }
      throw error;
    }
  }

  async #publishHead(args: Readonly<{
    readonly ref: string;
    readonly previous: string | null;
    readonly verified: string;
    readonly archive: string;
  }>): Promise<DerivationPromotionResult> {
    await this.#publication.publish([args]);
    return Object.freeze({ status: 'promoted', revision: args.verified, archived: args.previous });
  }
}

function requireVerifiedAdmissionLaw(head: ConeBasisHead, candidate: VerifiedDerivationRecord): void {
  if (candidate.lane !== head.lane) {
    throw new ConeRecordError('Candidate derivation lane does not match target head lane', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { candidateLane: candidate.lane, headLane: head.lane },
    });
  }
  if (candidate.admissionLaw !== DERIVED_BASIS_ADMISSION_EPOCH) {
    throw new DerivedBasisRebuildRequiredError(candidate.derivationRef ?? candidate.revision);
  }
}

function requireMatchingConeRoot(
  head: ConeBasisHead,
  candidate: VerifiedDerivationRecord,
  current: StoredConeBasis,
): void {
  const sameRoot = candidate.root.equals(current.basis.root);
  const sameOwned = candidate.ownedReferences === current.basis.ownedReferences;
  if (!sameRoot || !sameOwned) {
    throw new ConeRecordError('Identical frontier derivations produced incompatible cone roots', {
      code: 'E_DERIVATION_ROOT_DIVERGENCE',
      context: {
        ref: head.ref(),
        candidateRoot: candidate.root.toString(),
        currentRoot: current.basis.root.toString(),
        candidateOwnedReferences: candidate.ownedReferences.holdsOwnedFacts,
        currentOwnedReferences: current.basis.ownedReferences.holdsOwnedFacts,
      },
    });
  }
}

function requireMatchingCheckpointBasis(graph: string, verified: CheckpointBasis, current: CheckpointBasis): void {
  const sameHash = verified.stateHash === current.stateHash;
  const sameOwned = verified.ownedReferences === current.ownedReferences;
  if (!sameHash || !sameOwned) {
    throw new PersistenceError('Identical frontier checkpoints produced incompatible state hashes', 'E_DERIVATION_ROOT_DIVERGENCE', {
      context: {
        graph,
        candidateStateHash: verified.stateHash,
        currentStateHash: current.stateHash,
        candidateOwnedReferences: verified.ownedReferences.holdsOwnedFacts,
        currentOwnedReferences: current.ownedReferences.holdsOwnedFacts,
      },
    });
  }
}

function archivePathForCone(head: ConeBasisHead, previous: string): string {
  const prefix = `${REF_PREFIX}/${head.lane}/`;
  const suffix = head.ref().slice(prefix.length);
  return `${LOCAL_REF_PREFIX}/${head.lane}/basis-archive/${suffix}/${previous}`;
}

function refusalOutcome(currentRevision: string, relation: FrontierRelation): DerivationPromotionResult {
  const status = relation === 'strictly-dominated' ? 'refused-dominated' : 'refused-incomparable';
  return Object.freeze({ status, currentRevision, relation });
}
