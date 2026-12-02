import { describe, expect, it } from 'vitest';

import { inspectReceipt } from '../../../diagnostics.ts';
import { openWarp } from '../../../src/application/openWarp.ts';
import { createApiRuntimeContext } from '../../../src/application/ReceiptProvenanceRegistry.ts';
import { intent } from '../../../src/domain/api/IntentBuilders.ts';
import ReadReceipt from '../../../src/domain/api/ReadReceipt.ts';
import { reading } from '../../../src/domain/api/ReadingBuilders.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import MemoryStorage from '../../helpers/MemoryStorage.ts';
import { createBoundedReadBasis } from '../../helpers/BoundedReadBasis.ts';

/** A read receipt that no runtime issued, so it has no bound provenance. */
function unissuedReadReceipt(): ReadReceipt {
  return new ReadReceipt({
    timeline: 'events',
    writer: 'agent-1',
    reading: reading.property({ subject: 'user:alice', key: 'role' }),
    outcome: 'obstructed',
    reason: 'manual-receipt',
  });
}

/** A read receipt that the internal timeline read issued, with its checkpoint identity. */
async function issuedReadReceipt(storage: MemoryStorage): Promise<ReadReceipt> {
  const warp = await openWarp({ storage, writer: 'agent-1' });
  const timeline = await warp.timeline('events');
  await timeline.write(intent.node.add({ subject: 'user:alice' }));
  await createBoundedReadBasis(storage, timeline.name);
  await timeline.write(intent.property.set({ subject: 'user:alice', key: 'role', value: 'admin' }));
  return (await timeline.read(reading.property({ subject: 'user:alice', key: 'role' }))).receipt;
}

describe('receipt diagnostics', () => {
  it('uses collision-safe typed framing for opaque identity inputs', async () => {
    const context = createApiRuntimeContext(MemoryStorage.create(), new NodeCryptoAdapter());
    const ids = await Promise.all([
      context.createOpaqueId('evidence', ['ab', 'c']),
      context.createOpaqueId('evidence', ['a', 'bc']),
      context.createOpaqueId('evidence', [1]),
      context.createOpaqueId('evidence', ['1']),
    ]);

    expect(new Set(ids).size).toBe(ids.length);
    await expect(context.createOpaqueId('evidence', ['ab', 'c'])).resolves.toBe(ids[0]);
  });

  it('reserves recovery nonces across contexts sharing one storage', () => {
    const storage = MemoryStorage.create();
    const first = createApiRuntimeContext(storage, new NodeCryptoAdapter());
    const reopened = createApiRuntimeContext(storage, new NodeCryptoAdapter());

    const firstNonce = first.reserveRecoveryNonce();
    const reopenedNonce = reopened.reserveRecoveryNonce();

    expect(firstNonce).toMatch(/:1$/);
    expect(reopenedNonce).toMatch(/:2$/);
    expect(reopenedNonce).not.toBe(firstNonce);
  });

  it('recovers full bounded-read provenance without exposing it on evidence', async () => {
    const receipt = await issuedReadReceipt(MemoryStorage.create());

    const inspection = inspectReceipt(receipt);

    expect(receipt.outcome).toBe('accepted');
    expect(receipt.evidence).not.toHaveProperty('checkpointSha');
    expect(inspection).toMatchObject({ operation: 'read', lane: 'events', writer: 'agent-1', evidence: 'present' });
    expect(inspection.substrate.operation).toBe('read');
    expect(inspection.substrate.identity?.checkpointSha).toBeTruthy();
    expect(inspection.objectIds).toContain(inspection.substrate.identity?.checkpointSha);
  });

  it('refuses a write receipt, which has no supported inspection in v21 (#1251)', async () => {
    const warp = await openWarp({ storage: MemoryStorage.create(), writer: 'agent-1' });
    const timeline = await warp.timeline('events');
    const receipt = await timeline.write(intent.node.add({ subject: 'user:alice' }));

    expect(() => inspectReceipt(receipt as never)).toThrow(expect.objectContaining({ code: 'E_RECEIPT_INSPECTION_UNSUPPORTED' }));
  });

  it('refuses a join receipt, which has no supported inspection in v21 (#1251)', async () => {
    const warp = await openWarp({ storage: MemoryStorage.create(), writer: 'agent-1' });
    const timeline = await warp.timeline('events');
    await timeline.write(intent.node.add({ subject: 'user:alice' }));
    const draft = await timeline.draft('try-admin-role');
    await draft.write(intent.property.set({ subject: 'user:alice', key: 'role', value: 'admin' }));
    const preview = await timeline.previewJoin(draft);

    expect(() => inspectReceipt(preview.receipt as never)).toThrow(expect.objectContaining({ code: 'E_RECEIPT_INSPECTION_UNSUPPORTED' }));
  });

  it('keeps Receipt provenance available after storage closes', async () => {
    const storage = MemoryStorage.create();
    const receipt = await issuedReadReceipt(storage);

    await storage.close();

    expect(inspectReceipt(receipt)).toMatchObject({ operation: 'read', lane: 'events', writer: 'agent-1' });
  });

  it('returns frozen diagnostic projections', async () => {
    const inspection = inspectReceipt(await issuedReadReceipt(MemoryStorage.create()));

    expect(Object.isFrozen(inspection)).toBe(true);
    expect(Object.isFrozen(inspection.objectIds)).toBe(true);
    expect(Object.isFrozen(inspection.substrate)).toBe(true);
  });

  it('refuses a plain-object copy of an issued read receipt as unsupported', async () => {
    const receipt = await issuedReadReceipt(MemoryStorage.create());

    expect(() => inspectReceipt({ ...receipt } as never)).toThrow(expect.objectContaining({ code: 'E_RECEIPT_INSPECTION_UNSUPPORTED' }));
  });

  it('rejects receipts that were not issued by a Runtime', () => {
    expect(() => inspectReceipt(unissuedReadReceipt())).toThrow('Receipt was not issued by a Runtime');
  });

  it('binds raw receipt provenance exactly once', () => {
    const context = createApiRuntimeContext(MemoryStorage.create(), new NodeCryptoAdapter());
    const receipt = unissuedReadReceipt();
    const provenance = { operation: 'read' as const, identity: undefined };

    context.bindReceipt(receipt, provenance);

    expect(inspectReceipt(receipt)).toMatchObject({ operation: 'read', evidence: 'absent', objectIds: [] });
    expect(() => context.bindReceipt(receipt, provenance)).toThrow('Receipt provenance is already bound');
  });
});
