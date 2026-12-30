/**
 * #1643, #1313: the replays of a runtime host after #821 opens the production
 * gate. The gate module is replaced for this file only (a `vi.mock` holds for
 * one test file), so `ReferenceAdmissionPolicy.CURRENT` is open here. A host
 * with a closed policy keeps it in each replay and in each host that it
 * opens; a replay that used the production policy would admit the attach.
 */

import { assert, describe, expect, it, vi } from 'vitest';
import GitWarpBraidHologram from '../../../../src/domain/continuum/GitWarpBraidHologram.ts';
import GitWarpBraidHologramMember from '../../../../src/domain/continuum/GitWarpBraidHologramMember.ts';
import GitWarpSuffixTransformHologram from '../../../../src/domain/continuum/GitWarpSuffixTransformHologram.ts';
import GitWarpTickHologram from '../../../../src/domain/continuum/GitWarpTickHologram.ts';
import OwnedReferenceActivation from '../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import { applyWithReceipt } from '../../../../src/domain/services/JoinReducer.ts';
import { PatchBuilder } from '../../../../src/domain/services/PatchBuilder.ts';
import ProvenancePayload from '../../../../src/domain/services/provenance/ProvenancePayload.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { Writer } from '../../../../src/domain/warp/Writer.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import { createPatchBuilder } from '../services/PatchBuilderTestHarness.ts';
import { node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';
import {
  DERIVED_HOSTS, HOST_REPLAYS, HOST_WRITES, openHost, ownedHistory, queueTwoIntents, storedRefs, tick, writableHost,
} from './hostAdmissionHarness.ts';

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

describe('a write through a host with a closed policy, while the production gate is open', () => {
  for (const [name, write] of Object.entries(HOST_WRITES)) {
    it(`${name} refuses an owned attach before it stores anything`, async () => {
      const { host, persistence } = await writableHost(CLOSED_ADMISSION);
      const before = await storedRefs(persistence);
      await expect(write(host)).rejects.toMatchObject(ADMISSION_CLOSED);
      expect(await storedRefs(persistence)).toEqual(before);
      expect(await host.getNodes()).toEqual(['user:alice']);
    });
  }

  it('a tick publishes no intent when an open host queued one with an owned attach', async () => {
    const { host, persistence } = await writableHost();
    await queueTwoIntents(host);
    const before = await storedRefs(persistence);
    await expect(tick(await openHost(persistence, CLOSED_ADMISSION))).rejects.toMatchObject(ADMISSION_CLOSED);
    expect(await storedRefs(persistence)).toEqual(before);
    expect(await tick(await openHost(persistence))).toBe(1);
  });
});

describe('an absent policy, while the production gate is open', () => {
  it('resolves to a closed policy, not to the production policy', () => {
    expect(ReferenceAdmissionPolicy.CURRENT.isOpen).toBe(true);
    expect(ReferenceAdmissionPolicy.orClosed(undefined).isOpen).toBe(false);
    expect(ReferenceAdmissionPolicy.orClosed(OPEN_ADMISSION)).toBe(OPEN_ADMISSION);
  });

  it('refuses with a reason that names the missing policy, not the retention gate', () => {
    const base = seeded(['user:alice']);
    const attach = written(writer('bob', base).attachReference(node('user:alice'), SLOT_NAME, owned('team/child')));
    const reasonOf = (policy: ReferenceAdmissionPolicy): string[] => [
      policy.patchObstruction(attach.patch, attach.sha)?.describe() ?? '',
      policy.stateObstruction(applyWithReceipt(base.clone(), attach.patch, attach.sha, OPEN_ADMISSION).state.references)?.describe() ?? '',
      policy.markObstruction('checkpoint x')?.describe() ?? '',
    ];
    for (const reason of reasonOf(ReferenceAdmissionPolicy.orClosed(undefined))) {
      expect(reason).toMatch(/admission is closed because the caller gave no admission policy$/);
    }
    for (const reason of reasonOf(CLOSED_ADMISSION)) {
      expect(reason).toMatch(/admission is closed until referenced manifests are retained \(#821\)$/);
    }
  });

  it('gives a patch builder and a Writer a closed gate, with the same reason', async () => {
    const { host } = await writableHost();
    const refused = { ...ADMISSION_CLOSED, message: 'Owned graph reference admission is closed because the caller gave no admission policy' };
    const attach = (builder: PatchBuilder): PatchBuilder => builder.addNode('user:bob').attachReference(node('user:bob'), SLOT_NAME, owned('team/child'));
    expect(() => attach(createPatchBuilder())).toThrow(expect.objectContaining(refused));
    const journal = host._patchJournal;
    assert(journal !== null && journal !== undefined);
    const session = await new Writer({
      persistence: host._persistence, graphName: host._graphName, writerId: 'lone', versionVector: host._versionVector,
      getCurrentState: () => null, patchJournal: journal, commitMessageCodec: host._commitMessageCodec,
    }).beginPatch();
    const builder: unknown = Reflect.get(session, '_builder');
    assert(builder instanceof PatchBuilder);
    expect(() => attach(builder)).toThrow(expect.objectContaining(refused));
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
