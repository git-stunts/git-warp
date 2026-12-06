import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { IndeterminateWriteReceipt, RetainedWriteReceipt, UnretainedWriteReceipt, type WriteReceipt } from '../../../index.ts';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import type CodecValue from '../../../src/domain/types/codec/CodecValue.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import WriteOutcomeEvidenceMismatchError from '../../../src/domain/errors/WriteOutcomeEvidenceMismatchError.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteRace from '../../../src/domain/api/WriteRace.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import ObservationCustodyCborCodec from '../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import WriteAttemptRecordCodec from '../../../src/infrastructure/adapters/WriteAttemptRecordCodec.ts';
import WriteOutcomeLedgerEntry from '../../../src/infrastructure/adapters/WriteOutcomeLedgerEntry.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import { GRAPH, attemptRefs, disposeWarpFixtures, git, open, retained, tip } from '../../helpers/WarpWriteFixture.ts';
import WarpWriteSeed from '../../helpers/WarpWriteSeed.ts';
import WriteRecoveryCustody from '../../helpers/WriteRecoveryCustody.ts';
import type { WarpCompositionOverrideOptions } from '../../../testing.ts';

/**
 * #1074 review F-11, over real Git and git-cas custody: an outcome ledger entry altered after a
 * retained write finalized is refused, never answered, because custody contradicts it.
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const clock = (): number => 1_000_000;
const LEDGER = buildWriteOutcomesRef(GRAPH);
const records = new WriteAttemptRecordCodec({ codec, custodyCodec: new ObservationCustodyCborCodec(codec) });

/** The ledger's only bucket and its only entry, as `git ls-tree` names them. */
function onlyEntry(path: string): { readonly bucket: string; readonly oid: string; readonly name: string } {
  const bucket = git(path, ['ls-tree', LEDGER]).split('\n').map((line) => line.split('\t')).find(([, name]) => name !== 'layout.1')?.[1] ?? '';
  const [mode = '', name = ''] = git(path, ['ls-tree', `${LEDGER}:${bucket}`]).split('\t');
  return { bucket, oid: mode.split(' ')[2] ?? '', name };
}

/** Rewrites the ledger's only entry so that it holds `outcome`, and the record `recordOf` gives, for the same attempt and sequence. */
function tamper(
  path: string,
  outcomeOf: (finalized: FinalizedWriteAttempt) => FinalWriteOutcome,
  recordOf: (record: WriteAttemptRecord) => WriteAttemptRecord = (record) => record,
): void {
  const { bucket, oid, name } = onlyEntry(path);
  const finalized = records.decode(execFileSync('git', ['cat-file', 'blob', oid], { cwd: path }));
  if (!(finalized instanceof FinalizedWriteAttempt)) {
    throw new Error('expected a finalized outcome');
  }
  const bytes = records.encodeFinalized(new FinalizedWriteAttempt({ record: recordOf(finalized.record), sequence: finalized.sequence, outcome: outcomeOf(finalized) }));
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: bytes, encoding: 'utf8' }).trim();
  const entry = WriteOutcomeLedgerEntry.named(name, oid);
  const renamed = new WriteOutcomeLedgerEntry({ ...entry, bytes: bytes.length, oid: blob });
  const bucketTree = execFileSync('git', ['mktree'], { cwd: path, input: `100644 blob ${blob}\t${renamed.name}\n`, encoding: 'utf8' }).trim();
  const layout = git(path, ['rev-parse', `${LEDGER}:layout.1`]);
  const root = execFileSync('git', ['mktree'], { cwd: path, input: `100644 blob ${layout}\tlayout.1\n040000 tree ${bucketTree}\t${bucket}\n`, encoding: 'utf8' }).trim();
  git(path, ['update-ref', LEDGER, root]);
}

/** The retained outcome of the attempt the ledger holds. */
function retainedOf(finalized: FinalizedWriteAttempt): RetainedWriteOutcome {
  if (!(finalized.outcome instanceof RetainedWriteOutcome)) {
    throw new Error('expected a retained outcome');
  }
  return finalized.outcome;
}

async function refusalOf(answer: Promise<unknown>): Promise<unknown> {
  return await answer.then(() => null, (error: unknown) => error);
}

