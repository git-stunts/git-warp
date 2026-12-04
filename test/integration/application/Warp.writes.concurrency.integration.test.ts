import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { UnretainedWriteReceipt, WarpAccessDenied, type Warp } from '../../../index.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { GRAPH, attemptRefs, crashingAt, disposeWarpFixtures, git, materialized, open, repository, tip } from '../../helpers/WarpWriteFixture.ts';
import { runTogether, type WriteChildEvent, type WriteChildExit } from '../../helpers/WarpWriteChild.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import WriteReceiptSummary from '../../helpers/WriteReceiptSummary.ts';

/**
 * #1077 concurrency witness. Real child processes write to one clone at the same time, released
 * together from a barrier once each has opened its `Warp`. No commit may be lost, and every custody
 * page a receipt names must still prove that receipt: a reopened `Warp` answers each finalized
 * attempt with the same Coordinate, which it gives only when custody holds the exact core.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const WRITES = 12;
const TIMEOUT_MS = 300_000;

function subjects(prefix: string): string[] {
  return Array.from({ length: WRITES }, (_, index) => `${prefix}:${String(index)}`);
}

function chainOf(path: string, writer: string): readonly string[] {
  return tip(path, writer) === null ? [] : git(path, ['rev-list', '--reverse', buildWriterRef(GRAPH, writer)]).split('\n');
}

/** Checks a child ended on its own, reached no whole-state trap, and printed one receipt per write. */
function finished(exit: WriteChildExit, writes: number): readonly WriteChildEvent[] {
  expect(exit.code, exit.describe()).toBe(0);
  expect(exit.events.at(-1)?.event, exit.describe()).toBe('done');
  expect(exit.events.at(-1)?.hits, exit.describe()).toEqual([]);
  expect(exit.receipts()).toHaveLength(writes);
  return exit.receipts();
}

/** Runs `use` on a freshly opened Warp, with the whole-state traps armed, and closes it. */
async function withTrappedWarp<T>(path: string, use: (warp: Warp) => Promise<T>): Promise<T> {
  const traps = WholeStateTraps.arm();
  const warp = await open(path);
  try {
    const result = await use(warp);
    expect(traps.hits).toEqual([]);
    return result;
  } finally {
    await warp.close();
    traps.disarm();
  }
}

/** Every attempt `attempts` lists for one writer, each with what `reconcile` answers for it now. */
async function answers(path: string, writer: string): Promise<readonly ReturnType<WriteReceiptSummary['plain']>[]> {
  return await withTrappedWarp(path, async (warp) => {
    const listed = await warp.as(writer).attempts();
    if (listed instanceof WarpAccessDenied) {
      throw new Error(listed.cause);
    }
    const answered: ReturnType<WriteReceiptSummary['plain']>[] = [];
    for (const attempt of listed) {
      answered.push(WriteReceiptSummary.of(await warp.as(writer).reconcile(attempt)).plain());
    }
    return answered;
  });
}

function retainedOf(events: readonly WriteChildEvent[]): readonly { commit: string | null; coordinate: string | null }[] {
  return events.filter(({ kind }) => kind === 'retained').map(({ commit, coordinate }) => ({ commit, coordinate }));
}

