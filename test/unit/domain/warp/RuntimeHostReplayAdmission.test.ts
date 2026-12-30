/**
 * #1643, #1313: each replay of a runtime host, and each host that it opens,
 * runs under the owned-reference policy of that host. Here the production
 * gate is closed, as it is until #821, and the host has an open policy. A
 * replay that drops the policy refuses the history, so it fails this suite.
 */

import { describe, expect, it, vi } from 'vitest';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { OPEN_ADMISSION } from '../graph/reference/referenceAttachHarness.ts';
import {
  DERIVED_HOSTS, HOST_REPLAYS, HOST_WRITES, openHost, ownedHistory, queueTwoIntents, storedRefs, tick, writableHost,
} from './hostAdmissionHarness.ts';

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

describe('a host with an open policy, while the production gate is closed', () => {
  for (const [name, replay] of Object.entries(HOST_REPLAYS)) {
    it(`${name} admits an owned attach under the host policy, and refuses it under the default`, async () => {
      const history = await ownedHistory();
      expect(await replay(await openHost(history.persistence, OPEN_ADMISSION), history)).toBe(1);

      const other = await ownedHistory();
      await expect(replay(await openHost(other.persistence), other)).rejects.toMatchObject(ADMISSION_CLOSED);
    });
  }

  for (const [name, open] of Object.entries(DERIVED_HOSTS)) {
    it(`a ${name} has the policy of its host`, async () => {
      const history = await ownedHistory();
      const derived = await open(await openHost(history.persistence, OPEN_ADMISSION), history);
      expect(ReferenceAdmissionPolicy.CURRENT.isOpen).toBe(false);
      expect(derived._referenceAdmission).toBe(OPEN_ADMISSION);
    });
  }
});

describe('a write through a host with an open policy, while the production gate is closed', () => {
  for (const [name, write] of Object.entries(HOST_WRITES)) {
    it(`${name} stores an owned attach under the host policy, and refuses it under the default`, async () => {
      const { host, persistence } = await writableHost(OPEN_ADMISSION);
      const before = await storedRefs(persistence);
      await write(host);
      expect(await storedRefs(persistence)).not.toEqual(before);

      const other = await writableHost();
      const untouched = await storedRefs(other.persistence);
      await expect(write(other.host)).rejects.toMatchObject(ADMISSION_CLOSED);
      expect(await storedRefs(other.persistence)).toEqual(untouched);
    });
  }

  it('the cached state takes the published patch, so a read shows all of it', async () => {
    const { host } = await writableHost(OPEN_ADMISSION);
    await HOST_WRITES['host.patch']?.(host);
    expect((await host.getNodes()).sort()).toEqual(['user:alice', 'user:bob']);
    expect(host._cachedState?.references.facts().size).toBe(1);
  });

  it('a tick publishes a queued owned attach under the host policy', async () => {
    const { host } = await writableHost(OPEN_ADMISSION);
    await queueTwoIntents(host);
    expect(await tick(host)).toBe(1);
  });
});

describe('a cached state that cannot take a published patch (#1643)', () => {
  it('is stale, so a read does not answer without the patch', async () => {
    const { host } = await writableHost();
    const setMaterializedState = vi.spyOn(host, '_setMaterializedState').mockRejectedValueOnce(new WarpError('no room', 'E_TEST'));
    await host.patch((patch) => { patch.addNode('user:bob'); });
    expect(host._stateDirty).toBe(true);
    setMaterializedState.mockRestore();

    await expect(host.getNodes()).rejects.toMatchObject({ code: 'E_STALE_STATE' });
    await host.materialize();
    expect((await host.getNodes()).sort()).toEqual(['user:alice', 'user:bob']);
  });
});
