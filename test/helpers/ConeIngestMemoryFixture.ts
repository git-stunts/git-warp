import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import ConeIngest from '../../src/domain/services/cone/ConeIngest.ts';
import type ConeIngestOutcome from '../../src/domain/services/cone/ConeIngestOutcome.ts';
import LaneConeScope from '../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import Patch from '../../src/domain/types/Patch.ts';
import { CborPatchJournalAdapter } from '../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitConePatchFeedAdapter from '../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import DecodedPatchCensus from './DecodedPatchCensus.ts';
import InMemoryBlobStorageAdapter from './InMemoryBlobStorageAdapter.ts';
import InMemoryConeRecordStore from './InMemoryConeRecordStore.ts';
import InMemoryGitCasFacade from './InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from './InMemoryGraphAdapter.ts';

const LANE = 'events';
const SAMPLES_PER_ADVANCE = 10;
/** A counter that no Lamport of a base writer matches in these histories. */
const UNMATCHED_COUNTER = 1_000_000;

/** What one measured advance read and kept. */
export type AdvanceCensus = Readonly<{
  readonly outcome: ConeIngestOutcome;
  readonly patchReads: number;
  readonly peakLivePatches: number;
}>;

/**
 * Writer chains behind the production Git patch feed, with the Git objects in
 * memory, for the memory cost of one `ConeIngest` advance (#1512).
 */
export default class ConeIngestMemoryFixture {
  readonly #history: InMemoryGraphAdapter;
  readonly #journal: CborPatchJournalAdapter;
  readonly #tips = new Map<string, string>();
  readonly store = new InMemoryConeRecordStore();

  constructor() {
    let now = 0;
    this.#history = new InMemoryGraphAdapter({ clock: { now: () => { now += 1000; return now; } } });
    const assets = new InMemoryBlobStorageAdapter();
    this.#journal = new CborPatchJournalAdapter({
      assetStorage: assets, cas: new InMemoryGitCasFacade({ history: this.#history, storage: assets }), codec: new CborCodec(),
      commitReader: this.#history, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, graph: LANE,
    });
  }

  /** Appends one add and then property-only patches to `writer`, at Lamports 1 to `patches`. */
  async appendChain(writer: string, patches: number): Promise<void> {
    await this.#append(new Patch({ writer, lamport: 1, context: { [writer]: 1 }, ops: [new NodeAdd(`n-${writer}`, new Dot(writer, 1))] }));
    for (let lamport = 2; lamport <= patches; lamport += 1) {
      await this.#append(new Patch({ writer, lamport, context: {}, ops: [new NodePropSet(`n-${writer}`, 'title', `value ${String(lamport)}`)] }));
    }
  }

  /** Appends a patch with no observed frontier whose context names `base` at a counter that no Lamport matches. */
  async appendUnmatchedLegacyPatch(writer: string, base: string): Promise<void> {
    await this.#append(new Patch({
      writer, lamport: UNMATCHED_COUNTER + 1, context: { [base]: UNMATCHED_COUNTER, [writer]: 1 },
      ops: [new NodeAdd(`n-${writer}`, new Dot(writer, 1))],
    }));
  }

  /** Advances the lane basis, with nothing measured. */
  async advance(): Promise<ConeIngestOutcome> {
    return await this.#ingest(this.#journal).advance();
  }

  /** Advances the lane basis and counts the patches it reads and keeps; `expected` sets the sampling interval. */
  async measuredAdvance(expected: number): Promise<AdvanceCensus> {
    const census = new DecodedPatchCensus(this.#journal, { sampleEvery: Math.max(1, Math.floor(expected / SAMPLES_PER_ADVANCE)) });
    this.store.beforePublish = async () => { await census.sample(); };
    const outcome = await this.#ingest(census).advance();
    this.store.beforePublish = null;
    return Object.freeze({ outcome, patchReads: census.reads, peakLivePatches: census.peakLive });
  }

  /** The heap that one decoded property patch of `writer` holds, averaged over `count` copies. */
  async heapBytesPerPatch(writer: string, count: number): Promise<number> {
    const tip = this.#tips.get(writer) ?? '';
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch((await this.#history.getNodeInfo(tip)).message);
    const census = new DecodedPatchCensus(this.#journal, { sampleEvery: count });
    return Math.round(await census.heapBytesOf(message, count) / count);
  }

  #ingest(journal: ConstructorParameters<typeof GitConePatchFeedAdapter>[0]['journal']): ConeIngest {
    const feed = new GitConePatchFeedAdapter({ history: this.#history, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
    return new ConeIngest({ store: this.store, feed, scope: new LaneConeScope(LANE) });
  }

  async #append(patch: Patch): Promise<PatchEntry> {
    const parent = this.#tips.get(patch.writer) ?? null;
    const { sha } = await this.#journal.appendPatch({
      patch, graph: LANE, writer: patch.writer, targetRef: `refs/warp/${LANE}/writers/${patch.writer}`,
      expectedHead: parent, parent, attachments: [],
    });
    this.#tips.set(patch.writer, sha);
    return new PatchEntry({ patch, sha });
  }
}
