import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import AcquisitionAndExtensionGuard, {
  DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES,
  DEFAULT_MAX_REF_ENTRIES_SCANNED,
  MAX_REF_ENTRIES_SCANNED,
} from '../../../../../../src/domain/services/cone/recovery/AcquisitionAndExtensionGuard.ts';
import { CONE_INGEST_ATTEMPTS } from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import { MAX_REF_LISTING_ENTRIES } from '../../../../../../src/domain/services/cone/RefListingLimit.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

describe('AcquisitionAndExtensionGuard', () => {
  it('uses finite defaults, tracks attempts/ref-scans cumulatively, and never resets across retries', async () => {
    const guard = new AcquisitionAndExtensionGuard({
      maxAttempts: 2,
      maxRefEntriesScanned: 5,
      maxBaseHistoryWalkEntries: 3,
      maxPatchDecodes: 2,
      maxTotalPatchReads: 2,
    });
    expect(Object.isFrozen(guard)).toBe(true);
    expect(guard.maxAttempts).toBe(2);
    expect(guard.maxRefEntriesScanned).toBe(5);
    expect(guard.maxBaseHistoryWalkEntries).toBe(3);
    expect(guard.snapshot()).toEqual({
      attempts: 0,
      refEntriesScanned: 0,
      baseHistoryWalkEntries: 0,
      patchDecodes: 0,
      resurrectionReads: 0,
      totalPatchReads: 0,
    });

    expect(guard.remainingRefScanAllowance()).toBe(5);
    expect(guard.beginAttempt()).toBe(true);
    guard.chargeRefScan(2);
    expect(guard.remainingRefScanAllowance()).toBe(3);
    guard.chargeBaseHistoryWalk(2);
    expect(guard.beginAttempt()).toBe(true);
    guard.chargeRefScan(3);
    expect(guard.remainingRefScanAllowance()).toBe(0);
    guard.chargeBaseHistoryWalk(1);
    expect(guard.beginAttempt()).toBe(false);
    expect(guard.snapshot()).toMatchObject({ attempts: 2, refEntriesScanned: 5, baseHistoryWalkEntries: 3 });

    // Ref-scan and base-history-walk ceilings throw RecoveryBudgetError carrying exact usage and limits.
    expect(() => guard.chargeRefScan(1)).toThrowError(expect.objectContaining({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: expect.objectContaining({ refEntriesScanned: 6 }),
      limits: expect.objectContaining({ maxRefEntriesScanned: 5 }),
    }));
    expect(guard.remainingRefScanAllowance()).toBe(0);
    expect(() => guard.chargeBaseHistoryWalk(1)).toThrowError(expect.objectContaining({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: expect.objectContaining({ baseHistoryWalkEntries: 4 }),
      limits: expect.objectContaining({ maxBaseHistoryWalkEntries: 3 }),
    }));

    // Shared tracker via meterFeed and recoveryBudgetOptions enforces cumulative decodes across steps.
    const feed = new MemoryConeFeed('events');
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const b1 = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const c1 = feed.append('carol', [new NodeAdd('n3', new Dot('carol', 1))]);
    const meteredA = guard.meterFeed(feed);
    const meteredB = guard.meterFeed(feed);
    await meteredA.patchesAfter('events', 'alice', { fromSha: null, toSha: a1.sha });
    await meteredB.patchesAfter('events', 'bob', { fromSha: null, toSha: b1.sha });
    expect(guard.snapshot()).toMatchObject({ patchDecodes: 2, totalPatchReads: 2 });
    await expect(meteredB.patchesAfter('events', 'carol', { fromSha: null, toSha: c1.sha }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
  });

  it('applies default limits when constructed with no options and validates invalid bounds', () => {
    const defaults = new AcquisitionAndExtensionGuard();
    expect(defaults.maxAttempts).toBe(CONE_INGEST_ATTEMPTS);
    expect(defaults.maxRefEntriesScanned).toBe(DEFAULT_MAX_REF_ENTRIES_SCANNED);
    expect(defaults.maxBaseHistoryWalkEntries).toBe(DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES);

    for (const invalid of [
      { maxAttempts: 0 },
      { maxAttempts: -1 },
      { maxAttempts: 1.5 },
      { maxAttempts: CONE_INGEST_ATTEMPTS + 1 },
      { maxRefEntriesScanned: -1 },
      { maxRefEntriesScanned: Number.NaN },
      { maxBaseHistoryWalkEntries: -1 },
      { maxPatchDecodes: -1 },
    ]) {
      expect(() => new AcquisitionAndExtensionGuard(invalid)).toThrow(ConeRecordError);
    }
    expect(() => defaults.chargeRefScan(-1)).toThrow(ConeRecordError);
    expect(() => defaults.chargeBaseHistoryWalk(-1)).toThrow(ConeRecordError);
  });
});

describe('AcquisitionAndExtensionGuard ref-scan ceiling (#1500)', () => {
  it('accepts a ref-scan bound whose +1 sentinel fits the ref listing cap', () => {
    for (const bound of [0, 10_000, MAX_REF_LISTING_ENTRIES - 1]) {
      const guard = new AcquisitionAndExtensionGuard({ maxRefEntriesScanned: bound });
      expect(guard.maxRefEntriesScanned).toBe(bound);
      expect(guard.remainingRefScanAllowance() + 1).toBeLessThanOrEqual(MAX_REF_LISTING_ENTRIES);
    }
  });

  it('refuses a ref-scan bound whose +1 sentinel exceeds the ref listing cap', () => {
    for (const bound of [MAX_REF_LISTING_ENTRIES, Number.MAX_SAFE_INTEGER]) {
      expect(() => new AcquisitionAndExtensionGuard({ maxRefEntriesScanned: bound })).toThrow(ConeRecordError);
    }
  });

  it('names the field, the refused value and the ceiling in the refusal', () => {
    expect(MAX_REF_ENTRIES_SCANNED).toBe(2_147_483_646);
    expect(() => new AcquisitionAndExtensionGuard({ maxRefEntriesScanned: MAX_REF_LISTING_ENTRIES })).toThrow(
      expect.objectContaining({
        context: { field: 'maxRefEntriesScanned', value: MAX_REF_LISTING_ENTRIES, max: MAX_REF_ENTRIES_SCANNED },
      }),
    );
  });
});
