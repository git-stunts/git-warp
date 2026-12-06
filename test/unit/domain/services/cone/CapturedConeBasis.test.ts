import { describe, expect, it, vi } from 'vitest';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';

describe('CapturedConeBasis', () => {
  it('refuses an abbreviated seed revision before hashing the capture', async () => {
    const crypto = new NodeCryptoAdapter();
    const hash = vi.spyOn(crypto, 'hash');

    await expect(CapturedConeBasis.of(crypto, 'events', {
      seedRevision: 'a'.repeat(12),
      tips: new Map([['w1', 'b'.repeat(40)]]),
    })).rejects.toThrow('A captured cone seed needs a full Git object identity');
    expect(hash).not.toHaveBeenCalled();
  });

  it('refuses an abbreviated writer tip before hashing the capture', async () => {
    const crypto = new NodeCryptoAdapter();
    const hash = vi.spyOn(crypto, 'hash');

    await expect(CapturedConeBasis.of(crypto, 'events', {
      seedRevision: 'a'.repeat(40),
      tips: new Map([['w1', 'b'.repeat(12)]]),
    })).rejects.toThrow('Captured writer tips need full Git object identities');
    expect(hash).not.toHaveBeenCalled();
  });

  it('refuses a malformed digest from the crypto port', async () => {
    const crypto = new NodeCryptoAdapter();
    vi.spyOn(crypto, 'hash').mockResolvedValue('a'.repeat(40));

    await expect(CapturedConeBasis.of(crypto, 'events', {
      seedRevision: null,
      tips: new Map([['w1', 'b'.repeat(64)]]),
    })).rejects.toThrow('A captured cone basis needs a SHA-256 identity');
  });
});
