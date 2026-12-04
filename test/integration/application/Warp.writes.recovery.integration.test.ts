import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { execFileSync } from 'node:child_process';
import { IndeterminateWriteReceipt, UnretainedWriteReceipt, type WriteReceipt, type Warp } from '../../../index.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import CustodyRefused from '../../../src/domain/services/custody/CustodyRefused.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import type CodecValue from '../../../src/domain/types/codec/CodecValue.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import { GRAPH, attemptRefs, disposeWarpFixtures, git, open, openSwept, retained, unseen } from '../../helpers/WarpWriteFixture.ts';
import WarpWriteSeed from '../../helpers/WarpWriteSeed.ts';
import WriteRecoveryCustody from '../../helpers/WriteRecoveryCustody.ts';
import RivalSettlementCustody from '../../helpers/RivalSettlementCustody.ts';
import WriteAttemptJournalCapture from '../../helpers/WriteAttemptJournalCapture.ts';
import { narrowed } from '../../helpers/ObservationCustodyFixture.ts';

/**
 * Option (i) of #1072: recovery builds a receipt from the record's races only when custody
 * positively holds no settlement, or its retained core matched the record byte for byte.
 * Every other outcome answers indeterminate and keeps the record.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

/** Recovery here never reads time, but the Warp still gets a fixed clock. */
const clock = (): number => 1_000_000;
const MALLORY = [['register', 'doc', 'title', ['mallory'], 0, 'underdetermined']];
const unavailable = (): CustodyIndeterminate => new CustodyIndeterminate(new Error('store went away'));

/** Real git-cas custody, except the answers given here for a settlement read and for `settle`. */
function custodyAnswering(answers: {
  readonly settlement?: () => CustodyIndeterminate;
  readonly settle?: () => CustodyIndeterminate | CustodyRefused;
}): (custody: ObservationCustodyPort) => ObservationCustodyPort {
  return (custody) => new WriteRecoveryCustody(custody, answers);
}

/** Alice's first write, then Bob's write she never observed, so her next title write races `["bob"]`. */
async function seeded(path: string): Promise<void> {
  const warp = await open(path, { clock });
  retained(await warp.as('alice').execute([intent.node.add({ subject: 'doc' }), intent.property.set({ subject: 'doc', key: 'title', value: 'one' })]));
  await warp.close();
  await unseen(path, 'bob', (patch) => { patch.setProperty('doc', 'title', 'unseen'); });
}

async function raced(warp: Warp): Promise<WriteReceipt> {
  const receipt = await warp.as('alice').execute(intent.property.set({ subject: 'doc', key: 'title', value: 'two' }));
  await warp.close();
  return receipt;
}

/** A plural write custody settled with races `["bob"]`, whose record outlived it. */
async function settledWithRecord(path: string): Promise<string> {
  await seeded(path);
  let captured: WriteAttemptJournalCapture | null = null;
  const warp = await open(path, {
    clock, wrapCustody: (custody) => { captured = new WriteAttemptJournalCapture(custody, path, GRAPH); return captured; },
  });
  retained(await raced(warp));
  const capture = narrowed(captured, WriteAttemptJournalCapture);
  expect(capture.records.size).toBe(1);
  expect(attemptRefs(path)).toEqual([]);
  capture.restore();
  return attemptRefs(path)[0] ?? '';
}

/** A plural write that published, whose `settle` never reached custody. */
async function unsettled(path: string): Promise<string> {
  await seeded(path);
  const receipt = await raced(await open(path, { clock, wrapCustody: custodyAnswering({ settle: unavailable }) }));
  if (!(receipt instanceof UnretainedWriteReceipt) || receipt.attempt === null) {
    throw new Error('Expected a repeatable unretained receipt');
  }
  return attemptRefs(path)[0] ?? '';
}

/*
 * Immutable seeds, each built once and copied for each test (#1341). Invariant: each test starts
 * from the same repository state its own build would make, and no test sees another's changes.
 * The copy holds the same refs and objects, so the attempt ids and refs a seed returns name the
 * same records in every copy; a test that alters its copy cannot reach the seed or another copy.
 */
