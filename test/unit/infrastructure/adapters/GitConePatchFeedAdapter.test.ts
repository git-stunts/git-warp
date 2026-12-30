import { describe, expect, it, vi } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import InvalidWriterRefNamespaceError, {
  E_INVALID_WRITER_REF_NAMESPACE,
} from '../../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../src/domain/errors/RecoveryBudgetError.ts';
import SchemaUnsupportedError from '../../../../src/domain/errors/SchemaUnsupportedError.ts';
import ShallowHistoryError from '../../../../src/domain/errors/ShallowHistoryError.ts';
import SyncError from '../../../../src/domain/errors/SyncError.ts';
import ConeWriterDivergedObstruction from '../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../../src/domain/services/cone/ConeWriterPatches.ts';
import MeteredConePatchFeed from '../../../../src/domain/services/cone/recovery/MeteredConePatchFeed.ts';
import RecoveryBudgetTracker from '../../../../src/domain/services/cone/recovery/RecoveryBudgetTracker.ts';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import { CborPatchJournalAdapter } from '../../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitConePatchFeedAdapter from '../../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { PatchCommitMessage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const LANE = 'events';
const ref = (writer: string): string => `refs/warp/${LANE}/writers/${writer}`;

function fixture() {
  let now = 0;
  const history = new InMemoryGraphAdapter({ clock: { now: () => { now += 1000; return now; } } });
  const assets = new InMemoryBlobStorageAdapter();
  const codec = new CborCodec();
  const journal = new CborPatchJournalAdapter({
    assetStorage: assets, cas: new InMemoryGitCasFacade({ history, storage: assets }), codec,
    commitReader: history, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, graph: LANE,
  });
  const feed = new GitConePatchFeedAdapter({ history, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
  const append = async (writer: string, lamport: number, parent: string | null): Promise<string> => (await journal.appendPatch({
    patch: new Patch({ writer, lamport, context: {}, ops: [new NodeAdd(`n${lamport}`, new Dot(writer, lamport))] }),
    graph: LANE, writer, targetRef: ref(writer), expectedHead: await history.readRef(ref(writer)), parent, attachments: [],
  })).sha;
  return { history, journal, feed, append, codec };
}

async function patchesOf(result: Promise<ConeWriterPatches | ConeWriterDivergedObstruction>): Promise<number[]> {
  const range = await result;
  expect(range).toBeInstanceOf(ConeWriterPatches);
  return range instanceof ConeWriterPatches ? range.entries.map((entry) => entry.patch.lamport) : [];
}

describe('GitConePatchFeedAdapter', () => {
  it('lists every writer tip of the lane and fails closed on malformed, foreign, or empty-tip refs', async () => {
    const { history, feed, append } = fixture();
    const tip1 = await append('w1', 1, null);
    const tip2 = await append('w2', 1, null);
    const listings = vi.spyOn(history, 'readRefTargets');
    const reads = vi.spyOn(history, 'readRef');
    expect(await feed.writerTips(LANE)).toEqual(new Map([['w1', tip1], ['w2', tip2]]));
    expect(listings).toHaveBeenCalledTimes(1);
    expect(reads).not.toHaveBeenCalled();

    // Malformed nested ref under writers/ rejects with E_INVALID_WRITER_REF_NAMESPACE.
    await history.updateRef(`refs/warp/${LANE}/writers/nested/name`, tip1);
    await expect(feed.writerTips(LANE)).rejects.toThrow(InvalidWriterRefNamespaceError);
    await expect(feed.writerTips(LANE)).rejects.toMatchObject({
      code: E_INVALID_WRITER_REF_NAMESPACE,
      lane: LANE,
      ref: `refs/warp/${LANE}/writers/nested/name`,
    });

    // Foreign ref outside the lane's writers/ prefix rejects with E_INVALID_WRITER_REF_NAMESPACE.
    listings.mockResolvedValueOnce(new Map([[`refs/warp/${LANE}/writers/w2`, tip2], ['refs/warp/elsewhere', tip1]]));
    await expect(feed.writerTips(LANE)).rejects.toMatchObject({
      code: E_INVALID_WRITER_REF_NAMESPACE,
      lane: LANE,
      ref: 'refs/warp/elsewhere',
    });

    // Empty tip target rejects with E_INVALID_WRITER_REF_NAMESPACE.
    listings.mockResolvedValueOnce(new Map([[`refs/warp/${LANE}/writers/w2`, '']]));
    await expect(feed.writerTips(LANE)).rejects.toMatchObject({
      code: E_INVALID_WRITER_REF_NAMESPACE,
      lane: LANE,
      ref: `refs/warp/${LANE}/writers/w2`,
    });

    listings.mockRestore();
    reads.mockRestore();
  });

  it('returns a range oldest first from one bulk log, decoding each patch once', async () => {
    const { history, journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const second = await append('w1', 2, first);
    const third = await append('w1', 3, second);
    const logs = vi.spyOn(history, 'logNodesStream');
    const reads = vi.spyOn(journal, 'readPatch');
    expect(await patchesOf(feed.patchesAfter(LANE, 'w1', { fromSha: first, toSha: third }))).toEqual([2, 3]);
    expect(logs).toHaveBeenCalledTimes(1);
    expect(logs.mock.calls[0]?.[0]).toMatchObject({ ref: third, stopAt: first, firstParent: true });
    expect(reads).toHaveBeenCalledTimes(2);
    expect(await patchesOf(feed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: third }))).toEqual([1, 2, 3]);
    expect(logs.mock.calls[1]?.[0]).not.toHaveProperty('stopAt');
  });

  it('reports a tip that does not descend from the folded position', async () => {
    const { feed, append } = fixture();
    const first = await append('w1', 1, null);
    await append('w1', 2, first);
    const rewritten = await append('w1', 3, null);
    const range = await feed.patchesAfter(LANE, 'w1', { fromSha: first, toSha: rewritten });
    expect(range).toEqual(new ConeWriterDivergedObstruction({ writerId: 'w1', foldedSha: first, tipSha: rewritten }));
  });

  it('stops at a non-patch commit, which only a range from the chain start may do', async () => {
    const { history, feed, append } = fixture();
    const anchor = await history.commitNode({ message: 'not a patch', parents: [] });
    await history.updateRef(ref('w1'), anchor);
    const tip = await append('w1', 1, anchor);
    expect(await patchesOf(feed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: tip }))).toEqual([1]);
    const unrelated = await append('w2', 1, null);
    expect(await feed.patchesAfter(LANE, 'w1', { fromSha: unrelated, toSha: tip })).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('refuses histories that cross their identity or are not linear', async () => {
    const { history, feed, append } = fixture();
    const first = await append('w1', 1, null);
    await expect(feed.patchesAfter('other', 'w1', { fromSha: null, toSha: first })).rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
    await expect(feed.patchesAfter(LANE, 'w2', { fromSha: null, toSha: first })).rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
    const other = await append('w2', 1, null);
    const message = (await history.getNodeInfo(first)).message;
    const merge = await history.commitNode({ message, parents: [first, other] });
    await expect(feed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: merge })).rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });

  it.each([
    { type: 'NodeAdd', node: 'n1' },
    { type: 'EdgeAdd', from: 'n1', to: 'n2', label: 'relates' },
  ])('refuses a decoded $type with a foreign dot', async (op) => {
    const { codec, feed, append } = fixture();
    const tip = await append('w1', 1, null);
    vi.spyOn(codec, 'decode').mockReturnValueOnce({
      schema: 2, writer: 'w1', lamport: 1, context: {},
      ops: [{ ...op, dot: { writerId: 'w2', counter: 11 } }],
    });

    await expect(feed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: tip }))
      .rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
  });

  it('refuses a payload that contradicts its history trailer', async () => {
    const { history, append } = fixture();
    const first = await append('w1', 1, null);
    const lying = {
      readPatch: async (_message: PatchCommitMessage): Promise<Patch> => new Patch({ writer: 'w1', lamport: 9, context: {}, ops: [] }),
    };
    const feed = new GitConePatchFeedAdapter({ history, journal: lying, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
    await expect(feed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: first })).rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });

  it('invokes onBeforeDecode before each payload read so MeteredConePatchFeed halts early and charges failing reads', async () => {
    const { journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const second = await append('w1', 2, first);
    const third = await append('w1', 3, second);

    // Bounded fromSha !== null: maxPatchDecodes: 1 over 2 pending patches decodes only patch #1 before aborting.
    const reads = vi.spyOn(journal, 'readPatch');
    const metered = new MeteredConePatchFeed(feed, { maxPatchDecodes: 1 });
    await expect(metered.patchesAfter(LANE, 'w1', { fromSha: first, toSha: third }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(reads).toHaveBeenCalledTimes(1);

    // Unbounded fromSha === null: maxPatchDecodes: 1 aborts traversal at commit K+1 (2) with 0 wasted payload decodes (#1484 R-31).
    reads.mockClear();
    let traversedForNull = 0;
    const nullMetered = new MeteredConePatchFeed(feed, { maxPatchDecodes: 1 });
    await expect(nullMetered.patchesAfter(LANE, 'w1', {
      fromSha: null, toSha: third, onBeforeTraverse: () => { traversedForNull += 1; },
    })).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(traversedForNull).toBe(2);
    expect(reads).toHaveBeenCalledTimes(0);

    // Already-exhausted tracker decodes 0 patches.
    reads.mockClear();
    const exhaustedTracker = new RecoveryBudgetTracker();
    exhaustedTracker.chargeDecodes(1, { maxPatchDecodes: 1 });
    const exhaustedFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 1, tracker: exhaustedTracker });
    await expect(exhaustedFeed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: third }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(reads).toHaveBeenCalledTimes(0);

    // A failing payload read still charges its decode attempt before rejecting.
    reads.mockClear();
    const failingTracker = new RecoveryBudgetTracker();
    const failingFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 5, tracker: failingTracker });
    reads.mockRejectedValueOnce(new Error('corrupt payload'));
    await expect(failingFeed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: first }))
      .rejects.toThrow('corrupt payload');
    expect(failingTracker.snapshot()).toEqual({ patchDecodes: 1, resurrectionReads: 0, totalPatchReads: 1 });
    reads.mockRestore();
  });

  it('streams visitNewestFirst without Map buffering, stops on non-patch anchor, and enforces onBeforeTraverse before retaining commits (#1484 R-30)', async () => {
    const { history, journal, feed, append } = fixture();
    const anchor = await history.commitNode({ message: 'anchor', parents: [] });
    await history.updateRef(ref('w1'), anchor);
    const first = await append('w1', 1, anchor);
    const second = await append('w1', 2, first);
    const third = await append('w1', 3, second);
    const fourth = await append('w1', 4, third);
    const reads = vi.spyOn(journal, 'readPatch');

    // Early stop at lamport 3 reads only 2 commits (4 and 3) and visits them newest-first.
    const traversed: number[] = [];
    const visited: number[] = [];
    const visitUntil = (last: number) => async (entry: PatchEntry): Promise<boolean> => {
      visited.push(entry.patch.lamport);
      return await Promise.resolve(entry.patch.lamport !== last);
    };
    expect(await feed.visitNewestFirst(LANE, 'w1', {
      toSha: fourth, onBeforeTraverse: () => { traversed.push(1); }, visit: visitUntil(3),
    })).toBeNull();
    expect(traversed).toHaveLength(2);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(visited).toEqual([4, 3]);

    // Walking past genesis stops cleanly at non-patch anchor commit (null entry) and at root patch commit.
    reads.mockClear();
    visited.length = 0;
    expect(await feed.visitNewestFirst(LANE, 'w1', { toSha: second, visit: visitUntil(0) })).toBeNull();
    expect(visited).toEqual([2, 1]);

    const rootFirst = await append('w2', 1, null);
    visited.length = 0;
    expect(await feed.visitNewestFirst(LANE, 'w2', { toSha: rootFirst, visit: visitUntil(0) })).toBeNull();
    expect(visited).toEqual([1]);

    // MeteredConePatchFeed with maxPatchDecodes: 0 aborts via onBeforeTraverse before retaining commit #1 or calling readPatch.
    reads.mockClear();
    const zeroTracker = new RecoveryBudgetTracker();
    const zeroFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 0, tracker: zeroTracker });
    await expect(zeroFeed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: fourth }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(reads).not.toHaveBeenCalled();
    expect(zeroTracker.snapshot()).toEqual({ patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0 });

    // R-31: #chain stops on non-patch anchor before onBeforeTraverse, so K patches atop anchor fit maxPatchDecodes: K and 0-patch anchor fits 0.
    reads.mockClear();
    const exactAnchorFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 2 });
    const exactResult = await exactAnchorFeed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: second });
    expect(exactResult).toBeInstanceOf(ConeWriterPatches);
    if (exactResult instanceof ConeWriterPatches) {
      expect(exactResult.entries.map((entry) => entry.patch.lamport)).toEqual([1, 2]);
    }
    expect(reads).toHaveBeenCalledTimes(2);

    reads.mockClear();
    const zeroAnchorFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 0 });
    const anchorOnly = await zeroAnchorFeed.patchesAfter(LANE, 'w1', { fromSha: null, toSha: anchor });
    expect(anchorOnly).toBeInstanceOf(ConeWriterPatches);
    if (anchorOnly instanceof ConeWriterPatches) {
      expect(anchorOnly.entries).toEqual([]);
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });
});

