import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import type PatchEntry from '../../domain/artifacts/PatchEntry.ts';
import MaterializePatchStreamReducer from '../../domain/services/controllers/MaterializePatchStreamReducer.ts';
import { frontiersEqual } from '../../domain/services/controllers/MaterializeHelpers.ts';
import { computeAppliedVV } from '../../domain/services/state/CheckpointSerializer.ts';
import { computeStateHash } from '../../domain/services/state/StateSerializer.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { buildCheckpointRef, buildWriterRef } from '../../domain/utils/RefLayout.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type PatchJournalPort from '../../ports/PatchJournalPort.ts';
import { retainMigratedCheckpoint } from './CheckpointMaterializationRebuild.ts';
import type GitBasisRefPublication from './GitBasisRefPublication.ts';
import type { MigrationStorageServices } from './GitCasRepositoryAdapter.ts';

type CheckpointRebuildRequest = Readonly<{
  graph: string;
  frontier: ReadonlyMap<string, string>;
  previous: string | null;
}>;

/** Replays a fixed authoritative lane frontier and archives its prior checkpoint. */
export default class GitCheckpointRebuild {
  readonly #storage: Pick<MigrationStorageServices, 'checkpoints' | 'indexes' | 'materializations' | 'patchJournal'>;
  readonly #codec: CodecPort;
  readonly #crypto: CryptoPort;
  readonly #publication: GitBasisRefPublication;

  constructor(options: {
    readonly storage: Pick<MigrationStorageServices, 'checkpoints' | 'indexes' | 'materializations' | 'patchJournal'>;
    readonly codec: CodecPort;
    readonly crypto: CryptoPort;
    readonly publication: GitBasisRefPublication;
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
    });
    const stateHash = await computeStateHash(state, { codec: this.#codec, crypto: this.#crypto });
    const materialization = await retainMigratedCheckpoint({
      materializations: this.#storage.materializations,
      indexStore: this.#storage.indexes,
      state, frontier, stateHash, provenanceIndex: summary.provenance,
    });
    const parents = [...frontier.values(), ...(previous === null ? [] : [previous])];
    const verified = await this.#storage.checkpoints.prepareRebuiltCheckpoint({
      graphName: graph, state, stateHash, frontier, parents, appliedVV: computeAppliedVV(state),
      provenanceIndex: summary.provenance, materialization,
    }, this.#publication);
    await this.#requireVerifiedBasis({ graph, verified, frontier, stateHash });
    await this.#publication.publish({
      authority: new Map([...frontier].map(([writer, sha]) => [buildWriterRef(graph, writer), sha])),
      replacements: [{
        ref: buildCheckpointRef(graph), previous, verified,
        archive: `${LOCAL_REF_PREFIX}/${graph}/basis-archive/checkpoint/${previous ?? 'none'}`,
      }],
    });
    return verified;
  }

  async #requireVerifiedBasis(
    { graph, verified, frontier, stateHash }: {
      readonly graph: string;
      readonly verified: string;
      readonly frontier: ReadonlyMap<string, string>;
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
  journal: PatchJournalPort,
  frontier: ReadonlyMap<string, string>,
): AsyncGenerator<PatchEntry> {
  for (const [writer, tip] of [...frontier].sort(([left], [right]) => compareStrings(left, right))) {
    let last: string | null = null;
    for await (const entry of journal.scanPatchRange(writer, null, tip)) {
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
