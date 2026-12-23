/** Reads one blob of a fixture bundle by its object id. */
export type FixtureBlobReader = (oid: string) => Uint8Array;

/** The blobs of one fixture bundle: the bundle digest, every blob object id, and a reader for their bytes. */
export default class FixtureBlobSet {
  readonly bundleSha256: string;
  readonly oids: readonly string[];
  readonly read: FixtureBlobReader;

  constructor(bundleSha256: string, oids: readonly string[], read: FixtureBlobReader) {
    this.bundleSha256 = bundleSha256;
    this.oids = Object.freeze([...oids].sort());
    this.read = read;
    Object.freeze(this);
  }
}
