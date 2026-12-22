import { describe, expect, it } from 'vitest';

import scriptedGraphPersistence from '../../helpers/scriptedGraphPersistence.ts';

const PREFIX = 'refs/warp/events/writers/';
const ALICE = `${PREFIX}alice`;
const BOB = `${PREFIX}bob`;

describe('scriptedGraphPersistence', () => {
  it('answers the reads of an open on an empty repository', async () => {
    const persistence = scriptedGraphPersistence();

    await expect(persistence.listRefs(PREFIX)).resolves.toEqual([]);
    await expect(persistence.readTree('tree')).resolves.toEqual({});
    await expect(persistence.logNodes({ ref: ALICE })).resolves.toBe('');
    await expect(persistence.countNodes(ALICE)).resolves.toBe(0);
    await expect(persistence.nodeExists('sha')).resolves.toBe(true);
    await expect(persistence.getCommitTree('sha')).resolves.toBe(persistence.emptyTree);
    await expect(persistence.configGet('key')).resolves.toBeNull();
    await expect(persistence.ping()).resolves.toEqual({ ok: true, latencyMs: 1 });
  });

  it('answers an empty commit log stream', async () => {
    const persistence = scriptedGraphPersistence();

    const stream = await persistence.logNodesStream({ ref: ALICE });

    await expect(stream.collect()).resolves.toEqual([]);
  });

  it('answers the ref listing from the scripted listRefs and readRef', async () => {
    const persistence = scriptedGraphPersistence();
    persistence.listRefs.mockResolvedValue([ALICE, BOB]);
    persistence.readRef.mockImplementation(async (ref: string) => (ref === ALICE ? 'sha-alice' : null));

    expect([...await persistence.readRefTargets(PREFIX)]).toEqual([[ALICE, 'sha-alice']]);
    expect(persistence.listRefs).toHaveBeenCalledExactlyOnceWith(PREFIX);
  });

  it('swaps a ref whose scripted read answers the expected id, and then reads the new id', async () => {
    const persistence = scriptedGraphPersistence();
    persistence.readRef.mockResolvedValue('sha-old');

    await persistence.compareAndSwapRef(ALICE, 'sha-new', 'sha-old');

    await expect(persistence.readRef(ALICE)).resolves.toBe('sha-new');
  });

  it('refuses a swap whose expected id is not what the scripted read answers, and keeps the scripted read', async () => {
    const persistence = scriptedGraphPersistence();
    persistence.readRef.mockResolvedValue('sha-current');

    await expect(persistence.compareAndSwapRef(ALICE, 'sha-new', 'sha-stale')).rejects.toThrow(`CAS mismatch for ${ALICE}`);
    await expect(persistence.readRef(ALICE)).resolves.toBe('sha-current');
  });
});