/** A retained write after a first one, so the writer's chain holds another real commit. */
async function retainedWrite(path: string): Promise<{ readonly attempt: string; readonly earlier: string }> {
  retained(await executedOnce(path, { clock }, 'first'));
  const earlier = tip(path, 'alice') ?? '';
  git(path, ['update-ref', '-d', LEDGER]);
  const receipt = retained(await executedOnce(path, { clock }, 'second'));
  return { attempt: receipt.coordinate.toString().split(':')[2] ?? '', earlier };
}

/** Alice adds `subject` through a Warp that is closed again before this returns, so a seed copies a closed repository. */
async function executedOnce(path: string, overrides: WarpCompositionOverrideOptions, subject: string): Promise<WriteReceipt> {
  const warp = await open(path, overrides);
  try {
    return await warp.as('alice').execute(intent.node.add({ subject }));
  } finally {
    await warp.close();
  }
}

/*
 * Immutable seeds, each built once and copied for each test (#1341). Invariant: each test starts
 * from the same repository state its own build would make, and no test sees another's changes.
 * The copy holds the same refs, ledger and custody objects, so the attempt ids and commits a seed
 * returns name the same records in every copy.
 */
const RETAINED = new WarpWriteSeed(retainedWrite);
const REPORTED = new WarpWriteSeed(reportedWrite);

afterAll(async () => {
  await Promise.all([RETAINED.dispose(), REPORTED.dispose()]);
});

describe('an altered outcome ledger entry is refused (#1074 review F-11)', () => {
  it('answers the untouched entry as retained', async () => {
    const { path, seeded: { attempt } } = await RETAINED.copy();

    expect(retained(await (await open(path, { clock })).as('alice').reconcile(attempt)).coordinate.toString()).toContain(attempt);
  });

  it.each([
    ['commit', 'commit', (finalized: FinalizedWriteAttempt, earlier: string): FinalWriteOutcome => new RetainedWriteOutcome({ commit: earlier, coordinate: retainedOf(finalized).coordinate })],
    ['variant: retained to unretained', 'outcome', (finalized: FinalizedWriteAttempt): FinalWriteOutcome => new UnretainedWriteOutcome({ commit: retainedOf(finalized).commit, retention: 'evidence-too-large' })],
    ['cause: retained to a settlement conflict', 'outcome', (finalized: FinalizedWriteAttempt): FinalWriteOutcome => new UnretainedWriteOutcome({ commit: retainedOf(finalized).commit, retention: 'settlement-conflict' })],
    ['variant: retained to unpublished', 'outcome', (): FinalWriteOutcome => new UnpublishedWriteOutcome('stale-predecessor')],
  ])('refuses an entry whose %s was altered', async (_label, claim, alter) => {
    const { path, seeded: { attempt, earlier } } = await RETAINED.copy();
    tamper(path, (finalized) => alter(finalized, earlier));

    const warp = await open(path, { clock });
    const refused = await refusalOf(warp.as('alice').reconcile(attempt));

    expect(refused).toBeInstanceOf(WriteOutcomeEvidenceMismatchError);
    expect(refused).toMatchObject({ attempt, claim });
    expect(await refusalOf(warp.as('alice').reconcile(attempt))).toMatchObject({ attempt, claim });
  });
});

/** A race the attacker chose, which the write never had. */
const CHOSEN_RACE = new WriteRace({ kind: 'register', subject: 'doc', key: 'title', writers: ['mallory'], overflow: 0, causality: 'observed' });

/** The finalized record with races the attacker chose, so it no longer rebuilds custody's core, and its outcome changed to a settlement conflict. */
function chosenConflict(path: string): void {
  tamper(path, (finalized) => new UnretainedWriteOutcome({ commit: retainedOf(finalized).commit, retention: 'settlement-conflict' }), (record) => new WriteAttemptRecord({
    preparation: record.preparation, admission: 'plural', races: [CHOSEN_RACE], occurrences: record.occurrences, savedAt: record.savedAt,
  }));
}

