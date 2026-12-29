import TrustError from '../errors/TrustError.ts';

const ED25519_SIGNATURE_LENGTH = 64;

/** One character outside the standard base64 alphabet. It has no repetition, so text of any length is safe to search. */
const OUTSIDE_ALPHABET = /[^A-Za-z0-9+/]/u;

/** The last characters before the padding that leave the unused bits zero, by padding length. */
const FINAL_CHARACTERS_ONE_PAD = 'AEIMQUYcgkosw048';
const FINAL_CHARACTERS_TWO_PADS = 'AQgw';

/**
 * Requires the one supported text form of an Ed25519 signature, for the writer
 * and the verifier of a trust record alike.
 *
 * The form is canonical base64 (RFC 4648, Section 4): the standard alphabet,
 * with padding, without whitespace, and with the unused trailing bits set to
 * zero. One signature thus has exactly one text form.
 *
 * @throws {TrustError} When the text is not canonical base64 of 64 bytes.
 */
export default function requireEd25519SignatureText(text: string): void {
  const padding = paddingLength(text);
  if (!isCanonicalBase64(text, padding)) {
    throw new TrustError('Malformed base64 in signature', {
      code: TrustError.E_TRUST_INVALID_SIGNATURE,
    });
  }

  // Four characters hold three bytes, less one byte for each padding character.
  const length = (text.length / 4) * 3 - padding;
  if (length !== ED25519_SIGNATURE_LENGTH) {
    throw new TrustError(
      `Ed25519 signature must be ${ED25519_SIGNATURE_LENGTH} bytes, got ${length}`,
      { code: TrustError.E_TRUST_INVALID_SIGNATURE },
    );
  }
}

function paddingLength(text: string): 0 | 1 | 2 {
  if (text.endsWith('==')) { return 2; }
  return text.endsWith('=') ? 1 : 0;
}

function isCanonicalBase64(text: string, padding: 0 | 1 | 2): boolean {
  const digits = text.slice(0, text.length - padding);
  return text.length % 4 === 0 && !OUTSIDE_ALPHABET.test(digits) && hasZeroUnusedBits(digits, padding);
}

function hasZeroUnusedBits(digits: string, padding: 0 | 1 | 2): boolean {
  if (padding === 0) { return true; }
  const finals = padding === 1 ? FINAL_CHARACTERS_ONE_PAD : FINAL_CHARACTERS_TWO_PADS;
  return finals.includes(digits.slice(-1));
}
