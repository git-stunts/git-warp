import { describe, expect, it, vi } from 'vitest';

import TrustError from '../../../../src/domain/errors/TrustError.ts';
import { TrustRecord } from '../../../../src/domain/trust/TrustRecord.ts';
import { TrustRecordService } from '../../../../src/domain/trust/TrustRecordService.ts';
import { verifySignature } from '../../../../src/infrastructure/adapters/TrustCryptoAdapter.ts';
import { MockTrustChainPort } from '../../../helpers/MockTrustChainPort.ts';

/** Canonical base64 of `length` bytes. Append checks the form of a signature, not its cryptography. */
function signatureText(length: number): string {
  return Buffer.alloc(length, 7).toString('base64');
}

function record(recordId: string, prev: string | null = null): TrustRecord {
  return TrustRecord.fromDecoded({
    schemaVersion: 1,
    recordType: 'KEY_ADD',
    recordId,
    issuerKeyId: 'issuer',
    issuedAt: '2026-07-15T00:00:00.000Z',
    prev,
    subject: { keyId: `key-${recordId}`, publicKey: `public-${recordId}` },
    meta: {},
    signature: { alg: 'ed25519', sig: signatureText(64) },
    signaturePayload: new Uint8Array([1, 2, 3]),
  });
}

function counterfeitSignature(
  source: TrustRecord,
  signature: { readonly alg: string; readonly sig: string },
): TrustRecord {
  return Object.freeze({
    ...source,
    signature: Object.freeze(signature),
  }) as unknown as TrustRecord;
}