const SEEDED = new WarpWriteSeed(seeded);
const SETTLED = new WarpWriteSeed(settledWithRecord);
const UNSETTLED = new WarpWriteSeed(unsettled);

afterAll(async () => {
  await Promise.all([SEEDED.dispose(), SETTLED.dispose(), UNSETTLED.dispose()]);
});

/** Rewrites the saved record, as a corrupt or altered ref would. */
function rewrite(path: string, ref: string, fields: { readonly [field: string]: CodecValue }): void {
  const stored = codec.decode(execFileSync('git', ['cat-file', 'blob', git(path, ['rev-parse', ref])], { cwd: path }));
  if (stored === null || typeof stored !== 'object') {
    throw new Error('The journal did not encode a record');
  }
  const written = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: codec.encode({ ...stored, ...fields }) });
  git(path, ['update-ref', ref, written.toString().trim()]);
}

async function asked(warp: Warp, ref: string) {
  return await warp.as('alice').reconcile(ref.split('/').at(-1) ?? '').then(
    (receipt) => ({
      receipt: receipt?.constructor.name ?? null,
      races: receipt !== null && 'outcome' in receipt ? receipt.outcome.races.map(({ writers }) => [...writers]) : null,
    }),
    (error: Error) => ({ error: error instanceof WarpError ? error.code : error.message }),
  );
}

/** What an indeterminate answer reports: its requirement, the publication it names, and whether it carries races. */
function verified(receipt: WriteReceipt | null) {
  return receipt instanceof IndeterminateWriteReceipt
    ? { receipt: receipt.constructor.name, requirement: receipt.requirement, commit: receipt.publication?.toString() ?? null, races: 'outcome' in receipt }
    : { receipt: receipt?.constructor.name ?? null };
}

async function verifiedAsk(warp: Warp, ref: string) {
  return await warp.as('alice').reconcile(ref.split('/').at(-1) ?? '').then(
    verified,
    (error: Error) => ({ error: error instanceof WarpError ? error.code : error.message }),
  );
}

const MISMATCH = { error: 'E_WRITE_CORE_MISMATCH' };
const UNANSWERED = { receipt: null, races: null };
const INDETERMINATE = { receipt: IndeterminateWriteReceipt.name, races: null };

/** Where builds of `main` before #1078 saved the attempt that now lives at `ref`. This build never reads it. */
function formerRef(ref: string): string {
  return ref.replace('refs/warp-local/', 'refs/warp/');
}

/** The operator's two commands from the sync topic: point the new ref at the record, then delete the old ref. */
function moved(path: string, from: string, to: string): void {
  git(path, ['update-ref', to, from]);
  git(path, ['update-ref', '-d', from]);
}

function refsAt(path: string, ref: string): string[] {
  const listed = git(path, ['for-each-ref', '--format=%(refname)', ref]);
  return listed === '' ? [] : listed.split('\n');
}

