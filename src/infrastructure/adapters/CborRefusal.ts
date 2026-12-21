import MessageCodecError from '../../domain/errors/MessageCodecError.ts';

/**
 * Why the bounded CBOR validator refused a byte sequence. The kind is the
 * subclass: `CborBoundExceeded` or `CborMalformedInput`. A caller that maps
 * a refusal to an error code selects by `instanceof`, never by `reason`,
 * which is text for people (#1513).
 */
export default abstract class CborRefusal {
  readonly reason: string;

  constructor(reason: string) {
    if (typeof reason !== 'string' || reason.length === 0) {
      throw new MessageCodecError('A CBOR refusal requires a non-empty reason', { code: 'E_CBOR_REFUSAL_REASON' });
    }
    this.reason = reason;
    Object.freeze(this);
  }
}
