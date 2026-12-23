import { describe, expect, it, vi } from 'vitest';

import listedRefTargets from '../../helpers/listedRefTargets.ts';
import { createMockPersistence } from '../../helpers/mockPorts.ts';
import { createWarpGraphMockPersistence } from '../../helpers/WarpGraphMockPersistence.ts';
import { createPatchBuilderMockPersistence } from '../domain/services/PatchBuilderTestHarness.ts';

const PREFIX = 'refs/warp/events/writers/';
const ALICE = `${PREFIX}alice`;
const BOB = `${PREFIX}bob`;
const CAROL = `${PREFIX}carol`;

/** A ref double scripted the way hand-built test doubles are: a listing and one read for each ref. */
function scriptedRefs(targets: ReadonlyMap<string, string | null | undefined>) {
  return {
    listRefs: vi.fn(async (_prefix: string): Promise<string[]> => [...targets.keys()]),
    readRef: vi.fn(async (ref: string): Promise<string | null | undefined> => targets.get(ref)),
  };
}

describe('listedRefTargets', () => {
  it('answers each listed ref with the target that readRef answers for it', async () => {
    const refs = scriptedRefs(new Map([[ALICE, 'sha-alice'], [BOB, 'sha-bob']]));

    const targets = await listedRefTargets(refs, PREFIX);

    expect([...targets]).toEqual([[ALICE, 'sha-alice'], [BOB, 'sha-bob']]);
    expect(refs.listRefs).toHaveBeenCalledExactlyOnceWith(PREFIX);
  });

  it('leaves out a ref whose read answers null or undefined', async () => {
    const refs = scriptedRefs(new Map([[ALICE, null], [BOB, 'sha-bob'], [CAROL, undefined]]));

    const targets = await listedRefTargets(refs, PREFIX);

    expect([...targets]).toEqual([[BOB, 'sha-bob']]);
  });

  it('stops at maxEntries, and reads no ref when the bound is zero', async () => {
    const refs = scriptedRefs(new Map([[ALICE, 'sha-alice'], [BOB, 'sha-bob']]));

    const one = await listedRefTargets(refs, PREFIX, { maxEntries: 1 });
    expect([...one]).toEqual([[ALICE, 'sha-alice']]);
    expect(refs.readRef).toHaveBeenCalledExactlyOnceWith(ALICE);

    refs.readRef.mockClear();
    const none = await listedRefTargets(refs, PREFIX, { maxEntries: 0 });
    expect(none.size).toBe(0);
    expect(refs.readRef).not.toHaveBeenCalled();
  });
});

describe('persistence doubles that answer readRefTargets from their own listRefs and readRef', () => {
  it('createMockPersistence', async () => {
    const persistence = createMockPersistence();
    persistence.listRefs.mockResolvedValue([ALICE, BOB]);
    persistence.readRef.mockImplementation(async (ref) => (ref === ALICE ? 'sha-alice' : null));

    expect([...await persistence.readRefTargets(PREFIX)]).toEqual([[ALICE, 'sha-alice']]);
    expect([...await persistence.readRefTargets(PREFIX, { maxEntries: 0 })]).toEqual([]);
  });

  it('createWarpGraphMockPersistence', async () => {
    const persistence = createWarpGraphMockPersistence();
    persistence.listRefs.mockResolvedValue([ALICE, BOB]);
    await persistence.updateRef(BOB, 'sha-bob');

    expect([...await persistence.readRefTargets(PREFIX)]).toEqual([[BOB, 'sha-bob']]);
    expect([...await persistence.readRefTargets(PREFIX, { maxEntries: 0 })]).toEqual([]);
  });

  it('createPatchBuilderMockPersistence', async () => {
    const persistence = createPatchBuilderMockPersistence();
    persistence.listRefs.mockResolvedValue([ALICE, BOB]);
    persistence.readRef.mockImplementation(async (ref) => (ref === ALICE ? 'sha-alice' : null));

    expect([...await persistence.readRefTargets(PREFIX)]).toEqual([[ALICE, 'sha-alice']]);
    expect([...await persistence.readRefTargets(PREFIX, { maxEntries: 0 })]).toEqual([]);
  });
});
