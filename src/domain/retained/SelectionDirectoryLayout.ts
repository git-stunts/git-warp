import ConeRecordError from '../errors/ConeRecordError.ts';

const CAPACITY = 32;

/** The bucket limit of the radix-4 selection directory (#1347). */
export default class SelectionDirectoryLayout {
  static readonly CURRENT = new SelectionDirectoryLayout(CAPACITY);
  readonly bucketCapacity: number;

  /** Tests can lower the persisted capacity without changing the ordinal geometry. */
  constructor(bucketCapacity: number) {
    if (!Number.isInteger(bucketCapacity) || bucketCapacity < 1 || bucketCapacity > CAPACITY) {
      throw new ConeRecordError('Selection directory bucket capacity lies outside the supported range', {
        code: 'E_CONE_RECORD_CORRUPT', context: { bucketCapacity, maximum: CAPACITY },
      });
    }
    this.bucketCapacity = bucketCapacity;
    Object.freeze(this);
  }
}