describe('two real processes that write to one clone at the same time', () => {
  it('loses no commit and keeps every custody page when each process writes as its own writer', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    const [alice, bob] = await runTogether([
      { path, writer: 'alice', kill: null, subjects: subjects('alice') },
      { path, writer: 'bob', kill: null, subjects: subjects('bob') },
    ]);
    const written = { alice: finished(alice ?? fail(), WRITES), bob: finished(bob ?? fail(), WRITES) };

    for (const [writer, receipts] of Object.entries(written)) {
      expect(receipts.map(({ kind }) => kind)).toEqual(Array.from({ length: WRITES }, () => 'retained'));
      expect(chainOf(path, writer)).toEqual(receipts.map(({ commit }) => commit));
      // Each finalized attempt still answers its receipt's own Coordinate from custody.
      expect((await answers(path, writer)).map(({ commit, coordinate }) => ({ commit, coordinate }))).toEqual(retainedOf(receipts));
    }
    expect(attemptRefs(path)).toEqual([]);
    expect((await materialized(path)).nodes).toEqual([...subjects('alice'), ...subjects('bob')].sort());
    expect(git(path, ['fsck', '--full', '--no-dangling', '--no-progress'])).toBe('');
  });

  it('loses no commit when both processes write as the same writer, and every attempt reaches a final answer', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    const exits = await runTogether([
      { path, writer: 'alice', kill: null, subjects: subjects('left') },
      { path, writer: 'alice', kill: null, subjects: subjects('right') },
    ]);
    const receipts = exits.flatMap((exit) => finished(exit, WRITES));

    // Racing one chain, a write either lands or knows it did not; nothing lands twice.
    const landed = receipts.filter(({ kind }) => kind === 'retained').map(({ commit }) => commit);
    console.log(`#1077 same-writer race: ${String(landed.length)} landed, ${String(receipts.length - landed.length)} refused of ${String(receipts.length)}`);
    expect(receipts.filter(({ kind }) => kind !== 'retained').map(({ kind, detail }) => `${kind}:${String(detail)}`))
      .toEqual(receipts.filter(({ kind }) => kind !== 'retained').map(() => 'unpublished:stale-predecessor'));
    expect([...chainOf(path, 'alice')].sort()).toEqual([...landed].sort());
    expect(landed.length).toBeGreaterThan(0);

    const final = await answers(path, 'alice');
    expect(final.filter(({ kind }) => kind === 'retained').map(({ commit, coordinate }) => ({ commit, coordinate })).sort(byCommit))
      .toEqual(retainedOf(receipts).slice().sort(byCommit));
    expect(final.filter(({ kind }) => kind !== 'retained').map(({ detail }) => detail))
      .toEqual(final.filter(({ kind }) => kind !== 'retained').map(() => 'stale-predecessor'));
    expect(attemptRefs(path)).toEqual([]);
    expect(git(path, ['fsck', '--full', '--no-dangling', '--no-progress'])).toBe('');
  });
});

describe('two real processes that sweep the same pending attempts at the same time', () => {
  it('finishes each attempt once, at the commit its writer published', { timeout: TIMEOUT_MS }, async () => {
    const path = await repository();
    const published = new Map<string, string>();
    const writer = await open(path, { wrapCustody: crashingAt('settle') });
    for (const subject of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const receipt = await writer.as('alice').execute(intent.node.add({ subject }));
      if (!(receipt instanceof UnretainedWriteReceipt) || receipt.attempt === null) {
        throw new Error('Expected a write whose settlement was lost');
      }
      published.set(receipt.attempt, receipt.publication.toString());
    }
    await writer.close();
    expect(attemptRefs(path)).toHaveLength(published.size);

    const sweeps = await runTogether([
      { path, writer: 'sweeper', kill: null, subjects: [] },
      { path, writer: 'sweeper', kill: null, subjects: [] },
    ]);
    for (const sweep of sweeps) {
      finished(sweep, 0);
    }
    // The two sweeps, not a later ask, finished every attempt, and the ledger holds each one once.
    expect(attemptRefs(path)).toEqual([]);
    expect((await answers(path, 'alice')).map(({ commit }) => commit).sort()).toEqual([...published.values()].sort());

    const answered = await withTrappedWarp(path, async (warp) => {
      const found = new Map<string, ReturnType<WriteReceiptSummary['plain']>>();
      for (const attempt of published.keys()) {
        found.set(attempt, WriteReceiptSummary.of(await warp.as('alice').reconcile(attempt)).plain());
      }
      return found;
    });
    for (const [attempt, commit] of published) {
      expect(answered.get(attempt), attempt).toMatchObject({ kind: 'retained', commit });
    }
    expect(attemptRefs(path)).toEqual([]);
    expect(chainOf(path, 'alice')).toEqual([...published.values()]);
  });
});

function byCommit(left: { readonly commit: string | null }, right: { readonly commit: string | null }): number {
  return String(left.commit).localeCompare(String(right.commit));
}

function fail(): never {
  throw new Error('A child process did not run');
}
