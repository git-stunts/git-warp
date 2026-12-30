/**
 * #1643, #1313: each replay of a runtime host, and each host that it opens,
 * runs under the owned-reference policy of that host. Here the production
 * gate is closed, as it is until #821, and the host has an open policy. A
 * replay that drops the policy refuses the history, so it fails this suite.
 */

import { describe, expect, it } from 'vitest';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { OPEN_ADMISSION } from '../graph/reference/referenceAttachHarness.ts';
import { DERIVED_HOSTS, HOST_REPLAYS, openHost, ownedHistory } from './hostAdmissionHarness.ts';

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