describe('a ledger entry altered to a settlement conflict with races it chose (#1074 review F-27(1))', () => {
  it('is never answered as a final receipt with those races: it stays indeterminate, naming the chain-verified commit, after reopening', async () => {
    const { path, seeded: { attempt } } = await RETAINED.copy();
    const commit = tip(path, 'alice');
    chosenConflict(path);

    const first = await (await open(path, { clock })).as('alice').reconcile(attempt);
    const again = await (await open(path, { clock })).as('alice').reconcile(attempt);

    expect(first).not.toBeInstanceOf(UnretainedWriteReceipt);
    expect(first).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(first instanceof IndeterminateWriteReceipt ? [first.requirement, first.publication?.toString() ?? null, 'outcome' in first] : null).toEqual(['retention-unavailable', commit, false]);
    expect(again).toEqual(first);
  });
});

const unavailable = (): CustodyIndeterminate => new CustodyIndeterminate(new Error('store went away'));
const settleUnacknowledged = (custody: ObservationCustodyPort): ObservationCustodyPort => new WriteRecoveryCustody(custody, { settle: unavailable });

/** Rewrites fields of the pending record that `ref` names, as an alteration on disk would. */
function rewritePending(path: string, ref: string, fields: { readonly [field: string]: CodecValue }): void {
  const stored = codec.decode(execFileSync('git', ['cat-file', 'blob', git(path, ['rev-parse', ref])], { cwd: path }));
  if (stored === null || typeof stored !== 'object') {
    throw new Error('The journal did not encode a record');
  }
  const written = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: path, input: codec.encode({ ...stored, ...fields }) });
  git(path, ['update-ref', ref, written.toString().trim()]);
}

/** The receipt's class and the commit it names, or the class of its refusal. */
async function answerOf(path: string, attempt: string): Promise<string> {
  const named = (receipt: WriteReceipt | null): string => {
    if (receipt instanceof RetainedWriteReceipt || receipt instanceof UnretainedWriteReceipt || receipt instanceof IndeterminateWriteReceipt) {
      return `${receipt.constructor.name}:${receipt.publication?.toString() ?? 'none'}`;
    }
    return receipt === null ? 'null' : receipt.constructor.name;
  };
  return await (await open(path, { clock })).as('alice').reconcile(attempt).then(named, (error: unknown) => `rejected:${error instanceof Error ? error.constructor.name : 'unknown'}`);
}

/** A second write whose settle custody never acknowledged: its receipt names the attempt, and its record is marked reported with the real commit. */
async function reportedWrite(path: string): Promise<{ readonly attempt: string; readonly earlier: string; readonly real: string; readonly ref: string }> {
  retained(await executedOnce(path, { clock }, 'first'));
  const earlier = tip(path, 'alice') ?? '';
  const receipt = await executedOnce(path, { clock, wrapCustody: settleUnacknowledged }, 'second');
  if (!(receipt instanceof UnretainedWriteReceipt) || receipt.attempt === null) {
    throw new Error(`expected a repeatable unretained receipt, got ${receipt.constructor.name}`);
  }
  const [ref = ''] = attemptRefs(path);
  return { attempt: receipt.attempt, earlier, real: receipt.publication.toString(), ref };
}

describe('a pending record whose commit was altered is never settled with it (#1074 review F-25)', () => {
  it('control: an unaltered reported record reconciles to the real commit', async () => {
    const { path, seeded: { attempt, real } } = await REPORTED.copy();

    expect(await answerOf(path, attempt)).toBe(`RetainedWriteReceipt:${real}`);
  });

  it.each([
    // The chain contradicts the earlier commit, so the answer names the commit the chain shows instead.
    ['an earlier commit of the same writer', (earlier: string): string => earlier, (real: string): string => real],
    // A commit Git cannot read verifies nothing, so the answer names none.
    ['a commit the repository does not hold', (): string => 'f'.repeat(40), (): string => 'none'],
  ])('answers indeterminate, never settling, on every ask and after reopening, for a record naming %s', async (_label, altered, named) => {
    const { path, seeded: { attempt, earlier, real, ref } } = await REPORTED.copy();
    rewritePending(path, ref, { commit: altered(earlier) });

    expect(await answerOf(path, attempt)).toBe(`IndeterminateWriteReceipt:${named(real)}`);
    expect(await answerOf(path, attempt)).toBe(`IndeterminateWriteReceipt:${named(real)}`);
    expect(attemptRefs(path)).toEqual([ref]);
    // Custody was not settled with the altered commit: once the record names the real one again, it settles and retains that.
    rewritePending(path, ref, { commit: real });
    expect(await answerOf(path, attempt)).toBe(`RetainedWriteReceipt:${real}`);
  });
});
