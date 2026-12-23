/** A fixture blob that the codec refuses with a typed reason, such as a blob that is not CBOR. */
export default class RefusedCborBlob {
  readonly oid: string;
  readonly reason: string;

  constructor(oid: string, reason: string) {
    this.oid = oid;
    this.reason = reason;
    Object.freeze(this);
  }

  /** The census line: `<oid> refused <reason>`. */
  line(): string {
    return `${this.oid} refused ${this.reason}`;
  }
}
