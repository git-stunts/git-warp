import { afterEach, describe, expect, it } from 'vitest';
import CustodyRefused from '../../../src/domain/services/custody/CustodyRefused.ts';
import ObservationCustodyIdentity from '../../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import ObservationCustodyPage from '../../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationCustodyRoots from '../../../src/domain/services/custody/ObservationCustodyRoots.ts';
import { buildWriteAttemptRef, buildWriteOutcomesRef } from '../../../src/domain/utils/WriteAttemptRefLayout.ts';
import ObservationCustodyFixture, { FIXTURE_ATTEMPT, FIXTURE_DIGEST, git } from '../../helpers/ObservationCustodyFixture.ts';
import { ScriptedCustody } from '../../helpers/ScriptedObservationPorts.ts';
import WriteAttemptJournalCapture from '../../helpers/WriteAttemptJournalCapture.ts';

describe('WriteAttemptJournalCapture', () => {
  const repositories = new ObservationCustodyFixture();
  afterEach(async () => await repositories.dispose());

  it('captures the exact saved ref without hiding a refused settlement or changing its bytes', async () => {
    const path = await repositories.repository('sha1');
    const ref = buildWriteAttemptRef('g', FIXTURE_ATTEMPT.value);
    const oid = git(path, ['hash-object', '-w', '--stdin'], 'saved record');
    git(path, ['update-ref', ref, oid]);
    const inner = new ScriptedCustody();
    inner.settled = new CustodyRefused('contention');
    const capture = new WriteAttemptJournalCapture(inner, path, 'g');
    const page = new ObservationCustodyPage(Uint8Array.of(1), new ObservationCustodyRoots([], []));

    const outcome = await capture.settle(new ObservationCustodyIdentity(FIXTURE_ATTEMPT, FIXTURE_DIGEST), page);

    expect(outcome).toEqual(new CustodyRefused('contention'));
    expect(capture.records).toEqual(new Map([[ref, oid]]));
    expect(inner.pages).toEqual([page]);
    expect(git(path, ['cat-file', 'blob', oid])).toBe('saved record');
    expect(git(path, ['rev-parse', ref])).toBe(oid);
    expect(capture.ledger).toBe('');
  });

  it('restores the captured attempt ref and the outcome ledger as they stood before settlement', async () => {
    const path = await repositories.repository('sha1');
    const ref = buildWriteAttemptRef('g', FIXTURE_ATTEMPT.value);
    const ledger = buildWriteOutcomesRef('g');
    const oid = git(path, ['hash-object', '-w', '--stdin'], 'saved record');
    const before = git(path, ['hash-object', '-w', '--stdin'], 'ledger before');
    git(path, ['update-ref', ref, oid]);
    git(path, ['update-ref', ledger, before]);
    const capture = new WriteAttemptJournalCapture(new ScriptedCustody(), path, 'g');
    await capture.settle(new ObservationCustodyIdentity(FIXTURE_ATTEMPT, FIXTURE_DIGEST), new ObservationCustodyPage(Uint8Array.of(1), new ObservationCustodyRoots([], [])));
    git(path, ['update-ref', '-d', ref]);
    git(path, ['update-ref', ledger, oid]);

    capture.restore();

    expect([git(path, ['rev-parse', ref]), git(path, ['rev-parse', ledger])]).toEqual([oid, before]);
  });

  it('deletes an outcome ledger that a restore finds where nothing was captured', async () => {
    const path = await repositories.repository('sha1');
    const ledger = buildWriteOutcomesRef('g');
    git(path, ['update-ref', ledger, git(path, ['hash-object', '-w', '--stdin'], 'ledger since')]);
    const capture = new WriteAttemptJournalCapture(new ScriptedCustody(), path, 'g');

    capture.restore();

    expect([capture.ledger, git(path, ['for-each-ref', ledger])]).toEqual([null, '']);
  });
});
