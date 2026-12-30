export type TrustSignatureVerification = {
  readonly algorithm: string;
  /** Canonical padded base64 (RFC 4648, Section 4) of the raw public key. */
  readonly publicKeyBase64: string;
  /** Canonical padded base64 (RFC 4648, Section 4) of the raw signature. */
  readonly signatureBase64: string;
  readonly payload: Uint8Array;
};

export default abstract class TrustCryptoPort {
  abstract verifySignature(_params: TrustSignatureVerification): boolean;
  abstract computeKeyFingerprint(_publicKeyBase64: string): string;
}
