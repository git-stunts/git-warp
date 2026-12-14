import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import RecoveryBudgetError, {
  E_RECOVERY_BUDGET_EXHAUSTED,
} from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../../../../src/domain/services/cone/ConeWriterPatches.ts';
import MeteredConePatchFeed from '../../../../../../src/domain/services/cone/recovery/MeteredConePatchFeed.ts';
import RecoveryBudgetTracker, {
  validateRecoveryBudgetLimits,
} from '../../../../../../src/domain/services/cone/recovery/RecoveryBudgetTracker.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import { EventId } from '../../../../../../src/domain/utils/EventId.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';

describe('RecoveryBudgetError, RecoveryBudgetTracker, and MeteredConePatchFeed', () => {
  it('freezes RecoveryBudgetError usage and limits and exposes E_RECOVERY_BUDGET_EXHAUSTED', () => {
    const usage = { patchDecodes: 2, resurrectionReads: 1, totalPatchReads: 3 };
    const limits = { maxPatchDecodes: 1, maxResurrectionReads: 2, maxTotalPatchReads: 3 };
    const error = new RecoveryBudgetError(usage, limits);

    expect(error.code).toBe(E_RECOVERY_BUDGET_EXHAUSTED);
    expect(Object.isFrozen(error)).toBe(true);
    expect(Object.isFrozen(error.usage)).toBe(true);
    expect(Object.isFrozen(error.limits)).toBe(true);
    expect(error.usage).toEqual(usage);
    expect(error.limits).toEqual(limits);
  });

  it('validates recovery budget limits and enforces per-dimension and cumulative tracker thresholds', () => {
    expect(validateRecoveryBudgetLimits({})).toEqual({});
    expect(validateRecoveryBudgetLimits({
      maxPatchDecodes: 0,
      maxResurrectionReads: 2,
      maxTotalPatchReads: 5,
    })).toEqual({
      maxPatchDecodes: 0,
      maxResurrectionReads: 2,
      maxTotalPatchReads: 5,
    });

    for (const invalid of [
      { maxPatchDecodes: -1 },
      { maxResurrectionReads: 1.5 },
      { maxTotalPatchReads: Number.NaN },
      { maxTotalPatchReads: Number.POSITIVE_INFINITY },
    ]) {
      expect(() => validateRecoveryBudgetLimits(invalid)).toThrow(ConeRecordError);
    }

    const tracker = new RecoveryBudgetTracker();
    expect(tracker.snapshot()).toEqual({ patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0 });
    expect(() => tracker.chargeDecodes(-1, {})).toThrow(ConeRecordError);

    tracker.chargeDecodes(2, { maxPatchDecodes: 2, maxTotalPatchReads: 4 });
    tracker.chargeResurrection({ maxResurrectionReads: 1, maxTotalPatchReads: 4 });
    expect(tracker.snapshot()).toEqual({ patchDecodes: 2, resurrectionReads: 1, totalPatchReads: 3 });

    expect(() => tracker.chargeDecodes(1, { maxPatchDecodes: 2 })).toThrow(RecoveryBudgetError);
    expect(() => tracker.chargeResurrection({ maxResurrectionReads: 1 })).toThrow(RecoveryBudgetError);

    const totalTracker = new RecoveryBudgetTracker();
    totalTracker.chargeDecodes(2, { maxTotalPatchReads: 3 });
    totalTracker.chargeResurrection({ maxTotalPatchReads: 3 });
    expect(() => totalTracker.chargeResurrection({ maxTotalPatchReads: 3 })).toThrow(RecoveryBudgetError);
  });

  it('meters writerTips, patchesAfter, and patchAt across single and shared cumulative trackers', async () => {
    const inner = new MemoryConeFeed(LANE);
    const a1 = inner.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const a2 = inner.append('alice', [new NodeAdd('n2', new Dot('alice', 2))]);
    const b1 = inner.append('bob', [new NodeAdd('n3', new Dot('bob', 1))]);

    const metered = new MeteredConePatchFeed(inner, { maxPatchDecodes: 3, maxResurrectionReads: 1, maxTotalPatchReads: 4 });
    expect(Object.isFrozen(metered)).toBe(true);
    expect(await metered.writerTips(LANE)).toEqual(new Map([['alice', a2.sha], ['bob', b1.sha]]));
    expect(metered.usage()).toEqual({ patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0 });

    const range = await metered.patchesAfter(LANE, 'alice', { fromSha: null, toSha: a2.sha });
    expect(range).toBeInstanceOf(ConeWriterPatches);
    expect(metered.usage()).toEqual({ patchDecodes: 2, resurrectionReads: 0, totalPatchReads: 2 });

    // Diverged writer range charges zero decodes.
    inner.diverged.add('bob');
    const diverged = await metered.patchesAfter(LANE, 'bob', { fromSha: null, toSha: b1.sha });
    expect(diverged).toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(metered.usage()).toEqual({ patchDecodes: 2, resurrectionReads: 0, totalPatchReads: 2 });
    inner.diverged.delete('bob');

    // Resurrection read charges before hitting inner.patchAt.
    const event = new EventId(1, 'alice', a1.sha, 0);
    const recovered = await metered.patchAt(LANE, event);
    expect(recovered).not.toBeInstanceOf(ConeRecoveryObstruction);
    expect(metered.usage()).toEqual({ patchDecodes: 2, resurrectionReads: 1, totalPatchReads: 3 });

    await expect(metered.patchAt(LANE, event)).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 2, resurrectionReads: 2, totalPatchReads: 4 },
    });

    // Shared tracker enforces cumulative limits across two metered feeds.
    const shared = new RecoveryBudgetTracker();
    const step1 = new MeteredConePatchFeed(inner, { maxTotalPatchReads: 3, tracker: shared });
    const step2 = new MeteredConePatchFeed(inner, { maxTotalPatchReads: 3, tracker: shared });
    await step1.patchesAfter(LANE, 'alice', { fromSha: null, toSha: a2.sha });
    await step2.patchesAfter(LANE, 'bob', { fromSha: null, toSha: b1.sha });
    expect(shared.snapshot()).toEqual({ patchDecodes: 3, resurrectionReads: 0, totalPatchReads: 3 });
    await expect(step2.patchAt(LANE, event)).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });

    // Runtime instanceof guards for inner feed and tracker.
    // @ts-expect-error runtime guard for non-ConePatchFeedPort
    expect(() => new MeteredConePatchFeed({}, {})).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-RecoveryBudgetTracker
    expect(() => new MeteredConePatchFeed(inner, { tracker: {} })).toThrow(ConeRecordError);
  });

  it('pre-charges per decode in patchesAfter, halts before decoding past budget, charges failing reads, and forwards onBeforeDecode', async () => {
    const inner = new MemoryConeFeed(LANE);
    const a1 = inner.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const a2 = inner.append('alice', [new NodeAdd('n2', new Dot('alice', 2))]);
    const a3 = inner.append('alice', [new NodeAdd('n3', new Dot('alice', 3))]);

    // 1a. Bounded fromSha !== null: maxPatchDecodes: 1 over 2 pending patches decodes #1 and halts before #2 via onBeforeDecode.
    let beforeDecodeCalls = 0;
    const metered = new MeteredConePatchFeed(inner, { maxPatchDecodes: 1 });
    await expect(metered.patchesAfter(LANE, 'alice', {
      fromSha: a1.sha,
      toSha: a3.sha,
      onBeforeDecode: () => { beforeDecodeCalls += 1; },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 2, resurrectionReads: 0, totalPatchReads: 2 },
    });
    expect(beforeDecodeCalls).toBe(2);

    // 1b. Unbounded fromSha === null: maxPatchDecodes: 1 aborts at commit K+1 during traversal before any decode runs.
    let nullTraversed = 0;
    let nullDecoded = 0;
    const nullMetered = new MeteredConePatchFeed(inner, { maxPatchDecodes: 1 });
    await expect(nullMetered.patchesAfter(LANE, 'alice', {
      fromSha: null,
      toSha: a3.sha,
      onBeforeTraverse: () => { nullTraversed += 1; },
      onBeforeDecode: () => { nullDecoded += 1; },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 2, resurrectionReads: 0, totalPatchReads: 2 },
    });
    expect(nullTraversed).toBe(2);
    expect(nullDecoded).toBe(0);

    // 2. An already-exhausted tracker halts before decoding patch #1 (0 patches decoded).
    const exhaustedTracker = new RecoveryBudgetTracker();
    exhaustedTracker.chargeDecodes(1, { maxPatchDecodes: 1 });
    let decodedWhenExhausted = 0;
    const exhaustedFeed = new MeteredConePatchFeed(inner, { maxPatchDecodes: 1, tracker: exhaustedTracker });
    await expect(exhaustedFeed.patchesAfter(LANE, 'alice', {
      fromSha: a1.sha,
      toSha: a2.sha,
      onBeforeDecode: () => { decodedWhenExhausted += 1; },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 2, resurrectionReads: 0, totalPatchReads: 2 },
    });
    expect(decodedWhenExhausted).toBe(1);

    // 3. R-32: maxAncestryWalkEntries validates non-negative integers and bounds verifyAncestry before retaining history even at maxPatchDecodes: 0.
    expect(validateRecoveryBudgetLimits({ maxAncestryWalkEntries: 0 })).toEqual({ maxAncestryWalkEntries: 0 });
    expect(() => validateRecoveryBudgetLimits({ maxAncestryWalkEntries: -1 })).toThrow(ConeRecordError);
    const ancTracker = new RecoveryBudgetTracker();
    ancTracker.chargeAncestryWalk(1, {});
    expect(ancTracker.snapshot()).toEqual({ patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0, ancestryWalkEntries: 1 });
    ancTracker.assertCanDecode(0, {});

    let ancTraversed = 0;
    const boundedAncestry = new MeteredConePatchFeed(inner, { maxPatchDecodes: 0, maxAncestryWalkEntries: 1 });
    await expect(boundedAncestry.verifyAncestry(LANE, 'alice', {
      fromSha: a1.sha,
      toSha: a3.sha,
      onBeforeTraverse: () => { ancTraversed += 1; },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0, ancestryWalkEntries: 2 },
      limits: { maxPatchDecodes: 0, maxAncestryWalkEntries: 1 },
    });
    expect(ancTraversed).toBe(2);
    expect(await new MeteredConePatchFeed(inner, { maxPatchDecodes: 0, maxAncestryWalkEntries: 2 })
      .verifyAncestry(LANE, 'alice', { fromSha: a1.sha, toSha: a3.sha })).toBeNull();

    // 4. R-33 (BP-F-3): patchesAfter with fromSha !== null halts at maxAncestryWalkEntries + 1 before decoding, while small diverged ranges return ConeWriterDivergedObstruction.
    let boundedTraversed = 0;
    let boundedDecoded = 0;
    const boundedPatches = new MeteredConePatchFeed(inner, { maxAncestryWalkEntries: 1 });
    await expect(boundedPatches.patchesAfter(LANE, 'alice', {
      fromSha: a1.sha,
      toSha: a3.sha,
      onBeforeTraverse: () => { boundedTraversed += 1; },
      onBeforeDecode: () => { boundedDecoded += 1; },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0, ancestryWalkEntries: 2 },
      limits: { maxAncestryWalkEntries: 1 },
    });
    expect(boundedTraversed).toBe(2);
    expect(boundedDecoded).toBe(0);

    inner.diverged.add('alice');
    expect(await new MeteredConePatchFeed(inner, { maxPatchDecodes: 0, maxAncestryWalkEntries: 5 })
      .patchesAfter(LANE, 'alice', { fromSha: a1.sha, toSha: a3.sha })).toBeInstanceOf(ConeWriterDivergedObstruction);
    inner.diverged.delete('alice');
  });
});
