import CborRefusal from './CborRefusal.ts';

/** The bytes are not CBOR that the bounded decoder admits: truncated, ill-formed, or a refused tag or key. */
export default class CborMalformedInput extends CborRefusal {}
