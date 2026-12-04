import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import WriteOutcomeEvidenceMismatchError from '../../../src/domain/errors/WriteOutcomeEvidenceMismatchError.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import { buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import ObservationCustodyCborCodec from '../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import WriteAttemptRecordCodec from '../../../src/infrastructure/adapters/WriteAttemptRecordCodec.ts';
import WriteOutcomeLedgerEntry from '../../../src/infrastructure/adapters/WriteOutcomeLedgerEntry.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import { GRAPH, disposeWarpFixtures, git, open, repository, retained, tip } from '../../helpers/WarpWriteFixture.ts';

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

/** Rewrites the ledger's only entry so that it holds `outcome` for the same attempt and sequence. */
function tamper(path: string, outcomeOf: (finalized: FinalizedWriteAttempt) => FinalWriteOutcome): void {
  const { bucket, oid, name } = onlyEntry(path);
  const finalized = records.decode(execFileSync('git', ['cat-file', 'blob', oid], { cwd: path }));
  if (!(finalized instanceof FinalizedWriteAttempt)) {
    throw new Error('expected a finalized outcome');
  }
  const bytes = records.encodeFinalized(new FinalizedWriteAttempt({ record: finalized.record, sequence: finalized.sequence, outcome: outcomeOf(finalized) }));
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
  retained(await (await open(path, { clock })).as('alice').execute(intent.node.add({ subject: 'first' })));
  const earlier = tip(path, 'alice') ?? '';
  git(path, ['update-ref', '-d', LEDGER]);
  const receipt = retained(await (await open(path, { clock })).as('alice').execute(intent.node.add({ subject: 'second' })));
  return { attempt: receipt.coordinate.toString().split(':')[2] ?? '', earlier };
}

describe('an altered outcome ledger entry is refused (#1074 review F-11)', () => {
  it('answers the untouched entry as retained', async () => {
    const path = await repository();
    const { attempt } = await retainedWrite(path);

    expect(retained(await (await open(path, { clock })).as('alice').reconcile(attempt)).coordinate.toString()).toContain(attempt);
  });

  it.each([
    ['commit', 'commit', (finalized: FinalizedWriteAttempt, earlier: string): FinalWriteOutcome => new RetainedWriteOutcome({ commit: earlier, coordinate: retainedOf(finalized).coordinate })],
    ['variant: retained to unretained', 'outcome', (finalized: FinalizedWriteAttempt): FinalWriteOutcome => new UnretainedWriteOutcome({ commit: retainedOf(finalized).commit, retention: 'evidence-too-large' })],
    ['cause: retained to a settlement conflict', 'outcome', (finalized: FinalizedWriteAttempt): FinalWriteOutcome => new UnretainedWriteOutcome({ commit: retainedOf(finalized).commit, retention: 'settlement-conflict' })],
    ['variant: retained to unpublished', 'outcome', (): FinalWriteOutcome => new UnpublishedWriteOutcome('stale-predecessor')],
  ])('refuses an entry whose %s was altered', async (_label, claim, alter) => {
    const path = await repository();
    const { attempt, earlier } = await retainedWrite(path);
    tamper(path, (finalized) => alter(finalized, earlier));

    const warp = await open(path, { clock });
    const refused = await refusalOf(warp.as('alice').reconcile(attempt));

    expect(refused).toBeInstanceOf(WriteOutcomeEvidenceMismatchError);
    expect(refused).toMatchObject({ attempt, claim });
    expect(await refusalOf(warp.as('alice').reconcile(attempt))).toMatchObject({ attempt, claim });
  });
});
