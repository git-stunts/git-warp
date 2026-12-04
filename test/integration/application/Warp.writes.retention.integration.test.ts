import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { IndeterminateWriteReceipt, RetainedWriteReceipt, UnretainedWriteReceipt, WarpAccessDenied, type Warp, type WriteReceipt } from '../../../index.ts';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import { WRITE_OUTCOME_RETENTION } from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecValue from '../../../src/domain/types/codec/CodecValue.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import { narrowed } from '../../helpers/ObservationCustodyFixture.ts';
import { GRAPH, TestAccess, attemptRefs, disposeWarpFixtures, git, open, openSwept, repository, retained } from '../../helpers/WarpWriteFixture.ts';
import WriteAttemptJournalCapture from '../../helpers/WriteAttemptJournalCapture.ts';
import WriteRecoveryCustody from '../../helpers/WriteRecoveryCustody.ts';

/**
 * #1074 decision A and the 2026-12-02 ruling, end to end over real Git and git-cas custody:
 * a final outcome is kept until retention evicts it, so listing and asking again never lose it.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const clock = (): number => 1_000_000;
const unavailable = (): CustodyIndeterminate => new CustodyIndeterminate(new Error('store went away'));
const LEDGER = buildWriteOutcomesRef(GRAPH);

function custodyAnswering(answers: ConstructorParameters<typeof WriteRecoveryCustody>[1]): (custody: ObservationCustodyPort) => ObservationCustodyPort {
  return (custody) => new WriteRecoveryCustody(custody, answers);
}

const attemptOf = (ref: string): string => ref.split('/').at(-1) ?? '';

/**
 * A write that published and settled, whose process died before it finalized the attempt or
 * returned the receipt: its record is pending, unreported, and the outcome ledger never saw it.
 */
async function crashedAfterPublication(path: string): Promise<string> {
  let captured: WriteAttemptJournalCapture | null = null;
  const warp = await open(path, { clock, wrapCustody: (custody) => { captured = new WriteAttemptJournalCapture(custody, path, GRAPH); return captured; } });
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'doc' })));
  await warp.close();
  narrowed(captured, WriteAttemptJournalCapture).restore();
  const [ref = ''] = attemptRefs(path);
  return attemptOf(ref);
}

/** Rewrites the saved record, as an earlier build or an altered ref would. */
function rewrite(path: string, attempt: string, fields: { readonly [field: string]: CodecValue }, dropped: readonly string[] = []): void {
  const ref = attemptRefs(path).find((listed) => listed.endsWith(attempt)) ?? '';
  const stored = codec.decode(execFileSync('git', ['cat-file', 'blob', git(path, ['rev-parse', ref])], { cwd: path }));
  if (stored === null || typeof stored !== 'object') {
    throw new Error('The journal did not encode a record');
  }
  const written = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: codec.encode(Object.fromEntries(Object.entries({ ...stored, ...fields }).filter(([field]) => !dropped.includes(field)))) });
  git(path, ['update-ref', ref, written.toString().trim()]);
}

async function attemptsOf(warp: Warp, writer = 'alice'): Promise<readonly string[]> {
  const listed = await warp.as(writer).attempts();
  if (listed instanceof WarpAccessDenied) {
    throw new Error('expected a granted listing');
  }
  return listed;
}

async function reconciled(warp: Warp, attempt: string): Promise<WriteReceipt | null> {
  return await warp.as('alice').reconcile(attempt);
}

/** The Coordinate and the commit a receipt names, as text: `toEqual` does not compare their private fields. */
function namedBy(receipt: WriteReceipt | null): readonly [string | null, string | null] {
  const coordinate = receipt instanceof RetainedWriteReceipt ? receipt.coordinate.toString() : null;
  const publication = receipt !== null && 'publication' in receipt ? receipt.publication?.toString() ?? null : null;
  return [coordinate, publication];
}

/** The same receipt: equal fields, and the same Coordinate and commit (#1074 review F-4). */
function expectSameReceipt(actual: WriteReceipt | null, expected: WriteReceipt | null): void {
  expect(actual).toEqual(expected);
  expect(namedBy(actual)).toEqual(namedBy(expected));
}

describe('a writer recovers an attempt after a crash after publication (#1074)', () => {
  it('lists the attempt after reopening, and gets the same retained receipt twice in a row', async () => {
    const path = await repository();
    const attempt = await crashedAfterPublication(path);
    const warp = await open(path, { clock });

    expect(await attemptsOf(warp)).toContain(attempt);
    const first = await reconciled(warp, attempt);
    const again = await reconciled(warp, attempt);

    expect(first).toBeInstanceOf(RetainedWriteReceipt);
    expectSameReceipt(again, first);
    expect(attemptRefs(path)).toEqual([]);
  });

  it('keeps a finalized record small: far under the 5 MiB a retained outcome may hold', async () => {
    const path = await repository();
    await crashedAfterPublication(path);
    await openSwept(path, { clock });

    const sizes = git(path, ['ls-tree', '-r', '-l', LEDGER]).split('\n').filter((line) => line.endsWith(`\tlayout.1`) === false)
      .map((line) => Number(line.split(/\s+/u)[3]));
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThan(WRITE_OUTCOME_RETENTION.recordBytes / 1024);
  });
});

