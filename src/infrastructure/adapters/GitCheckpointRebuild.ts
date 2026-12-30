import type PatchEntry from '../../domain/artifacts/PatchEntry.ts';
import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import MaterializationCoordinate from '../../domain/materialization/MaterializationCoordinate.ts';
import type MaterializationHandle from '../../domain/materialization/MaterializationHandle.ts';
import MaterializePatchStreamReducer from '../../domain/services/controllers/MaterializePatchStreamReducer.ts';
import ReferenceAdmissionPolicy from '../../domain/services/ReferenceAdmissionPolicy.ts';
import type { ProvenanceIndex } from '../../domain/services/provenance/ProvenanceIndex.ts';
import { computeAppliedVV } from '../../domain/services/state/CheckpointSerializer.ts';
import { computeStateHash } from '../../domain/services/state/StateSerializer.ts';
import type WarpState from '../../domain/services/state/WarpState.ts';
import { frontiersEqual } from '../../domain/services/controllers/MaterializeHelpers.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { buildCheckpointRef } from '../../domain/utils/RefLayout.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type { CborPatchJournalAdapter } from './CborPatchJournalAdapter.ts';
import { retainIndexedCheckpointMaterialization } from './CheckpointMaterializationRebuild.ts';
import type GitBasisRefPublication from './GitBasisRefPublication.ts';
import type { MigrationStorageServices } from './GitCasRepositoryAdapter.ts';
import { completeWithCleanup } from './OperationCleanup.ts';

export type CheckpointRebuildRequest = Readonly<{
  graph: string;
  frontier: ReadonlyMap<string, string>;
  previous: string | null;
}>;

export type CheckpointRebuildStorage =
  Pick<MigrationStorageServices, 'checkpoints' | 'indexes' | 'materializations'> & {
    readonly patchJournal: Pick<CborPatchJournalAdapter, 'scanRecoveryRange'>;
  };

/** Rebuilds a checkpoint from authoritative patches and publishes it beside its archived prior ref. */
export default class GitCheckpointRebuild {
  readonly #storage: CheckpointRebuildStorage;
  readonly #codec: CodecPort;
  readonly #crypto: CryptoPort;
  readonly #publication: Pick<GitBasisRefPublication, 'prepareCommit' | 'publish'>;

  constructor(options: {
    readonly storage: CheckpointRebuildStorage;
    readonly codec: CodecPort;
    readonly crypto: CryptoPort;
    readonly publication: Pick<GitBasisRefPublication, 'prepareCommit' | 'publish'>;
  }) {
    this.#storage = options.storage;
    this.#codec = options.codec;
    this.#crypto = options.crypto;
    this.#publication = options.publication;
  }

  async ensureCurrent(options: CheckpointRebuildRequest): Promise<string> {
    const { graph, previous } = options;
    const frontier = new Map(options.frontier);
    const existing = await this.#alreadyVerified(graph, previous, frontier);
    return existing ?? await this.run({ graph, previous, frontier });
  }

  async run(options: CheckpointRebuildRequest): Promise<string> {
    const { graph, previous } = options;
    const frontier = new Map(options.frontier);
    const { reduced: { state }, summary } = await MaterializePatchStreamReducer.reduce({
      source: authorityPatches(this.#storage.patchJournal, frontier),
      base: undefined,
      options: { receipts: false, wantDiff: false },
      admission: ReferenceAdmissionPolicy.CURRENT,
    });
    const stateHash = await computeStateHash(state, { codec: this.#codec, crypto: this.#crypto });
    const coordinate = new MaterializationCoordinate({ frontier, ceiling: null });
    const workspace = await this.#storage.materializations.openRebuildWorkspace(coordinate);
    return await completeWithCleanup(async () => {
      const materialization = await retainIndexedCheckpointMaterialization({
        replay: { coordinate, state, stateHash, provenanceIndex: summary.provenance },
        indexStore: this.#storage.indexes, workspace,
      });
      return await this.#publish({
        graph, previous, frontier, state, stateHash,
        provenanceIndex: summary.provenance, materialization,
      });
    }, async () => await workspace.release(), 'checkpoint rebuild and workspace release both failed');
  }

  async #publish({ graph, previous, frontier, state, stateHash, materialization, provenanceIndex }: {
    readonly graph: string;
    readonly previous: string | null;
    readonly frontier: Map<string, string>;
    readonly state: WarpState;
    readonly stateHash: string;
    readonly materialization: MaterializationHandle;
    readonly provenanceIndex: ProvenanceIndex;
  }): Promise<string> {
    const parents = [...frontier.values(), ...(previous === null ? [] : [previous])];
    const verified = await this.#storage.checkpoints.prepareRebuiltCheckpoint({
      graphName: graph, state, stateHash, frontier, parents, appliedVV: computeAppliedVV(state),
      provenanceIndex, materialization,
    }, this.#publication);
    await this.#requireVerifiedBasis({ graph, verified, frontier, stateHash });
    await this.#publication.publish([{
      ref: buildCheckpointRef(graph), previous, verified,
      archive: `${LOCAL_REF_PREFIX}/${graph}/basis-archive/checkpoint/${previous ?? 'none'}`,
    }]);
    return verified;
  }

  async #requireVerifiedBasis(
    { graph, verified, frontier, stateHash }: {
      readonly graph: string;
      readonly verified: string;
      readonly frontier: Map<string, string>;
      readonly stateHash: string;
    },
  ): Promise<void> {
    const basis = await this.#storage.checkpoints.loadBasis(verified, graph);
    if (!frontiersEqual(basis.frontier, frontier) || basis.stateHash !== stateHash) {
      throw new PersistenceError('Rebuilt checkpoint differs from the verified frontier or state', 'E_CHECKPOINT_REBUILD_VERIFICATION');
    }
  }

  async #alreadyVerified(
    graph: string,
    previous: string | null,
    frontier: Map<string, string>,
  ): Promise<string | null> {
    if (previous === null) {
      return null;
    }
    try {
      const basis = await this.#storage.checkpoints.loadBasis(previous, graph);
      return frontiersEqual(basis.frontier, frontier) ? previous : null;
    } catch (error) {
      if (error instanceof DerivedBasisRebuildRequiredError) {
        return null;
      }
      throw error;
    }
  }
}

async function* authorityPatches(
  journal: Pick<CborPatchJournalAdapter, 'scanRecoveryRange'>,
  frontier: ReadonlyMap<string, string>,
): AsyncGenerator<PatchEntry> {
  for (const [writer, tip] of [...frontier].sort(([left], [right]) => compareStrings(left, right))) {
    let last: string | null = null;
    for await (const entry of journal.scanRecoveryRange(writer, tip)) {
      last = entry.sha;
      yield entry;
    }
    if (last !== tip) {
      throw new PersistenceError('Rebuild did not replay the captured writer tip', 'E_CHECKPOINT_REBUILD_VERIFICATION', {
        context: { writer, tip, last },
      });
    }
  }
}
