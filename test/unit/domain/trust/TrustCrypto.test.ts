import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import {
  verifySignature,
  computeKeyFingerprint,
  SUPPORTED_ALGORITHMS,
} from '../../../../src/infrastructure/adapters/TrustCryptoAdapter.ts';
import TrustError from '../../../../src/domain/errors/TrustError.ts';

let publicKeyBase64;
let privateKey;

beforeAll(() => {
  const pair = generateKeyPairSync('ed25519');
  // Export raw 32-byte public key
  const rawPub = pair.publicKey.export({ type: 'spki', format: 'der' });
  // Last 32 bytes of the DER-encoded SPKI are the raw key
  const raw = rawPub.subarray(rawPub.length - 32);
  publicKeyBase64 = raw.toString('base64');
  privateKey = pair.privateKey;
});

/** @param {Buffer} payload */
function signPayload(payload) {
  return sign(null, payload, privateKey).toString('base64');
}

describe('verifySignature — known-good', () => {
  it('returns true for a valid signature', () => {
    const payload = Buffer.from('hello world');
    const sig = signPayload(payload);
    expect(
      verifySignature({
        algorithm: 'ed25519',
        publicKeyBase64,
        signatureBase64: sig,
        payload,
      }),
    ).toBe(true);
  });
});

describe('verifySignature — tamper detection', () => {
  it('returns false for mutated payload', () => {
    const payload = Buffer.from('original');
    const sig = signPayload(payload);
    expect(
      verifySignature({
        algorithm: 'ed25519',
        publicKeyBase64,
        signatureBase64: sig,
        payload: Buffer.from('tampered'),
      }),
    ).toBe(false);
  });

  it('returns false for mutated signature', () => {
    const payload = Buffer.from('data');
    const sig = signPayload(payload);
    const sigBuf = Buffer.from(sig, 'base64');
    if (sigBuf[0] !== undefined) { sigBuf[0] ^= 0xff; }
    expect(
      verifySignature({
        algorithm: 'ed25519',
        publicKeyBase64,
        signatureBase64: sigBuf.toString('base64'),
        payload,
      }),
    ).toBe(false);
  });

  it('returns false for wrong public key', () => {
    const payload = Buffer.from('data');
    const sig = signPayload(payload);
    const other = generateKeyPairSync('ed25519');
    const otherDer = other.publicKey.export({ type: 'spki', format: 'der' });
    const otherRaw = otherDer.subarray(otherDer.length - 32);
    expect(
      verifySignature({
        algorithm: 'ed25519',
        publicKeyBase64: otherRaw.toString('base64'),
        signatureBase64: sig,
        payload,
      }),
    ).toBe(false);
  });
});

describe('verifySignature — signature encoding', () => {
  const payload = Buffer.from('encoded payload');

  /** Returns what the verifier throws, so that the code and message can be asserted. */
  function refusalOf(signatureBase64: string): TrustError {
    try {
      verifySignature({ algorithm: 'ed25519', publicKeyBase64, signatureBase64, payload });
    } catch (err) {
      if (err instanceof TrustError) {
        return err;
      }
      throw err;
    }
    throw new TrustError('verifySignature did not refuse the signature', { code: 'E_TEST_NOT_REFUSED' });
  }

  const nonCanonicalVariants: ReadonlyArray<readonly [string, (sig: string) => string]> = [
    ['missing padding', (sig) => sig.replace(/=+$/, '')],
    ['trailing newline', (sig) => `${sig}\n`],
    ['embedded whitespace', (sig) => `${sig.slice(0, 10)} ${sig.slice(10)}`],
    ['characters outside the alphabet', (sig) => `${sig.slice(0, 10)}!${sig.slice(10)}`],
    ['data after the padding', (sig) => `${sig}AAAA`],
  ];

  for (const [name, encode] of nonCanonicalVariants) {
    it(`refuses a valid signature re-encoded with ${name}`, () => {
      expect(refusalOf(encode(signPayload(payload)))).toMatchObject({
        code: 'E_TRUST_INVALID_SIGNATURE',
        message: 'Malformed base64 in signature',
      });
    });
  }

  it('refuses a valid signature whose unused trailing bits are set', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const canonical = signPayload(payload);
    const last = canonical.charAt(canonical.length - 3);
    const twin = `${canonical.slice(0, -3)}${alphabet.charAt(alphabet.indexOf(last) + 1)}==`;

    expect(Buffer.from(twin, 'base64')).toEqual(Buffer.from(canonical, 'base64'));
    expect(refusalOf(twin).code).toBe('E_TRUST_INVALID_SIGNATURE');
  });

  it('refuses the base64url alphabet', () => {
    const urlSafe = Buffer.alloc(64, 0xfb).toString('base64').replaceAll('+', '-').replaceAll('/', '_');

    expect(urlSafe).toContain('-_');
    expect(refusalOf(urlSafe).message).toBe('Malformed base64 in signature');
  });

  for (const length of [0, 63, 65]) {
    it(`refuses canonical base64 that decodes to ${length} bytes`, () => {
      expect(refusalOf(Buffer.alloc(length, 1).toString('base64'))).toMatchObject({
        code: 'E_TRUST_INVALID_SIGNATURE',
        message: `Ed25519 signature must be 64 bytes, got ${length}`,
      });
    });
  }
});

