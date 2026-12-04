import { describe, expect, it } from 'vitest';
import { createBTR, replayBTR } from '../../../../src/application/provenance/BtrOperations.ts';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import ProvenancePayload from '../../../../src/domain/services/provenance/ProvenancePayload.ts';
import BtrCodecAdapter from '../../../../src/infrastructure/adapters/BtrCodecAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { node, seeded, SLOT_NAME, writer } from '../graph/reference/referenceAttachHarness.ts';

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
    const btr = await createBTR(base, payload, { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec, stateCodec: defaultCodec });
    expect(btr.P.map((entry) => entry.patch.ops.map((op) => op.type))).toEqual([['ReferenceAttach', 'ReferenceAttach']]);
    const { h_out } = await replayBTR(btr, { crypto, stateCodec: defaultCodec });
    expect(h_out).toBe(btr.h_out);
  });

  it('refuses to hash the state without an injected state codec', async () => {
    await expect(createBTR(seeded(['user:alice']), ProvenancePayload.identity(), { key: 'k', crypto, timestamp: TIMESTAMP, btrCodec }))
      .rejects.toThrow(/requires an injected CodecPort/);
  });
});
