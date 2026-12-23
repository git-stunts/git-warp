import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeObstruction from './ConeObstruction.ts';
import ConeRecordOverBound from './ConeRecordOverBound.ts';

/**
 * A fold would publish a selection directory or edge posting record that the store's reader
 * refuses (#1292 F-1, maintainer ruling A): a root that lists too many leaf
 * ends, or a leaf with too many entries, for the decode bound of one record.
 * Nothing is staged or published, so the previous basis and frontier stay;
 * the patch stays in its writer chain, and no entry is dropped. A retry or a
 * rebuild of the cone basis folds the same history to the same record, so
 * neither clears it. A directory of more than one level (#1344) would.
 */
export default class ConeDirectoryCapacityObstruction extends ConeObstruction {
  readonly code = 'E_CONE_DIRECTORY_CAPACITY';
  readonly patchSha: string;
  readonly overBound: ConeRecordOverBound;

  constructor(fields: { readonly patchSha: string; readonly overBound: ConeRecordOverBound }) {
    super();
    if (typeof fields.patchSha !== 'string' || fields.patchSha.length === 0 || !(fields.overBound instanceof ConeRecordOverBound)) {
      throw new ConeRecordError('A directory capacity obstruction needs the patch and the record over the decode bound');
    }
    this.patchSha = fields.patchSha;
    this.overBound = fields.overBound;
    Object.freeze(this);
  }

  describe(): string {
    return `Patch ${this.patchSha} would grow index record ${this.overBound.key.toString()} to `
      + `${String(this.overBound.encodedBytes)} encoded bytes, past the decode bound (${this.overBound.reason}); `
      + 'nothing was published, and a retry or a rebuild of the cone basis gives the same result';
  }
}