describe('TrustRecordService', () => {
  it('validates the previous link and delegates a retained publication', async () => {
    const chain = new MockTrustChainPort();
    const service = new TrustRecordService(chain);
    const first = record('record-1');
    const second = record('record-2', first.recordId);

    const firstPublication = await service.appendRecord('events', first);
    const secondPublication = await service.appendRecord('events', second);

    expect(firstPublication.retention).toMatchObject({
      policy: 'pinned',
      reachability: 'anchored',
    });
    expect(secondPublication.commitSha).toContain('record-2');
    await expect(service.readTip('events')).resolves.toMatchObject({
      recordId: 'record-2',
    });
    const records: TrustRecord[] = [];
    for await (const stored of service.readRecords('events')) {
      records.push(stored);
    }
    expect(records).toEqual([first, second]);
  });

  it('rejects previous-link mismatches before persistence', async () => {
    const chain = new MockTrustChainPort();
    const persist = vi.spyOn(chain, 'persistRecord');
    const service = new TrustRecordService(chain);

    await expect(service.appendRecord('events', record('record-2', 'wrong-tip')))
      .rejects.toMatchObject({ code: 'E_TRUST_PREV_MISMATCH' });
    expect(persist).not.toHaveBeenCalled();
  });

  it.each([
    [{ alg: 'rsa', sig: 'signature' }, 'Unsupported signature algorithm'],
    [{ alg: 'ed25519', sig: '' }, 'empty signature'],
  ])('rejects malformed signature envelopes from JavaScript callers', async (signature, message) => {
    const chain = new MockTrustChainPort();
    const service = new TrustRecordService(chain);
    const invalid = counterfeitSignature(record('record-1'), signature);

    await expect(service.appendRecord('events', invalid)).rejects.toThrow(message);
    await expect(service.appendRecord('events', invalid, { skipSignatureVerify: true }))
      .resolves.toMatchObject({ commitSha: expect.any(String) });
  });

  it.each([
    ['text that is not base64', 'not base64!', 'Malformed base64 in signature'],
    ['text without its padding', signatureText(64).replace('==', ''), 'Malformed base64 in signature'],
    ['text with a trailing newline', `${signatureText(64)}\n`, 'Malformed base64 in signature'],
    ['base64url text', signatureText(64).replace('B', '-'), 'Malformed base64 in signature'],
    ['two-pad text with nonzero unused bits', signatureText(64).replace('w==', 'x=='), 'Malformed base64 in signature'],
    ['one-pad text with nonzero unused bits', signatureText(65).replace('c=', 'd='), 'Malformed base64 in signature'],
    ['a signature of 63 bytes', signatureText(63), 'Ed25519 signature must be 64 bytes, got 63'],
    ['a signature of 65 bytes', signatureText(65), 'Ed25519 signature must be 64 bytes, got 65'],
  ])('refuses to append %s, with the refusal that verification gives', async (_case, sig, message) => {
    const chain = new MockTrustChainPort();
    const persist = vi.spyOn(chain, 'persistRecord');
    const refusal = { code: TrustError.E_TRUST_INVALID_SIGNATURE, message };
    const invalid = counterfeitSignature(record('record-1'), { alg: 'ed25519', sig });

    expect(() => verifySignature({
      algorithm: 'ed25519',
      publicKeyBase64: Buffer.alloc(32, 1).toString('base64'),
      signatureBase64: sig,
      payload: invalid.signaturePayload,
    })).toThrow(expect.objectContaining(refusal));
    await expect(new TrustRecordService(chain).appendRecord('events', invalid)).rejects.toMatchObject(refusal);
    expect(persist).not.toHaveBeenCalled();
  });

  it('retries CAS conflicts and invokes the caller-owned re-signing boundary', async () => {
    const chain = new MockTrustChainPort();
    const persist = vi.spyOn(chain, 'persistRecord');
    persist.mockRejectedValueOnce(new TrustError('conflict', { code: 'E_TRUST_CAS_CONFLICT' }));
    const resign = vi.fn(async (current: TrustRecord) => current);
    const service = new TrustRecordService(chain);

    await expect(service.appendRecordWithRetry('events', record('record-1'), { resign }))
      .resolves.toMatchObject({ attempts: 2 });
    expect(resign).toHaveBeenCalledOnce();
  });

  it('re-signs against the fresh tip after a genuinely advancing conflict', async () => {
    const chain = new MockTrustChainPort();
    const base = record('record-base');
    chain.seed([base]);
    const originalPersist = chain.persistRecord.bind(chain);
    const concurrent = record('record-concurrent', base.recordId);
    vi.spyOn(chain, 'persistRecord').mockImplementationOnce(async () => {
      await originalPersist('events', concurrent, 'mock-sha-record-b');
      throw new TrustError('conflict', { code: 'E_TRUST_CAS_CONFLICT' });
    });
    const resign = vi.fn(async (_current: TrustRecord, tip: { recordId: string | null }) =>
      record('record-rebased', tip.recordId));
    const service = new TrustRecordService(chain);

    await expect(service.appendRecordWithRetry(
      'events',
      record('record-proposed', base.recordId),
      { resign },
    )).resolves.toMatchObject({ attempts: 2 });
    expect(resign).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'record-proposed' }),
      expect.objectContaining({ recordId: concurrent.recordId }),
    );
    await expect(service.readTip('events')).resolves.toMatchObject({
      recordId: 'record-rebased',
    });
  });

  it('rejects a re-signed record that does not bind the fresh tip', async () => {
    const chain = new MockTrustChainPort();
    vi.spyOn(chain, 'persistRecord')
      .mockRejectedValueOnce(new TrustError('conflict', { code: 'E_TRUST_CAS_CONFLICT' }));
    const service = new TrustRecordService(chain);

    await expect(service.appendRecordWithRetry('events', record('record-1'), {
      resign: async () => record('record-2', 'stale-tip'),
    })).rejects.toMatchObject({ code: 'E_TRUST_PREV_MISMATCH' });
  });

  it('fails honestly when CAS retries are exhausted or the error is unrelated', async () => {
    const exhaustedChain = new MockTrustChainPort();
    vi.spyOn(exhaustedChain, 'persistRecord')
      .mockRejectedValue(new TrustError('conflict', { code: 'E_TRUST_CAS_CONFLICT' }));
    const exhausted = new TrustRecordService(exhaustedChain);

    await expect(exhausted.appendRecordWithRetry(
      'events',
      record('record-1'),
      { maxRetries: 1 },
    )).rejects.toMatchObject({ code: 'E_TRUST_CAS_EXHAUSTED' });

    const unrelatedChain = new MockTrustChainPort();
    const unrelated = new Error('storage offline');
    vi.spyOn(unrelatedChain, 'persistRecord').mockRejectedValueOnce(unrelated);
    await expect(new TrustRecordService(unrelatedChain).appendRecordWithRetry(
      'events',
      record('record-1'),
    )).rejects.toBe(unrelated);
  });
});