describe('recovery of a write whose settlement custody may hold', () => {
  it('control: refuses an altered record when custody can be read, and keeps it', async () => {
    const { path, seeded: ref } = await SETTLED.copy();
    rewrite(path, ref, { races: MALLORY });

    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({}) }), ref)).toEqual(MISMATCH);
    expect(attemptRefs(path)).toEqual([ref]);
  });

  it('keeps an altered record through a sweep that cannot read the settlement', async () => {
    const { path, seeded: ref } = await SETTLED.copy();
    rewrite(path, ref, { races: MALLORY });

    let settlementReads = 0;
    await openSwept(path, { clock, wrapCustody: custodyAnswering({ settlement: () => { settlementReads += 1; return unavailable(); } }) });

    // The sweep judged this record: it asked custody for the settlement. A sweep that skipped or dropped the record would also keep it.
    expect(settlementReads).toBeGreaterThan(0);
    expect(attemptRefs(path)).toEqual([ref]);
  });

  it.each([
    ['custody conflicts', {}],
    ['settle is indeterminate', { settle: unavailable }],
  ])('answers indeterminate for an altered record whose settlement cannot be read when %s', async (_, answers) => {
    const { path, seeded: ref } = await SETTLED.copy();
    rewrite(path, ref, { races: MALLORY, reported: true });

    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({ settlement: unavailable, ...answers }) }), ref)).toEqual(INDETERMINATE);
    expect(attemptRefs(path)).toEqual([ref]);
    expect(await asked(await open(path, { clock }), ref)).toEqual(MISMATCH);
  });

  it('names the commit the chain verifies, with no races, for an altered record whose settlement cannot be read (#1074)', async () => {
    const { path, seeded: ref } = await SETTLED.copy();
    rewrite(path, ref, { races: MALLORY, reported: true });

    const answer = await (await open(path, { clock, wrapCustody: custodyAnswering({ settlement: unavailable }) })).as('alice').reconcile(ref.split('/').at(-1) ?? '');

    const receipt = narrowed(answer, IndeterminateWriteReceipt);
    expect(receipt.publication?.toString()).toBe(git(path, ['rev-parse', buildWriterRef(GRAPH, 'alice')]));
    expect('outcome' in receipt).toBe(false);
    expect(await asked(await open(path, { clock }), ref)).toEqual(MISMATCH);
  });

  it('honest control: an unaltered record waits for a readable settlement, then is retained', async () => {
    const { path, seeded: ref } = await SETTLED.copy();
    rewrite(path, ref, { reported: true });

    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({ settlement: unavailable }) }), ref)).toEqual(INDETERMINATE);
    expect(attemptRefs(path)).toEqual([ref]);
    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({}) }), ref)).toEqual({ receipt: 'RetainedWriteReceipt', races: [['bob']] });
    expect(attemptRefs(path)).toEqual([]);
  });
});

describe('recovery of a write custody reports not settled', () => {
  it('answers indeterminate when settle reports a conflict, and keeps the record', async () => {
    const { path, seeded: ref } = await UNSETTLED.copy();
    const conflict = (): CustodyRefused => new CustodyRefused('settlement-mismatch');

    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({ settle: conflict }) }), ref)).toEqual(INDETERMINATE);
    expect(attemptRefs(path)).toEqual([ref]);
    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({}) }), ref)).toEqual({ receipt: 'RetainedWriteReceipt', races: [['bob']] });
  });

  it('answers a write whose settle reports a conflict as indeterminate with its verified commit, keeps its record and finalizes nothing; once custody accepts the settle, a later reconcile retains it (#1074 review F-27(1))', async () => {
    const { path } = await SEEDED.copy();
    const conflict = (): CustodyRefused => new CustodyRefused('settlement-mismatch');
    const ledger = git(path, ['rev-parse', buildWriteOutcomesRef(GRAPH)]);

    const receipt = await raced(await open(path, { clock, wrapCustody: custodyAnswering({ settle: conflict }) }));

    // The settle answer alone cannot establish a conflict, so the write's own races are never reported final.
    expect(receipt).toBeInstanceOf(IndeterminateWriteReceipt);
    const commit = git(path, ['rev-parse', buildWriterRef(GRAPH, 'alice')]);
    expect(receipt instanceof IndeterminateWriteReceipt ? [receipt.requirement, receipt.publication?.toString() ?? null] : null).toEqual(['retention-unavailable', commit]);
    const [ref = ''] = attemptRefs(path);
    expect(attemptRefs(path)).toEqual([ref]);
    // Nothing was finalized, and the pending record keeps the verified commit for a later ask.
    expect(git(path, ['rev-parse', buildWriteOutcomesRef(GRAPH)])).toBe(ledger);
    expect(codec.decode(execFileSync('git', ['cat-file', 'blob', git(path, ['rev-parse', ref])], { cwd: path }))).toMatchObject({ commit });
    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({ settle: conflict }) }), ref)).toEqual(INDETERMINATE);
    expect(attemptRefs(path)).toEqual([ref]);
    expect(await asked(await open(path, { clock, wrapCustody: custodyAnswering({}) }), ref)).toEqual({ receipt: 'RetainedWriteReceipt', races: [['bob']] });
  });

  it('answers every ask after a real settlement conflict with the same indeterminate receipt and its verified commit, and keeps the record (#1074 review F-45)', async () => {
    const { path } = await SEEDED.copy();
    const ledger = git(path, ['rev-parse', buildWriteOutcomesRef(GRAPH)]);

    // Custody really holds another writer's core for this attempt, so the write's own settle conflicts.
    const receipt = await raced(await open(path, { clock, wrapCustody: (custody) => new RivalSettlementCustody(custody, 'mallory') }));
    const commit = git(path, ['rev-parse', buildWriterRef(GRAPH, 'alice')]);
    const [ref = ''] = attemptRefs(path);
    const expected = { receipt: IndeterminateWriteReceipt.name, requirement: 'retention-unavailable', commit, races: false };

    expect(verified(receipt)).toEqual(expected);
    const warp = await open(path, { clock });
    expect(await verifiedAsk(warp, ref)).toEqual(expected);
    expect(await verifiedAsk(warp, ref)).toEqual(expected);
    // A reopened Warp sweeps the record first, and neither the sweep nor the ask finalizes or drops it.
    expect(await verifiedAsk(await openSwept(path, { clock }), ref)).toEqual(expected);
    expect(attemptRefs(path)).toEqual([ref]);
    expect(git(path, ['rev-parse', buildWriteOutcomesRef(GRAPH)])).toBe(ledger);
  });

  it('answers a final unretained outcome too large to retain, finalizes it within the 5 MiB record limit, and answers the same again', async () => {
    const { path, seeded: ref } = await UNSETTLED.copy();
    // Over custody's 4 MiB page, so custody can never hold it, and within the 5 MiB a finalized record may hold (review F-3).
    rewrite(path, ref, { occurrences: [[0, 'x'.repeat(4_600_000)]] });
    const attempt = ref.split('/').at(-1) ?? '';

    const answer = await (await open(path, { clock })).as('alice').reconcile(attempt);
    const again = await (await open(path, { clock })).as('alice').reconcile(attempt);

    expect(answer instanceof UnretainedWriteReceipt ? [answer.retention, answer.attempt] : answer).toEqual(['evidence-too-large', null]);
    expect(again).toEqual(answer);
    // The second ask was answered from the ledger, once the chain and custody established the outcome (review F-11).
    expect(attemptRefs(path)).toEqual([]);
  });
});

