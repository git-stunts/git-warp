import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeWriterDivergedObstruction from '../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import MeteredConePatchFeed from '../../../../src/domain/services/cone/recovery/MeteredConePatchFeed.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import { CborPatchJournalAdapter } from '../../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitConePatchFeedAdapter from '../../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { PatchCommitMessage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const LANE = 'events';
const WRITER = 'w1';

/** A chain of `patches` patches, and a log of decodes (`d1`) and visits (`v1`) in the order they happen. */
async function chainOf(patches: number) {
  let now = 0;
  const history = new InMemoryGraphAdapter({ clock: { now: () => { now += 1000; return now; } } });
  const assets = new InMemoryBlobStorageAdapter();
  const journal = new CborPatchJournalAdapter({
    assetStorage: assets, cas: new InMemoryGitCasFacade({ history, storage: assets }), codec: new CborCodec(),
    commitReader: history, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, graph: LANE,
  });
  const shas: string[] = [];
  for (let lamport = 1; lamport <= patches; lamport += 1) {
    const parent = shas.at(-1) ?? null;
    shas.push((await journal.appendPatch({
      patch: new Patch({ writer: WRITER, lamport, context: {}, ops: [new NodeAdd(`n${String(lamport)}`, new Dot(WRITER, lamport))] }),
      graph: LANE, writer: WRITER, targetRef: `refs/warp/${LANE}/writers/${WRITER}`, expectedHead: parent, parent, attachments: [],
    })).sha);
  }
  const log: string[] = [];
  const feed = new GitConePatchFeedAdapter({
    history, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    journal: { readPatch: async (message: PatchCommitMessage) => { log.push(`d${String(message.lamport)}`); return await journal.readPatch(message); } },
  });
  const visitUntil = (last: number) => async (entry: { readonly patch: Patch }): Promise<boolean> => {
    log.push(`v${String(entry.patch.lamport)}`);
    return await Promise.resolve(entry.patch.lamport < last);
  };
  return { feed, shas, log, visitUntil, tip: shas.at(-1) ?? '' };
}

describe('GitConePatchFeedAdapter.visitPatchesAfter (#1512)', () => {
  it('decodes each patch only when the visit reaches it, oldest first', async () => {
    const { feed, shas, log, visitUntil, tip } = await chainOf(4);
    expect(await feed.visitPatchesAfter(LANE, WRITER, { fromSha: shas[0] ?? null, toSha: tip, visit: visitUntil(9) })).toBeNull();
    expect(log).toEqual(['d2', 'v2', 'd3', 'v3', 'd4', 'v4']);
  });

  it('decodes nothing after a visit that ends the range', async () => {
    const { feed, log, visitUntil, tip } = await chainOf(4);
    expect(await feed.visitPatchesAfter(LANE, WRITER, { fromSha: null, toSha: tip, visit: visitUntil(2) })).toBeNull();
    expect(log).toEqual(['d1', 'v1', 'd2', 'v2']);
  });

  it('reports a divergence before the first visit', async () => {
    const { feed, log, visitUntil, tip } = await chainOf(2);
    expect(await feed.visitPatchesAfter(LANE, WRITER, { fromSha: 'f'.repeat(40), toSha: tip, visit: visitUntil(9) }))
      .toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(log).toEqual([]);
  });

  it('charges a metered feed for each decoded patch, and refuses a full range that it cannot decode', async () => {
    const { feed, shas, log, visitUntil, tip } = await chainOf(4);
    const metered = new MeteredConePatchFeed(feed, { maxPatchDecodes: 2 });
    await expect(metered.visitPatchesAfter(LANE, WRITER, { fromSha: shas[0] ?? null, toSha: tip, visit: visitUntil(9) }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(log).toEqual(['d2', 'v2', 'd3', 'v3']);
    // The refused third decode is charged before it is refused; the patch is never read.
    expect(metered.usage().patchDecodes).toBe(3);

    const fresh = new MeteredConePatchFeed(feed, { maxPatchDecodes: 2 });
    log.length = 0;
    await expect(fresh.visitPatchesAfter(LANE, WRITER, { fromSha: null, toSha: tip, visit: visitUntil(9) }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(log).toEqual([]);
  });
});
