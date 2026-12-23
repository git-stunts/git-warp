import { describe, expect, it } from 'vitest';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationCustodyIdentity from '../../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import ObservationCustodyPage from '../../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationCustodyRoots from '../../../src/domain/services/custody/ObservationCustodyRoots.ts';
import CountingObservationCustody from '../../helpers/CountingObservationCustody.ts';
import { SCRIPTED_DIGEST, ScriptedCustody } from '../../helpers/ScriptedObservationPorts.ts';

const IDENTITY = new ObservationCustodyIdentity(new ObservationAttemptId('a'.repeat(32)), SCRIPTED_DIGEST);
const PAGE = new ObservationCustodyPage(new Uint8Array([1]), new ObservationCustodyRoots([], []));

describe('CountingObservationCustody', () => {
  it('counts each ledger transition and returns what the wrapped custody returns', async () => {
    const inner = new ScriptedCustody();
    const counting = new CountingObservationCustody(inner);

    expect(await counting.reserve(IDENTITY)).toBe(inner.reserved);
    expect(await counting.prepare(IDENTITY, PAGE)).toBe(inner.prepared);
    expect(await counting.arm(IDENTITY)).toBe(inner.armed);
    expect(await counting.settle(IDENTITY, PAGE)).toBe(inner.settled);
    expect(await counting.cancel(IDENTITY)).toBe(inner.cancelled);
    expect(await counting.reconcile(IDENTITY)).toBe(inner.reconciled);

    expect(counting.transitions).toBe(6);
    expect(inner.pages).toEqual([PAGE, PAGE]);
  });

  it('passes reads through without counting them', async () => {
    const inner = new ScriptedCustody();
    inner.listed = [IDENTITY];
    const counting = new CountingObservationCustody(inner);
    const listed: Array<ObservationCustodyIdentity | CustodyIndeterminate> = [];

    expect(await counting.inspect(IDENTITY)).toBe(inner.inspected);
    for await (const item of counting.attempts('reserved')) {
      listed.push(item);
    }
    const evidence = await counting.readEvidence(IDENTITY, 'preparation');

    expect(listed).toEqual([IDENTITY]);
    expect(evidence).toBeInstanceOf(CustodyIndeterminate);
    expect(counting.transitions).toBe(0);
  });
});
