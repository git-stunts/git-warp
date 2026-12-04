import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { RetainedWriteReceipt, WarpAccessDenied, type Warp, type WriteReceipt } from '../../../index.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import { narrowed } from '../../helpers/ObservationCustodyFixture.ts';
import { GRAPH, attemptRefs, disposeWarpFixtures, git, open, openSwept, repository, retained } from '../../helpers/WarpWriteFixture.ts';
import WriteAttemptJournalCapture from '../../helpers/WriteAttemptJournalCapture.ts';

/**
 * #1074 review F-3, end to end over real Git and git-cas custody: an ordinary batch write whose
 * finalized record is far over 64 KiB keeps its final outcome, after execute and after a crash.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const clock = (): number => 1_000_000;
const LEDGER = buildWriteOutcomesRef(GRAPH);

/**
 * 400 entity adds with 250-character subjects: each records an occurrence, about 100 KB in all,
 * within the fixture grant (1,024 records, 1 MiB). The review reproduced the defect with it.
 */
function batch(prefix: string): ReturnType<typeof intent.entity.add>[] {
  return Array.from({ length: 400 }, (_, index) => intent.entity.add({ subject: `${prefix}-${String(index).padStart(6, '0')}-${'s'.repeat(238)}`, properties: { k: 1 } }));
}

/** The record sizes the outcome ledger holds, read from Git. */
function ledgerRecordSizes(path: string): number[] {
  return git(path, ['ls-tree', '-r', '-l', LEDGER]).split('\n').filter((line) => !line.endsWith('\tlayout.1'))
    .map((line) => Number(line.split(/\s+/u)[3]));
}

async function attemptsOf(warp: Warp): Promise<readonly string[]> {
  const listed = await warp.as('alice').attempts();
  if (listed instanceof WarpAccessDenied) {
    throw new Error('expected a granted listing');
  }
  return listed;
}

/** The Coordinate and the commit a retained receipt names, as text. */
function namedBy(receipt: WriteReceipt | null): readonly [string, string] {
  const kept = retained(receipt);
  return [kept.coordinate.toString(), kept.publication.toString()];
}

describe('a 400-intent write keeps its final outcome (#1074 review F-3)', () => {
  it('finalizes it into the ledger at execute, leaves no pending attempt, and answers it again after reopen', async () => {
    const path = await repository();
    const receipt = await (await open(path, { clock })).as('alice').execute(batch('a'));
    expect(receipt).toBeInstanceOf(RetainedWriteReceipt);

    expect(attemptRefs(path)).toEqual([]);
    const sizes = ledgerRecordSizes(path);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeGreaterThan(64 * 1024);
    const warp = await openSwept(path, { clock });
    const [attempt = ''] = await attemptsOf(warp);
    expect(namedBy(await warp.as('alice').reconcile(attempt))).toEqual(namedBy(receipt));
  });

  it('recovers it after a crash between settlement and finalization, then keeps it across reopen', async () => {
    const path = await repository();
    let captured: WriteAttemptJournalCapture | null = null;
    const crashed = await open(path, { clock, wrapCustody: (custody) => { captured = new WriteAttemptJournalCapture(custody, path, GRAPH); return captured; } });
    const lost = await crashed.as('alice').execute(batch('b'));
    await crashed.close();
    narrowed(captured, WriteAttemptJournalCapture).restore();
    expect(attemptRefs(path)).toHaveLength(1);

    const swept = await openSwept(path, { clock });
    expect(attemptRefs(path)).toEqual([]);
    const [attempt = ''] = await attemptsOf(swept);
    const first = await swept.as('alice').reconcile(attempt);
    await swept.close();

    expect(namedBy(first)).toEqual(namedBy(lost));
    expect(namedBy(await (await open(path, { clock })).as('alice').reconcile(attempt))).toEqual(namedBy(first));
    expect(ledgerRecordSizes(path)[0]).toBeGreaterThan(64 * 1024);
  });
});