describe('GitConePatchFeedAdapter direct recovery', () => {
  it('reads exactly one commit and payload without walking ancestors', async () => {
    const { history, journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const second = await append('w1', 2, first);
    const nodes = vi.spyOn(history, 'getNodeInfo');
    const reads = vi.spyOn(journal, 'readPatch');
    const logs = vi.spyOn(history, 'logNodesStream');
    const result = await feed.patchAt(LANE, new EventId(2, 'w1', second, 0));
    expect(result).toBeInstanceOf(PatchEntry);
    expect(result).toMatchObject({ sha: second, patch: { writer: 'w1', lamport: 2 } });
    expect(nodes.mock.calls).toEqual([[second]]);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(logs).not.toHaveBeenCalled();
  });

  it.each([{ sha: 'f'.repeat(40) }, { parents: ['a'.repeat(40), 'b'.repeat(40)] }, { message: 'plain commit' }])('refuses inconsistent commit %s before reading its payload', async (change) => {
    const { history, journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const node = await history.getNodeInfo(first);
    vi.spyOn(history, 'getNodeInfo').mockResolvedValueOnce({ ...node, ...change });
    const reads = vi.spyOn(journal, 'readPatch');
    expect(await feed.patchAt(LANE, new EventId(1, 'w1', first, 0))).toMatchObject({ code: 'E_CONE_RECOVERY', reason: 'inconsistent' });
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([
    { lane: 'other', writer: 'w1', clock: 1 },
    { lane: LANE, writer: 'other', clock: 1 },
    { lane: LANE, writer: 'w1', clock: 2 },
  ])('refuses a trailer outside the requested lane and event: %s', async ({ lane, writer, clock }) => {
    const { journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const reads = vi.spyOn(journal, 'readPatch');
    expect(await feed.patchAt(lane, new EventId(clock, writer, first, 0))).toMatchObject({ reason: 'inconsistent' });
    expect(reads).not.toHaveBeenCalled();
  });

  it.each([{ writer: 'other', lamport: 1 }, { writer: 'w1', lamport: 2 }])('refuses a contradictory payload: %s', async (identity) => {
    const { journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    vi.spyOn(journal, 'readPatch').mockResolvedValueOnce(new Patch({ ...identity, context: {}, ops: [] }));
    expect(await feed.patchAt(LANE, new EventId(1, 'w1', first, 0))).toMatchObject({ reason: 'inconsistent' });
  });

  it.each(['commit', 'payload'])('refuses an unreadable %s', async (source) => {
    const { history, journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    if (source === 'commit') vi.spyOn(history, 'getNodeInfo').mockRejectedValueOnce(new Error('Missing commit'));
    else vi.spyOn(journal, 'readPatch').mockRejectedValueOnce(new Error('Missing payload'));
    expect(await feed.patchAt(LANE, new EventId(1, 'w1', first, 0))).toMatchObject({ reason: 'unavailable' });
  });

  it('passes the refusal of a retired patch through, and does not call the patch unavailable (#1433)', async () => {
    const { history, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const node = await history.getNodeInfo(first);
    vi.spyOn(history, 'getNodeInfo').mockResolvedValueOnce({ ...node, message: node.message.replace('eg-schema: 2', 'eg-schema: 1') });
    await expect(feed.patchAt(LANE, new EventId(1, 'w1', first, 0))).rejects.toBeInstanceOf(SchemaUnsupportedError);
  });

  it('refuses a folded commit that the cut of a shallow clone can hide, and does not call it a divergence (#1677)', async () => {
    const { history, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const second = await append('w1', 2, first);
    const cut = new ShallowHistoryError({ commit: second, parent: first, ref: ref('w1') });
    const range = { fromSha: first, toSha: second };
    // Git: a range from a commit that the clone does not have fails, or gives an empty log. The whole chain meets the cut.
    vi.spyOn(history, 'logNodesStream').mockImplementation(async (options) => {
      if (options.stopAt === undefined) { throw cut; }
      return await Promise.resolve(WarpStream.from<string>([]));
    });
    const held = vi.spyOn(history, 'getNodeInfo').mockRejectedValue(new PersistenceError('missing', PersistenceError.E_MISSING_OBJECT));
    await expect(feed.verifyAncestry(LANE, 'w1', range)).rejects.toBe(cut);
    await expect(feed.patchesAfter(LANE, 'w1', range)).rejects.toBe(cut);
    held.mockRejectedValue(new Error('disk'));
    await expect(feed.verifyAncestry(LANE, 'w1', range)).rejects.toThrow('disk');
    // The clone has the folded commit, so nothing is hidden.
    held.mockRestore();
    expect(await feed.verifyAncestry(LANE, 'w1', range)).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('verifies first-parent writer-chain ancestry without decoding patch payloads and fails closed on divergence or unreadable history', async () => {
    const { history, journal, feed, append } = fixture();
    const first = await append('w1', 1, null);
    const second = await append('w1', 2, first);
    const forked = await append('w1', 2, null);
    const readPatchSpy = vi.spyOn(journal, 'readPatch');

    // Equal SHAs return null with 0 history or payload calls.
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: first })).toBeNull();
    // Valid ancestry returns null with 0 patch payload decodes.
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second })).toBeNull();
    expect(readPatchSpy).not.toHaveBeenCalled();

    // Rollback (second -> first) and force-fork (first -> forked) return ConeWriterDivergedObstruction.
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: second, toSha: first }))
      .toMatchObject({ writerId: 'w1', foldedSha: second, tipSha: first });
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: forked }))
      .toMatchObject({ writerId: 'w1', foldedSha: first, tipSha: forked });

    // Missing object / ref-not-found errors (typed PersistenceError or raw Git plumbing exitCode 128 stderr) fail closed as ConeWriterDivergedObstruction.
    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce(
      Object.assign(new Error(`fatal: bad object ${first}`), { exitCode: 128 }),
    );
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second }))
      .toMatchObject({ writerId: 'w1', foldedSha: first, tipSha: second });

    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce(new PersistenceError('missing', PersistenceError.E_MISSING_OBJECT));
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second }))
      .toMatchObject({ writerId: 'w1', foldedSha: first, tipSha: second });

    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce(new PersistenceError('ref gone', PersistenceError.E_REF_NOT_FOUND));
    expect(await feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second }))
      .toMatchObject({ writerId: 'w1', foldedSha: first, tipSha: second });

    // M-A-2 (R-17): SyncError (2-parent merge commit), PersistenceError.E_REF_IO, unexpected errors, and non-Error throwables propagate unchanged!
    const mergeMessage = (await history.getNodeInfo(first)).message;
    const merged = await history.commitNode({ message: mergeMessage, parents: [first, forked] });
    await expect(feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: merged }))
      .rejects.toSatisfy((err) => err instanceof SyncError && err.code === 'E_SYNC_PATCH_HISTORY');

    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce(new PersistenceError('lock busy', PersistenceError.E_REF_IO));
    await expect(feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second }))
      .rejects.toMatchObject({ code: PersistenceError.E_REF_IO });

    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce(new Error('disk full'));
    await expect(feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second })).rejects.toThrow('disk full');

    vi.spyOn(history, 'logNodesStream').mockRejectedValueOnce('raw non-error');
    await expect(feed.verifyAncestry(LANE, 'w1', { fromSha: first, toSha: second })).rejects.toBe('raw non-error');
    expect(readPatchSpy).not.toHaveBeenCalled();

    // R-32: writerTips forwards maxEntries option and MeteredConePatchFeed.verifyAncestry bounds traversal before buffering commits.
    const third = await append('w1', 3, second);
    const listSpy = vi.spyOn(history, 'readRefTargets');
    const limitedTips = await feed.writerTips(LANE, { maxEntries: 1 });
    expect(limitedTips.size).toBe(1);
    expect(listSpy).toHaveBeenCalledWith(`refs/warp/${LANE}/writers/`, { maxEntries: 1 });
    listSpy.mockRestore();

    let ancSteps = 0;
    const boundedAncestry = new MeteredConePatchFeed(feed, { maxPatchDecodes: 0, maxAncestryWalkEntries: 1 });
    await expect(boundedAncestry.verifyAncestry(LANE, 'w1', {
      fromSha: first, toSha: third, onBeforeTraverse: () => { ancSteps += 1; },
    })).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED, usage: { ancestryWalkEntries: 2 } });
    expect(ancSteps).toBe(2);
  });
});
