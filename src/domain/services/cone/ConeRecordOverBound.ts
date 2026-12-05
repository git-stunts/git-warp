import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeRecordKey from './ConeRecordKey.ts';

/** Constructor fields of a record over the decode bound. */
export type ConeRecordOverBoundFields = {
  readonly key: ConeRecordKey;
  /** The size of the record's encoding. */
  readonly encodedBytes: number;
  /** The decode-bound check that the encoding breaks, as the store's codec states it. */
  readonly reason: string;
};

/**
 * A cone record whose encoding the store's reader would refuse (#1292 F-1):
 * it breaks the byte or item ceiling that every stored record is decoded
 * under. A fold must not publish such a record, because no later read or
 * fold of it could succeed.
 */
export default class ConeRecordOverBound {
  readonly key: ConeRecordKey;
  readonly encodedBytes: number;
  readonly reason: string;

  constructor(fields: ConeRecordOverBoundFields) {
    if (!(fields.key instanceof ConeRecordKey) || !validSize(fields.encodedBytes) || !validReason(fields.reason)) {
      throw new ConeRecordError('A record over the decode bound needs its key, its encoded size and the broken check');
    }
    this.key = fields.key;
    this.encodedBytes = fields.encodedBytes;
    this.reason = fields.reason;
    Object.freeze(this);
  }
}

function validSize(bytes: number): boolean {
  return Number.isSafeInteger(bytes) && bytes >= 0;
}

function validReason(reason: string): boolean {
  return typeof reason === 'string' && reason.length > 0;
}
