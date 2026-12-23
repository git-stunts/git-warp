import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import type OpticObservation from '../../src/domain/api/OpticObservation.ts';
import WarpAccessDenied from '../../src/domain/api/WarpAccessDenied.ts';
import type WarpReadGrant from '../../src/domain/api/WarpReadGrant.ts';
import type WarpTraversalReadGrant from '../../src/domain/api/WarpTraversalReadGrant.ts';
import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import type ConeRecoveryObstruction from '../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import type ConeWriterDivergedObstruction from '../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../src/domain/services/cone/ConeWriterPatches.ts';
import type Patch from '../../src/domain/types/Patch.ts';
import type { EventId } from '../../src/domain/utils/EventId.ts';
import { buildWriterRef } from '../../src/domain/utils/RefLayout.ts';
import { CborPatchJournalAdapter } from '../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConePatchFeedAdapter from '../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import SubstrateVersionGate from '../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';
import ConePatchFeedPort, {
  type ConeAncestryRange,
  type ConeNewestFirstWalk,
  type ConePatchRange,
  type ConePatchVisitRange,
  type WriterTipsOptions,
} from '../../src/ports/ConePatchFeedPort.ts';
import WarpAccessPort from '../../src/ports/WarpAccessPort.ts';
import SeededRandomPort from './SeededRandomPort.ts';

/** Counting wrapper over a real `GitConePatchFeedAdapter` for real-Git integration assertions (#1484). */
export class MeteredRealFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  tipScans = 0;
  patchesDecoded = 0;
  readonly writersQueried: string[] = [];
  onAfterTipScan: ((scanIndex: number) => Promise<void>) | null = null;

  constructor(inner: ConePatchFeedPort) {
    super();
    this.#inner = inner;
  }

  reset(): void {
    this.tipScans = 0;
    this.patchesDecoded = 0;
    this.writersQueried.length = 0;
  }

  override async writerTips(lane: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    this.tipScans += 1;
    const tips = options === undefined
      ? await this.#inner.writerTips(lane)
      : await this.#inner.writerTips(lane, options);
    if (this.onAfterTipScan !== null) {
      await this.onAfterTipScan(this.tipScans);
    }
    return tips;
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    return await this.#inner.patchAt(lane, event);
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    this.writersQueried.push(writerId);
    const result = await this.#inner.patchesAfter(lane, writerId, range);
    if (result instanceof ConeWriterPatches) {
      this.patchesDecoded += result.entries.length;
    }
    return result;
  }

  override async visitPatchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchVisitRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.writersQueried.push(writerId);
    return await this.#inner.visitPatchesAfter(lane, writerId, {
      ...range,
      visit: async (entry) => {
        this.patchesDecoded += 1;
        return await range.visit(entry);
      },
    });
  }

  override async visitNewestFirst(
    lane: string,
    writerId: string,
    walk: ConeNewestFirstWalk,
  ): Promise<ConeWriterDivergedObstruction | null> {
    this.writersQueried.push(writerId);
    return await this.#inner.visitNewestFirst(lane, writerId, {
      ...walk,
      visit: async (entry) => {
        this.patchesDecoded += 1;
        return await walk.visit(entry);
      },
    });
  }

  override async verifyAncestry(
    lane: string,
    writerId: string,
    range: ConeAncestryRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.verifyAncestry(lane, writerId, range);
  }
}

/** Real temporary Git repository and cone adapters for current-read integration tests (#1484). */
export type CurrentReadTestRepo = Readonly<{
  readonly directory: string;
  readonly history: GitTimelineHistoryAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly feed: MeteredRealFeed;
  readonly close: () => Promise<void>;
}>;

/** Creates a real Git test repo with safe cleanup on setup failure (#1484). */
export async function createCurrentReadRepo(
  openRepos: CurrentReadTestRepo[],
  lane: string,
  prefix = 'warp-slice6-',
): Promise<CurrentReadTestRepo> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  let history: GitTimelineHistoryAdapter | null = null;
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) { return; }
    closed = true;
    try {
      await history?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
  try {
    const plumbing = await Plumbing.createDefault({ cwd: directory });
    await plumbing.execute({ args: ['init', '--quiet'] });
    await plumbing.execute({ args: ['config', 'user.email', 'slice6@example.invalid'] });
    await plumbing.execute({ args: ['config', 'user.name', 'Slice 6'] });
    history = new GitTimelineHistoryAdapter({ plumbing });
    await new SubstrateVersionGate(history, DEFAULT_COMMIT_MESSAGE_CODEC).ensure(lane);
    const cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
    const journal = new CborPatchJournalAdapter({
      assetStorage: new GitCasAssetStorageAdapter({ cas }),
      cas,
      codec,
      commitReader: history,
      graph: lane,
    });
    const store = new GitConeRecordStoreAdapter({ history, codec, random: new SeededRandomPort() });
    const innerFeed = new GitConePatchFeedAdapter({
      history,
      journal,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    });
    const feed = new MeteredRealFeed(innerFeed);
    const repo: CurrentReadTestRepo = Object.freeze({ directory, history, journal, store, feed, close });
    openRepos.push(repo);
    return repo;
  } catch (error) {
    await close();
    throw error;
  }
}

/** Closes every tracked repo concurrently via `Promise.allSettled` so one failure never leaks subsequent repos (#1484). */
export async function disposeCurrentReadRepos(openRepos: CurrentReadTestRepo[]): Promise<void> {
  const settled = await Promise.allSettled(openRepos.splice(0).map((repo) => repo.close()));
  const rejected = settled.find((item) => item.status === 'rejected');
  if (rejected !== undefined) {
    throw rejected.reason;
  }
}

/** Appends a real Git patch commit onto `patch.writer`'s ref in `lane`. */
export async function appendCurrentReadPatch(repo: CurrentReadTestRepo, lane: string, patch: Patch): Promise<PatchEntry> {
  const targetRef = buildWriterRef(lane, patch.writer);
  const head = await repo.history.readRef(targetRef);
  const published = await repo.journal.appendPatch({
    patch,
    graph: lane,
    writer: patch.writer,
    targetRef,
    expectedHead: head,
    parent: head,
    attachments: [],
  });
  return new PatchEntry({ sha: published.sha, patch });
}

/** Read-only `WarpAccessPort` returning a fixed decision. */
export function accessOfGrant(decision: WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead() { return Promise.resolve(decision); }
    override authorizeWrite() { return Promise.resolve(new WarpAccessDenied('read-only')); }
  })();
}

/** Drains an `OpticObservation` and returns its yielded answers and settled receipt. */
export async function drainObservation(observation: OpticObservation) {
  const answers = await Array.fromAsync(observation);
  const receipt = await observation.receipt;
  return { answers, receipt };
}
