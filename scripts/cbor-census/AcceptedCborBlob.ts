/** A fixture blob that the codec decodes. */
export default class AcceptedCborBlob {
  readonly oid: string;
  /** Whether the decoded value holds a byte string anywhere. */
  readonly holdsBytes: boolean;

  constructor(oid: string, holdsBytes: boolean) {
    this.oid = oid;
    this.holdsBytes = holdsBytes;
    Object.freeze(this);
  }

  /** The census line: `<oid> accepted`. */
  line(): string {
    return `${this.oid} accepted`;
  }
}
