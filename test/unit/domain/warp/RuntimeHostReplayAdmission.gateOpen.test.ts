/**
 * #1643, #1313: the replays of a runtime host after #821 opens the production
 * gate. The gate module is replaced for this file only (a `vi.mock` holds for
 * one test file), so `ReferenceAdmissionPolicy.CURRENT` is open here. A host
 * with a closed policy keeps it in each replay and in each host that it
 * opens; a replay that used the production policy would admit the attach.
 */

import { describe, expect, it, vi } from 'vitest';
import GitWarpBraidHologram from '../../../../src/domain/continuum/GitWarpBraidHologram.ts';
import GitWarpBraidHologramMember from '../../../../src/domain/continuum/GitWarpBraidHologramMember.ts';
import GitWarpSuffixTransformHologram from '../../../../src/domain/continuum/GitWarpSuffixTransformHologram.ts';
import GitWarpTickHologram from '../../../../src/domain/continuum/GitWarpTickHologram.ts';
import OwnedReferenceActivation from '../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import { applyWithReceipt } from '../../../../src/domain/services/JoinReducer.ts';
import ProvenancePayload from '../../../../src/domain/services/provenance/ProvenancePayload.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import { node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';
import { DERIVED_HOSTS, HOST_REPLAYS, openHost, ownedHistory } from './hostAdmissionHarness.ts';

vi.mock('../../../../src/domain/graph/reference/OwnedReferenceActivation.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/domain/graph/reference/OwnedReferenceActivation.ts')>();
  // #821 sets the constant; the production gate is built from it when the module loads.
  Object.defineProperty(actual.default, 'CURRENT', { value: actual.default.forState({ open: true }) });
  return { ...actual, OWNED_REFERENCE_ADMISSION_OPEN: true };
});

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const CLOSED_ADMISSION = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: false }));

describe('a host with a closed policy, while the production gate is open', () => {
  for (const [name, replay] of Object.entries(HOST_REPLAYS)) {
    it(`${name} refuses an owned attach under the host policy, and admits it under the default`, async () => {
      const history = await ownedHistory();
      await expect(replay(await openHost(history.persistence, CLOSED_ADMISSION), history)).rejects.toMatchObject(ADMISSION_CLOSED);

      const other = await ownedHistory();
      expect(await replay(await openHost(other.persistence), other)).toBe(1);
    });
  }

  for (const [name, open] of Object.entries(DERIVED_HOSTS)) {
    it(`a ${name} has the policy of its host`, async () => {
      const history = await ownedHistory();
      const derived = await open(await openHost(history.persistence, CLOSED_ADMISSION), history);
      expect(derived._referenceAdmission).toBe(CLOSED_ADMISSION);
    });
  }
});

describe('an absent policy, while the production gate is open', () => {
  it('resolves to a closed policy, not to the production policy', () => {
    expect(ReferenceAdmissionPolicy.CURRENT.isOpen).toBe(true);
    expect(ReferenceAdmissionPolicy.orClosed(undefined).isOpen).toBe(false);
    expect(ReferenceAdmissionPolicy.orClosed(OPEN_ADMISSION)).toBe(OPEN_ADMISSION);
  });
});

describe('a hologram has no host, so it replays under the production policy', () => {
  const base = seeded(['user:alice']);
  const attach = written(writer('bob', base).attachReference(node('user:alice'), SLOT_NAME, owned('team/child')));
  const payload = new ProvenancePayload([attach]);

  it('tick', () => {
    const { receipt } = applyWithReceipt(base.clone(), attach.patch, attach.sha, OPEN_ADMISSION);
    const hologram = new GitWarpTickHologram({ patch: attach.patch, patchSha: attach.sha, receipt });
    expect(hologram.materializeFrom(base).references.facts().size).toBe(1);
  });

  it('suffix transform', () => {
    const hologram = new GitWarpSuffixTransformHologram({
      sourceFrontierRef: 'source', basisFrontierRef: 'basis', targetFrontierRef: 'target', transportLawId: 'law', proofRef: 'proof', payload,
    });
    expect(hologram.materializeFrom(base).references.facts().size).toBe(1);
  });

  it('braid', () => {
    const member = (strandId: string): GitWarpBraidHologramMember => new GitWarpBraidHologramMember({ strandId, payload });
    const hologram = new GitWarpBraidHologram({
      settlementId: 'settlement', lawId: 'law', projectionDigest: 'digest', proofRef: 'proof', members: [member('one'), member('two')],
    });
    expect(hologram.materializeFrom(base).references.facts().size).toBe(1);
  });
});