describe('computeKeyFingerprint', () => {
  it('returns ed25519: prefix + 64-char hex', () => {
    const fp = computeKeyFingerprint(publicKeyBase64);
    expect(fp).toMatch(/^ed25519:[0-9a-f]{64}$/);
  });

  it('is deterministic', () => {
    expect(computeKeyFingerprint(publicKeyBase64)).toBe(
      computeKeyFingerprint(publicKeyBase64),
    );
  });

  it('matches manual SHA-256 of raw key bytes', () => {
    const raw = Buffer.from(publicKeyBase64, 'base64');
    const expected = 'ed25519:' + createHash('sha256').update(raw).digest('hex');
    expect(computeKeyFingerprint(publicKeyBase64)).toBe(expected);
  });

  it('throws E_TRUST_INVALID_KEY for wrong-length key', () => {
    expect.assertions(2);
    const short = Buffer.alloc(16).toString('base64');
    expect(() => computeKeyFingerprint(short)).toThrow(TrustError);
    try {
      computeKeyFingerprint(short);
    } catch (/** @type {any} */ err) {
      expect((err as any).code).toBe('E_TRUST_INVALID_KEY');
    }
  });
});

describe('unsupported algorithm rejection', () => {
  it('throws for rsa', () => {
    expect(() =>
      verifySignature({
        algorithm: 'rsa',
        publicKeyBase64,
        signatureBase64: 'AA==',
        payload: Buffer.from('x'),
      }),
    ).toThrow(TrustError);
  });

  it('throws for ecdsa', () => {
    expect(() =>
      verifySignature({
        algorithm: 'ecdsa',
        publicKeyBase64,
        signatureBase64: 'AA==',
        payload: Buffer.from('x'),
      }),
    ).toThrow(TrustError);
  });

  it('throws for empty string', () => {
    expect(() =>
      verifySignature({
        algorithm: '',
        publicKeyBase64,
        signatureBase64: 'AA==',
        payload: Buffer.from('x'),
      }),
    ).toThrow(TrustError);
  });

  it('error has code E_TRUST_UNSUPPORTED_ALGORITHM', () => {
    expect.assertions(1);
    try {
      verifySignature({
        algorithm: 'rsa',
        publicKeyBase64,
        signatureBase64: 'AA==',
        payload: Buffer.from('x'),
      });
    } catch (/** @type {any} */ err) {
      expect((err as any).code).toBe('E_TRUST_UNSUPPORTED_ALGORITHM');
    }
  });
});

describe('SUPPORTED_ALGORITHMS', () => {
  it('contains ed25519', () => {
    expect(SUPPORTED_ALGORITHMS.has('ed25519')).toBe(true);
  });

  it('is a Set', () => {
    expect(SUPPORTED_ALGORITHMS).toBeInstanceOf(Set);
  });
});
