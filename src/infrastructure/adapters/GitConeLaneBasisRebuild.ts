import ConeObstructedError from '../../domain/errors/ConeObstructedError.ts';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import type ConeBasis from '../../domain/services/cone/ConeBasis.ts';
import ConeIngest from '../../domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../domain/services/cone/ConeObstruction.ts';
import LaneConeScope from '../../domain/services/cone/LaneConeScope.ts';
import { buildConeHeadRef, buildConeRetainedRef } from '../../domain/utils/ConeRefLayout.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { buildWriterRef, buildWritersPrefix } from '../../domain/utils/RefLayout.ts';
import type ConePatchFeedPort from '../../ports/ConePatchFeedPort.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import GitConeStrandBasisRebuild from './GitConeStrandBasisRebuild.ts';
import GitBasisRefPublication from './GitBasisRefPublication.ts';
import type GitConeRecordStoreAdapter from './GitConeRecordStoreAdapter.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';

/** Replays and replaces a lane's live cone and capture ring as one explicit operation. */
export default class GitConeLaneBasisRebuild {
  readonly #history: GitTimelineHistoryAdapter;
  readonly #store: GitConeRecordStoreAdapter;
  readonly #feed: ConePatchFeedPort;
  readonly #strandRebuild: GitConeStrandBasisRebuild;
  readonly #publication: GitBasisRefPublication;

  constructor(options: {
    readonly history: GitTimelineHistoryAdapter;
    readonly store: GitConeRecordStoreAdapter;
    readonly feed: ConePatchFeedPort;
    readonly strands: Pick<StrandStorePort, 'readDescriptor'>;
  }) {
    this.#history = options.history;
    this.#store = options.store;
    this.#feed = options.feed;
    this.#strandRebuild = new GitConeStrandBasisRebuild(options);
    this.#publication = new GitBasisRefPublication(options.history);
  }

  async run(lane: string): Promise<void> {
    const head = buildConeHeadRef(lane);
    const retention = buildConeRetainedRef(lane);
    const archive = `${LOCAL_REF_PREFIX}/${lane}/basis-archive/cone`;
    const [previous, retained, frontier] = await Promise.all([
      this.#history.readRef(head), this.#history.readRef(retention), this.#feed.writerTips(lane),
    ]);
    const ingest = new ConeIngest({ store: this.#store, feed: this.#feed, scope: new LaneConeScope(lane) });
    const verified = await this.#store.prepareRebuiltBasis(await rebuild(ingest, lane, frontier));
    const guards = new Map([...frontier].map(([writer, sha]) => [buildWriterRef(lane, writer), sha]));
    const requireReachable = async (requested: ReadonlyMap<string, string>) => await this.#requireReachable(lane, requested, frontier);
    const strands = await this.#strandRebuild.prepare({ lane, ingest, requireReachable });
    const replacements = [
      { ref: head, previous, verified, archive: `${archive}/head/${previous ?? 'none'}` },
      ...strands.replacements,
    ];
    if (retained !== null) {
      const retainedRoot = await this.#store.prepareRebuiltRetention(retained, async (requested) => {
        await requireReachable(requested);
        return await rebuild(ingest, lane, requested);
      });
      replacements.push({
        ref: retention, previous: retained, verified: retainedRoot, archive: `${archive}/retained/${retained}`,
      });
    }
    await this.#publication.publish({
      authority: new Map([...guards, ...strands.authority]), replacements,
      prefixes: [{ prefix: buildWritersPrefix(lane), refs: guards }, ...strands.prefixes],
    });
  }

  async #requireReachable(
    lane: string,
    requested: ReadonlyMap<string, string>,
    authority: ReadonlyMap<string, string>,
  ): Promise<void> {
    for (const [writer, tip] of requested) {
      const live = authority.get(writer);
      if (live === undefined || (tip !== live && !await this.#history.isAncestor(tip, live))) {
        throw new ConeRecordError('The retained frontier is outside the authoritative writer history', {
          code: 'E_CONE_REBUILD_FRONTIER',
          context: { lane, writer, tip },
        });
      }
    }
  }
}

async function rebuild(
  ingest: ConeIngest,
  lane: string,
  frontier: ReadonlyMap<string, string>,
): Promise<ConeBasis> {
  const outcome = await ingest.rebuildFromAuthority(frontier);
  if (outcome instanceof ConeObstruction) {
    throw new ConeObstructedError(lane, outcome);
  }
  return outcome;
}
