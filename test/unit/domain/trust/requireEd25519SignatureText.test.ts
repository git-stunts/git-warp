import { assert, describe, expect, it } from 'vitest';

import TrustError from '../../../../src/domain/errors/TrustError.ts';
import { TrustRecord } from '../../../../src/domain/trust/TrustRecord.ts';
import { TrustRecordService } from '../../../../src/domain/trust/TrustRecordService.ts';
import requireEd25519SignatureText from '../../../../src/domain/trust/requireEd25519SignatureText.ts';
import { verifySignature } from '../../../../src/infrastructure/adapters/TrustCryptoAdapter.ts';
import { MockTrustChainPort } from '../../../helpers/MockTrustChainPort.ts';

const MALFORMED = 'Malformed base64 in signature';
const CHARACTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', '=', '-', '_', ' ', '\n', '\u00e9', '\u{1f600}'];
const HUGE = 5_000_000;

/** The reference: text is canonical when a decode and an encode give it back. */
function refusalByRoundTrip(text: string): string | null {
  const raw = Buffer.from(text, 'base64');
  if (raw.toString('base64') !== text) { return MALFORMED; }
  return raw.length === 64 ? null : `Ed25519 signature must be 64 bytes, got ${raw.length}`;
}

/** The message with which the rule refuses the text, or null. An error of another class or code fails here. */
function refusal(text: string): string | null {
  try {
    requireEd25519SignatureText(text);
    return null;
  } catch (error) {
    assert.instanceOf(error, TrustError);
    assert.strictEqual(error.code, TrustError.E_TRUST_INVALID_SIGNATURE);
    return error.message;
  }
}

/** Canonical text of every size around the signature size, and each text with one of its last five characters replaced, removed or doubled. */
function* texts(): Generator<string> {
  for (let size = 0; size <= 70; size++) {
    const canonical = Buffer.alloc(size, 0xa7).toString('base64');
    yield canonical;
    for (let at = Math.max(0, canonical.length - 5); at < canonical.length; at++) {
      const [head, tail] = [canonical.slice(0, at), canonical.slice(at + 1)];
      yield head + tail;
      yield head + canonical.slice(at, at + 1).repeat(2) + tail;
      for (const character of CHARACTERS) { yield head + character + tail; }
    }
    for (const character of CHARACTERS) { yield canonical + character; }
  }
}

function recordSigned(sig: string): TrustRecord {
  return TrustRecord.fromDecoded({
    schemaVersion: 1, recordType: 'KEY_ADD', recordId: 'record-1', issuerKeyId: 'issuer',
    issuedAt: '2026-07-15T00:00:00.000Z', prev: null, subject: { keyId: 'key', publicKey: 'public' }, meta: {},
    signature: { alg: 'ed25519', sig }, signaturePayload: new Uint8Array([1]),
  });
}

describe('requireEd25519SignatureText', () => {
  it('accepts and refuses the same texts, with the same reason, as a base64 round trip', () => {
    const compared = [...texts()];

    expect(compared.filter((text) => refusal(text) !== refusalByRoundTrip(text))).toEqual([]);
    expect(compared.length).toBeGreaterThan(25_000);
  });

  it.each([
    ['canonical', 'A'.repeat(HUGE), 'Ed25519 signature must be 64 bytes, got 3750000'],
    ['malformed', `${'A'.repeat(HUGE - 1)}!`, MALFORMED],
  ])('refuses %s text of five million characters with a trust error at append and at verification', async (_case, sig, message) => {
    const expected = { code: TrustError.E_TRUST_INVALID_SIGNATURE, message };
    const verifying = () => verifySignature({
      algorithm: 'ed25519', publicKeyBase64: Buffer.alloc(32, 1).toString('base64'), signatureBase64: sig, payload: new Uint8Array([1]),
    });

    expect(verifying).toThrow(expect.objectContaining(expected));
    await expect(new TrustRecordService(new MockTrustChainPort()).appendRecord('events', recordSigned(sig)))
      .rejects.toMatchObject(expected);
  });
});