/**
 * #1078 moved attempt records from `refs/warp/<graph>/write-attempts/` to `refs/warp-local/`.
 * Only pre-release builds of `main` wrote the old prefix. Decided: this build does not read it,
 * and the documented remedy is to move the ref. Oracle: the operator note in `docs/topics/sync.md`.
 */
describe('a record under the refs/warp/ prefix that pre-release builds wrote', () => {
  it('answers null to its owner while the record stays, then answers once the ref is moved', async () => {
    const { path, seeded: ref } = await UNSETTLED.copy();
    const former = formerRef(ref);
    moved(path, ref, former);

    expect(await asked(await open(path, { clock }), ref)).toEqual(UNANSWERED);
    expect(refsAt(path, former)).toEqual([former]);

    moved(path, former, ref);
    expect(await asked(await open(path, { clock }), ref)).toEqual({ receipt: 'RetainedWriteReceipt', races: [['bob']] });
    expect(attemptRefs(path)).toEqual([]);
  });

  it('is passed over by a sweep, which finishes it once the ref is moved', async () => {
    const { path, seeded: ref } = await SETTLED.copy();
    const former = formerRef(ref);
    moved(path, ref, former);

    await openSwept(path, { clock });
    expect(refsAt(path, former)).toEqual([former]);

    moved(path, former, ref);
    await openSwept(path, { clock });
    expect(attemptRefs(path)).toEqual([]);
  });

  it('gets no layout refusal for a layout-1 record until the ref is moved', async () => {
    const { path, seeded: ref } = await UNSETTLED.copy();
    const former = formerRef(ref);
    moved(path, ref, former);
    rewrite(path, former, { version: 1 });

    expect(await asked(await open(path, { clock }), ref)).toEqual(UNANSWERED);

    moved(path, former, ref);
    expect(await asked(await open(path, { clock }), ref)).toEqual({ error: 'E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED' });
    expect(attemptRefs(path)).toEqual([ref]);
  });
});
