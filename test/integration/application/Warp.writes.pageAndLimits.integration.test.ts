import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { WarpAccessDenied, WarpAccessPort, WarpWriteGrant, type Warp, type WarpWriteRequest } from '../../../index.ts';
import IntentSequence, { MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES } from '../../../src/domain/api/IntentSequence.ts';
import { SWEEP_LIMIT } from '../../../src/domain/services/write/ConeWriteRecovery.ts';
import { canonicalStringify } from '../../../src/domain/utils/canonicalStringify.ts';
import { textEncode } from '../../../src/domain/utils/bytes.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import { SEQUENCE_BUCKET } from '../../../src/infrastructure/adapters/WriteOutcomeLedgerTree.ts';
import { narrowed } from '../../helpers/ObservationCustodyFixture.ts';
import {
  GRAPH, attemptRefs, disposeWarpFixtures, git, materialized, open, openSwept, repository, retained, tip, unpublished,
} from '../../helpers/WarpWriteFixture.ts';
import WholeStateTraps, { WholeStateTrapHit } from '../../helpers/WholeStateTraps.ts';
import WriteAttemptJournalCapture from '../../helpers/WriteAttemptJournalCapture.ts';
import WriteReceiptSummary from '../../helpers/WriteReceiptSummary.ts';

/**
 * #1077 page and limit witnesses, each with the whole-state traps armed: the sweep's page of
 * pending attempts at an injected page of 2 and at its 64th and 65th record, the outcome
 * ledger's bucket of 64 finalized sequences at its 64th and 65th, and the `execute` byte
 * ceilings, where an oversized intent is refused before anything is written.
 */
let traps: WholeStateTraps | null = null;

afterEach(async () => {
  traps?.disarm();
  traps = null;
  await disposeWarpFixtures();
});

function armTraps(): WholeStateTraps {
  traps = WholeStateTraps.arm();
  return traps;
}

const PAGE_TIMEOUT_MS = 300_000;
/** The page the issue names, written out so a changed constant fails these witnesses, not moves them. */
const PAGE = 64;
/** The sweep page a test composes in place of `SWEEP_LIMIT` (#1341). */
const INJECTED_PAGE = 2;

/** Grants every write with a budget of `bytes` descriptor bytes, so a test can sit on the ceiling. */
class ByteBudgetAccess extends WarpAccessPort {
  readonly #bytes: number;

