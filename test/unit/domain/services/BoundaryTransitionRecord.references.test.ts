import { describe, expect, it } from 'vitest';
import { createBTR, replayBTR, verifyBTR } from '../../../../src/application/provenance/BtrOperations.ts';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import ProvenancePayload from '../../../../src/domain/services/provenance/ProvenancePayload.ts';
import BtrCodecAdapter from '../../../../src/infrastructure/adapters/BtrCodecAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';

const crypto = new NodeCryptoAdapter();
const btrCodec = new BtrCodecAdapter();
const TIMESTAMP = '2026-12-03T12:00:00.000Z';

describe('boundary transition records with graph references (#819)', () => {
  it('records owned and live attaches, and replays to the same output state', async () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base)
      .attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))
      .attachReference(node('user:alice'), 'mirror', live('team/live'))
      .build();
    const payload = new ProvenancePayload([new PatchEntry({ sha: 'c'.repeat(40), patch })]);
    const btr = await createBTR(base, payload, { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec, admission: OPEN_ADMISSION });
    expect(btr.P.map((entry) => entry.patch.ops.map((op) => op.type))).toEqual([['ReferenceAttach', 'ReferenceAttach']]);
    const { h_out } = await replayBTR(btr, { crypto, stateCodec: defaultCodec, admission: OPEN_ADMISSION });
    expect(h_out).toBe(btr.h_out);
  });

  it('refuses to create or replay a record with an owned attach while owned admission is closed (#819, F-8)', async () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base).attachReference(node('user:alice'), SLOT_NAME, owned('team/child')).build();
    const payload = new ProvenancePayload([new PatchEntry({ sha: 'c'.repeat(40), patch })]);
    const closed = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
    await expect(createBTR(base, payload, { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec })).rejects.toMatchObject(closed);
    const btr = await createBTR(base, payload, { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec, admission: OPEN_ADMISSION });
    await expect(replayBTR(btr, { crypto, stateCodec: defaultCodec })).rejects.toMatchObject(closed);
  });

  it('refuses to replay a record whose initial state holds an owned fact while owned admission is closed (#819, F-8)', async () => {
    const seed = seeded(['user:alice']);
    const owning = apply(seed, written(writer('carol', seed).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))));
    const btr = await createBTR(owning, ProvenancePayload.identity(), { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec, admission: OPEN_ADMISSION });
    await expect(replayBTR(btr, { crypto, stateCodec: defaultCodec })).rejects.toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
    await expect(replayBTR(btr, { crypto, stateCodec: defaultCodec, admission: OPEN_ADMISSION })).resolves.toMatchObject({ h_out: btr.h_out });
  });

  it('verifies the replay of an owned attach under the policy of the caller, and under the production policy when there is none (#1313)', async () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base).attachReference(node('user:alice'), SLOT_NAME, owned('team/child')).build();
    const payload = new ProvenancePayload([new PatchEntry({ sha: 'c'.repeat(40), patch })]);
    const btr = await createBTR(base, payload, { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec, admission: OPEN_ADMISSION });
    const options = { crypto, btrCodec, stateCodec: defaultCodec, verifyReplay: true };
    expect(await verifyBTR(btr, 'k', { ...options, admission: OPEN_ADMISSION })).toMatchObject({ valid: true });
    const refused = await verifyBTR(btr, 'k', options);
    expect(refused).toMatchObject({ valid: false });
    // The production gate is the reason, not a missing policy: a record has no host that could give one.
    expect(refused.reason).toContain('until referenced manifests are retained (#821)');
  });

  it('does not verify a replay without an injected state codec, and says why', async () => {
    const btr = await createBTR(seeded(['user:alice']), ProvenancePayload.identity(), { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec });
    const result = await verifyBTR(btr, 'k', { crypto, btrCodec, verifyReplay: true });
    expect(result).toMatchObject({ valid: false });
    expect(result.reason).toContain('requires an injected CodecPort');
  });

  it('refuses to hash the state without an injected state codec', async () => {
    await expect(createBTR(seeded(['user:alice']), ProvenancePayload.identity(), { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec }))
      .rejects.toThrow(/requires an injected CodecPort/);
  });
});
