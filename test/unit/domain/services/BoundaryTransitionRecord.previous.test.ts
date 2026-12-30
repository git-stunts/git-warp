/** #1334: a boundary transition record holds and signs the previous-version link of each property set. */
import { describe, expect, it } from 'vitest';
import { createBTR, replayBTR, verifyBTR } from '../../../../src/application/provenance/BtrOperations.ts';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import ProvenancePayload from '../../../../src/domain/services/provenance/ProvenancePayload.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import EdgePropSet from '../../../../src/domain/types/ops/EdgePropSet.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import PropSet from '../../../../src/domain/types/ops/PropSet.ts';
import PropertyClear from '../../../../src/domain/types/ops/PropertyClear.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import BtrCodecAdapter from '../../../../src/infrastructure/adapters/BtrCodecAdapter.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import stateCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';

const crypto = new NodeCryptoAdapter();
const btrCodec = new BtrCodecAdapter();
const EVENT = new EventId(1, 'w1', 'a'.repeat(40), 0);
const OTHER = new EventId(2, 'w1', 'b'.repeat(40), 0);
const EDGE = { from: 'a', to: 'b', label: 'l' };

type WireOperation = { previous?: Array<{ lamport: number }> };
type WireRecord = { P: Array<{ patch: { ops: WireOperation[] } }> };

function writesOf(previous?: readonly EventId[]) {
  return [
    new PropSet({ node: 'n', key: 'wire', value: 1, previous }),
    new NodePropSet({ node: 'n', key: 'node', value: 1, previous }),
    new EdgePropSet({ ...EDGE, key: 'edge', value: 1, previous }),
    new PropertyClear({ node: 'n', key: 'cleared', previous }),
  ];
}

async function recordOf(ops: readonly PatchOp[]) {
  const patch = new Patch({ schema: 3, writer: 'w1', lamport: 3, context: {}, ops });
  return await createBTR(WarpState.empty(), new ProvenancePayload([new PatchEntry({ sha: 'c'.repeat(40), patch })]), {
    key: 'k', crypto, timestamp: '2026-12-30T12:00:00.000Z', btrCodec, stateCodec,
  });
}

/** Decodes `bytes` after `change` altered its operations on the wire. */
function forged(bytes: Uint8Array, change: (op: WireOperation) => void) {
  const wire = stateCodec.decode<WireRecord>(bytes);
  wire.P.forEach((entry) => { entry.patch.ops.forEach(change); });
  const decoded = btrCodec.decodeRecord(stateCodec.encode(wire));
  if (decoded.kind !== 'decoded_boundary_transition_record') { throw new Error(decoded.reason); }
  return decoded.record;
}

describe('boundary transition records with previous-version links', () => {
  it('keeps each link in a round trip, verifies it and replays it', async () => {
    const decoded = forged(btrCodec.encodeRecord(await recordOf(writesOf([OTHER, EVENT]))), () => undefined);
    expect(decoded.P[0]?.patch.ops.map((op) => ('previous' in op ? op.previous : null))).toEqual([[EVENT, OTHER], [EVENT, OTHER], [EVENT, OTHER], [EVENT, OTHER]]);
    expect(await verifyBTR(decoded, 'k', { crypto, btrCodec, stateCodec })).toMatchObject({ valid: true });
    expect(await replayBTR(decoded, { crypto, stateCodec })).toMatchObject({ h_out: decoded.h_out });
  });

  it('refuses a record whose link was changed, removed or added on the wire', async () => {
    const linked = btrCodec.encodeRecord(await recordOf(writesOf([EVENT])));
    const bare = btrCodec.encodeRecord(await recordOf(writesOf()));
    const records = [
      forged(linked, (op) => { op.previous = [{ ...OTHER }]; }),
      forged(linked, (op) => { delete op.previous; }),
      forged(linked, (op) => { op.previous = []; }),
      forged(bare, (op) => { op.previous = []; }),
    ];
    for (const record of records) {
      expect(await verifyBTR(record, 'k', { crypto, btrCodec, stateCodec })).toMatchObject({ valid: false });
    }
  });

  it('refuses a record in which only the link of a clear was changed on the wire', async () => {
    const linked = btrCodec.encodeRecord(await recordOf([new PropertyClear({ node: 'n', key: 'k', previous: [EVENT] })]));
    for (const change of [(op: WireOperation) => { delete op.previous; }, (op: WireOperation) => { op.previous = []; }]) {
      expect(await verifyBTR(forged(linked, change), 'k', { crypto, btrCodec, stateCodec })).toMatchObject({ valid: false });
    }
  });

  it('writes an operation without a link as before, so its signature does not change', async () => {
    const record = await recordOf(writesOf());
    const wire = stateCodec.decode<WireRecord>(btrCodec.encodeRecord(record));
    expect(wire.P[0]?.patch.ops).toEqual([
      { type: 'PropSet', node: 'n', key: 'wire', value: 1 },
      { type: 'NodePropSet', node: 'n', key: 'node', value: 1 },
      { type: 'EdgePropSet', ...EDGE, key: 'edge', value: 1 },
      { type: 'PropertyClear', node: 'n', key: 'cleared' },
    ]);
    expect(wire.P[0]?.patch.ops.map((op) => 'previous' in op)).toEqual([false, false, false, false]);
  });
});
