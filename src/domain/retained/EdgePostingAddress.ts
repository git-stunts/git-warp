import ConeRecordError from '../errors/ConeRecordError.ts';
import RouteKey from '../orset/route/RouteKey.ts';
import ConeRecordKey from '../services/cone/ConeRecordKey.ts';
import { FIELD_SEPARATOR } from '../services/KeyCodec.ts';
import EdgePostingList from './EdgePostingList.ts';
import SelectionDirectoryLayout from './SelectionDirectoryLayout.ts';

const PREFIX = /^[0-3]*$/u;

/** Constructor fields of an edge posting address. */
export type EdgePostingAddressFields = {
  readonly list: EdgePostingList;
  readonly capacity: number;
  readonly path: string;
};

/** The address of one node of an edge posting list: the list, its bucket capacity and a route prefix. */
export default class EdgePostingAddress {
  readonly list: EdgePostingList;
  readonly capacity: number;
  readonly path: string;

  constructor(fields: EdgePostingAddressFields) {
    if (!(fields.list instanceof EdgePostingList) || typeof fields.path !== 'string' || !PREFIX.test(fields.path)) {
      throw new ConeRecordError('Edge posting node has an invalid address', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.list = fields.list;
    this.capacity = new SelectionDirectoryLayout(fields.capacity).bucketCapacity;
    this.path = fields.path;
    Object.freeze(this);
  }

  /** The address of the root node of `list`. Posting lists use the bucket capacity of the selection directories. */
  static root(list: EdgePostingList, layout: SelectionDirectoryLayout): EdgePostingAddress {
    return new EdgePostingAddress({ list, capacity: layout.bucketCapacity, path: '' });
  }

  child(digit: number): EdgePostingAddress {
    return this.at(this.path + String(digit));
  }

  at(path: string): EdgePostingAddress {
    return new EdgePostingAddress({ list: this.list, capacity: this.capacity, path });
  }

  key(): ConeRecordKey {
    const parts = ['posting-node', this.list.identity(), String(this.capacity), this.path];
    return new ConeRecordKey('posting', RouteKey.fromElement(parts.join(FIELD_SEPARATOR)).toHex());
  }
}