describe('the reconciliation transparency law (#1074, 2026-12-02 ruling)', () => {
  it('answers pending before the sweep, then outcome R after it, again, and after reopen', async () => {
    const path = await repository();
    const attempt = await crashedAfterPublication(path);

    const pending = await reconciled(await open(path, { clock, wrapCustody: custodyAnswering({ settlement: unavailable }) }), attempt);
    expect(pending).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(attemptRefs(path)).toHaveLength(1);

    const swept = await openSwept(path, { clock });
    expect(attemptRefs(path)).toEqual([]);
    const outcome = await reconciled(swept, attempt);
    expect(outcome).toBeInstanceOf(RetainedWriteReceipt);
    expectSameReceipt(await reconciled(swept, attempt), outcome);
    await swept.close();

    expectSameReceipt(await reconciled(await open(path, { clock }), attempt), outcome);
  });
});

describe('the reported mark (#1074)', () => {
  it('does not strand an attempt whose process died between the mark and the return', async () => {
    const path = await repository();
    const lost = await (await open(path, { clock, wrapCustody: custodyAnswering({ settle: unavailable }) })).as('alice').execute(intent.node.add({ subject: 'doc' }));
    const attempt = narrowed(lost, UnretainedWriteReceipt).attempt ?? '';
    // The caller never received `lost`: all it can know is what a reopened Warp lists.
    const warp = await open(path, { clock });

    expect(await attemptsOf(warp)).toEqual([attempt]);
    const first = await reconciled(warp, attempt);
    expect(first).toBeInstanceOf(RetainedWriteReceipt);
    expectSameReceipt(await reconciled(warp, attempt), first);
    expect(await attemptsOf(warp)).toEqual([attempt]);
  });

  it('is not saved by execute again for an attempt that a concurrent sweep finished meanwhile', async () => {
    const path = await repository();
    const sweptMeanwhile = (): CustodyIndeterminate => {
      for (const ref of attemptRefs(path)) {
        git(path, ['update-ref', '-d', ref]);
      }
      return unavailable();
    };

    const receipt = await (await open(path, { clock, wrapCustody: custodyAnswering({ settle: sweptMeanwhile }) })).as('alice').execute(intent.node.add({ subject: 'doc' }));

    expect(narrowed(receipt, UnretainedWriteReceipt).attempt).not.toBeNull();
    expect(attemptRefs(path)).toEqual([]);
  });

  it('is not saved by reconcile again for an attempt that a concurrent sweep finished meanwhile', async () => {
    const path = await repository();
    const lost = await (await open(path, { clock, wrapCustody: custodyAnswering({ settle: unavailable }) })).as('alice').execute(intent.node.add({ subject: 'doc' }));
    const attempt = narrowed(lost, UnretainedWriteReceipt).attempt ?? '';
    // Still reported, so the opening sweep leaves it to this ask; without its commit, so the ask saves the mark.
    rewrite(path, attempt, { commit: null });
    const sweptMeanwhile = (): CustodyIndeterminate => {
      for (const ref of attemptRefs(path)) {
        git(path, ['update-ref', '-d', ref]);
      }
      return unavailable();
    };

    const answer = await reconciled(await open(path, { clock, wrapCustody: custodyAnswering({ settle: sweptMeanwhile }) }), attempt);

    expect(narrowed(answer, UnretainedWriteReceipt).attempt).toBe(attempt);
    expect(attemptRefs(path)).toEqual([]);
  });
});

describe('only the attempt\'s granted writer recovers it (#1074)', () => {
  it('answers another writer null and lists nothing of it for that writer', async () => {
    const path = await repository();
    const attempt = await crashedAfterPublication(path);
    const warp = await openSwept(path, { clock });

    expect(await warp.as('bob').reconcile(attempt)).toBeNull();
    expect(await attemptsOf(warp, 'bob')).toEqual([]);
    expect(await attemptsOf(warp)).toContain(attempt);
  });

  it('refuses a writer without a grant: its listing is denied and its ask answers null', async () => {
    const path = await repository();
    const attempt = await crashedAfterPublication(path);
    const warp = await open(path, { clock }, new TestAccess(['alice']));

    expect(await warp.as('alice').attempts()).toBeInstanceOf(WarpAccessDenied);
    expect(await reconciled(warp, attempt)).toBeNull();
    expect(attemptRefs(path)).toHaveLength(1);
  });
});

describe('a version-2 record that earlier builds saved (#1074 decision A)', () => {
  it('is read as pending, given no outcome while its evidence is unavailable, then finalized once custody answers', async () => {
    const path = await repository();
    const attempt = await crashedAfterPublication(path);
    rewrite(path, attempt, { version: 2 }, ['sequence', 'outcome']);
    const ledgerBefore = git(path, ['for-each-ref', '--format=%(objectname)', LEDGER]);

    const pending = await reconciled(await open(path, { clock, wrapCustody: custodyAnswering({ settlement: unavailable }) }), attempt);

    expect(pending).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(git(path, ['for-each-ref', '--format=%(objectname)', LEDGER])).toBe(ledgerBefore);
    expect(await reconciled(await open(path, { clock }), attempt)).toBeInstanceOf(RetainedWriteReceipt);
    expect(attemptRefs(path)).toEqual([]);
  });
});
