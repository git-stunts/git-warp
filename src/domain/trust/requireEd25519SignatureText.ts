import TrustError from '../errors/TrustError.ts';

const ED25519_SIGNATURE_LENGTH = 64;

/** Canonical base64 (RFC 4648, Section 4). The last character before the padding leaves the unused bits zero. */
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/u;

/**
 * Requires the one supported text form of an Ed25519 signature, for the writer
 * and the verifier of a trust record alike.
 *
 * The form is canonical base64: the standard alphabet, with padding, without
 * whitespace, and with the unused trailing bits set to zero. One signature thus
 * has exactly one text form.
 *
 * @throws {TrustError} When the text is not canonical base64 of 64 bytes.
 */
export default function requireEd25519SignatureText(text: string): void {
  if (!CANONICAL_BASE64.test(text)) {
    throw new TrustError('Malformed base64 in signature', {
      code: TrustError.E_TRUST_INVALID_SIGNATURE,
    });
  }

  const length = decodedLength(text);
  if (length !== ED25519_SIGNATURE_LENGTH) {
    throw new TrustError(
      `Ed25519 signature must be ${ED25519_SIGNATURE_LENGTH} bytes, got ${length}`,
      { code: TrustError.E_TRUST_INVALID_SIGNATURE },
    );
  }
}

/** Four characters hold three bytes, less one byte for each padding character. */
function decodedLength(canonical: string): number {
  const padding = canonical.length - canonical.replace(/[=]+$/u, '').length;
  return (canonical.length / 4) * 3 - padding;
}