  constructor(bytes: number) {
    super();
    this.#bytes = bytes;
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({ authority: `test:${request.writer}`, budget: { records: 64, bytes: this.#bytes, work: 50_000 } }));
  }
}

/** The descriptor bytes `execute` charges against a grant for one intent. */
function chargedBytes(input: Parameters<typeof IntentSequence.from>[0]): number {
  return textEncode(canonicalStringify(IntentSequence.from(input).descriptor)).length;
}

/**
 * `count` writes whose custody settled and whose journal never finalized them, as a process that
 * died between the two leaves: each pending record is put back, and the ledger as it was before.
 */
async function settledUnfinalized(path: string, count: number): Promise<readonly string[]> {
  let captured: WriteAttemptJournalCapture | null = null;
  const warp = await open(path, { wrapCustody: (custody) => { captured = new WriteAttemptJournalCapture(custody, path, GRAPH); return captured; } });
  const commits: string[] = [];
  for (let index = 0; index < count; index += 1) {
    commits.push(retained(await warp.as('alice').execute(intent.node.add({ subject: `page:${String(index)}` }))).publication.toString());
  }
  await warp.close();
  const capture = narrowed(captured, WriteAttemptJournalCapture);
  expect(capture.records.size).toBe(count);
  capture.restore();
  return commits;
}

/** The bucket trees the outcome ledger's root holds. */
function ledgerBuckets(path: string): readonly string[] {
  return git(path, ['ls-tree', '--name-only', buildWriteOutcomesRef(GRAPH)]).split('\n').filter((name) => !name.startsWith('layout.'));
}

async function reconciledAll(warp: Warp): Promise<readonly ReturnType<WriteReceiptSummary['plain']>[]> {
  const listed = await warp.as('alice').attempts();
  if (listed instanceof WarpAccessDenied) {
    throw new Error(listed.cause);
  }
  const answered: ReturnType<WriteReceiptSummary['plain']>[] = [];
  for (const attempt of listed) {
    answered.push(WriteReceiptSummary.of(await warp.as('alice').reconcile(attempt)).plain());
  }
  return answered;
}

describe('the whole-state traps', () => {
  it('are live: the legacy whole-state read fires them', async () => {
    const path = await repository();
    retained(await (await open(path)).as('alice').execute(intent.node.add({ subject: 'a' })));
    const armed = armTraps();

    await expect(materialized(path)).rejects.toBeInstanceOf(WholeStateTrapHit);
    expect(armed.hits.length).toBeGreaterThan(0);
  });
});

describe('the sweep page of pending attempts and the outcome ledger bucket', () => {
  it('pins the page and bucket sizes the witnesses below sit on', () => {
    expect(SWEEP_LIMIT).toBe(PAGE);
    expect(SEQUENCE_BUCKET).toBe(PAGE);
  });

  /*
   * Invariant: one sweep finishes at most its page of pending attempts, and the next sweep finishes
   * the rest. A page of 2 over 3 attempts falsifies it as well as 64 over 65 (#1341): a sweep that
   * ignores its page leaves no attempt after the first sweep, and one that stops early leaves more.
   */
  it('finishes an injected page of 2 of 3 settled attempts in one sweep, and the third in the next', async () => {
    const path = await repository();
    const commits = await settledUnfinalized(path, INJECTED_PAGE + 1);
    const armed = armTraps();

    await openSwept(path, { sweepPage: INJECTED_PAGE });
    expect(attemptRefs(path)).toHaveLength(1);

    await openSwept(path, { sweepPage: INJECTED_PAGE });
    expect(attemptRefs(path)).toEqual([]);
    const answered = await reconciledAll(await open(path));
    expect(answered.map(({ kind, commit }) => `${kind}:${String(commit)}`).sort()).toEqual(commits.map((commit) => `retained:${commit}`).sort());
    expect(armed.hits).toEqual([]);
  });

  /*
   * The production page and the ledger bucket at the one edge that needs their real size: the first
   * sweep finishes 64 attempts into one full bucket (what the dropped 64-attempt case showed), and
   * the second finishes the 65th into a second bucket.
   */
  it('leaves the 65th settled attempt to the next sweep, which rotates the ledger into a second bucket', { timeout: PAGE_TIMEOUT_MS }, async () => {
    const path = await repository();
    const commits = await settledUnfinalized(path, PAGE + 1);
    const armed = armTraps();

    await openSwept(path);
    expect(attemptRefs(path)).toHaveLength(1);
    expect(ledgerBuckets(path)).toHaveLength(1);

    await openSwept(path);
    expect(attemptRefs(path)).toEqual([]);
    expect(ledgerBuckets(path)).toHaveLength(2);

    // The 64th and 65th finalized outcomes sit either side of the bucket edge, and both answer.
    const answered = await reconciledAll(await open(path));
    expect(answered).toHaveLength(PAGE + 1);
    expect(answered.map(({ kind, commit }) => `${kind}:${String(commit)}`).sort()).toEqual(commits.map((commit) => `retained:${commit}`).sort());
    expect(armed.hits).toEqual([]);
  });
});

describe('the execute byte ceiling', () => {
  const title = (length: number) => intent.property.set({ subject: 'doc', key: 'title', value: 'x'.repeat(length) });

  it('retains an intent exactly at the grant byte budget, and refuses one byte more before anything is written', async () => {
    const path = await repository();
    const limit = chargedBytes(title(512));
    expect(chargedBytes(title(513))).toBe(limit + 1);
    const warp = await open(path, {}, new ByteBudgetAccess(limit));
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'doc' })));
    const armed = armTraps();
    const before = tip(path, 'alice');

    expect(unpublished(await warp.as('alice').execute(title(513))).cause).toBe('budget-exhausted');
    expect(tip(path, 'alice')).toBe(before);
    expect(attemptRefs(path)).toEqual([]);

    retained(await warp.as('alice').execute(title(512)));
    expect(tip(path, 'alice')).not.toBe(before);
    expect(armed.hits).toEqual([]);
  });

  it.each([
    { shape: 'an atomic intent array', input: () => [intent.node.add({ subject: 'doc' }), title(MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES)] },
    { shape: 'a single intent (#1322)', input: () => title(MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES) },
  ])('refuses $shape over the 16 MiB descriptor ceiling whatever the grant, and writes nothing', async ({ input }) => {
    const path = await repository();
    const warp = await open(path, {}, new ByteBudgetAccess(4 * MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES));
    const armed = armTraps();

    await expect(async () => await warp.as('alice').execute(input()))
      .rejects.toMatchObject({ code: 'E_INTENT_SEQUENCE_SIZE' });
    expect(tip(path, 'alice')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
    expect(armed.hits).toEqual([]);
  });
});
