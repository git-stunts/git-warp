import ConeRecordError from '../errors/ConeRecordError.ts';
import RouteKey from '../orset/route/RouteKey.ts';
import ConeRecordKey, { type ConeDotSet, type ConeSelectionDirectoryAddress } from '../services/cone/ConeRecordKey.ts';
import { FIELD_SEPARATOR } from '../services/KeyCodec.ts';
import SelectionDirectoryLayout from './SelectionDirectoryLayout.ts';
import SelectionDirectoryRoute, { type SelectionDirectoryOrder } from './SelectionDirectoryRoute.ts';

const DIGEST = /^[0-9a-f]{64}$/u;
const PREFIX = /^[0-3]*$/u;
const SETS: ReadonlySet<string> = new Set(['node', 'edge']);
const ORDERS: ReadonlySet<string> = new Set(['hash', 'ordinal']);

type AddressFields = {
  readonly directory: string;
  readonly set: ConeDotSet;
  readonly order: SelectionDirectoryOrder;
  readonly capacity: number;
  readonly path: string;
};

/** The bounded wire address of one node in a selection directory. */
export default class SelectionDirectoryAddress {
  readonly directory: string;
  readonly set: ConeDotSet;
  readonly order: SelectionDirectoryOrder;
  readonly capacity: number;
  readonly path: string;

  constructor(fields: AddressFields) {
    if (!validIdentity(fields) || !validPrefix(fields.path, fields.order)) {
      throw new ConeRecordError('Selection directory node has an invalid address', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.directory = fields.directory;
    this.set = fields.set;
    this.order = fields.order;
    this.capacity = new SelectionDirectoryLayout(fields.capacity).bucketCapacity;
    this.path = fields.path;
    Object.freeze(this);
  }

  static root(directory: ConeSelectionDirectoryAddress, layout: SelectionDirectoryLayout, order: SelectionDirectoryOrder): SelectionDirectoryAddress {
    const { index, set } = directory;
    if (!index.holds(set)) {
      throw new ConeRecordError('Selection directory index cannot hold this OR-Set', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    // Use the exact UTF-16 code units to keep distinct JavaScript subject strings distinct
    // before hashing, including a lone surrogate and the replacement character.
    const [family, subject] = index.directory();
    const parts = ['selection-directory', family, codeUnits(subject), set];
    const digest = RouteKey.fromElement(parts.join(FIELD_SEPARATOR)).toHex();
    return new SelectionDirectoryAddress({ directory: digest, set, order, capacity: layout.bucketCapacity, path: '' });
  }

  child(digit: number): SelectionDirectoryAddress {
    return this.at(this.path + String(digit));
  }

  at(path: string): SelectionDirectoryAddress {
    return new SelectionDirectoryAddress({ ...this, path });
  }

  key(): ConeRecordKey {
    const parts = ['directory-node', this.directory, this.set, this.order, String(this.capacity), this.path];
    return new ConeRecordKey('selection', RouteKey.fromElement(parts.join(FIELD_SEPARATOR)).toHex());
  }
}

function codeUnits(subject: string): string {
  const hex = new Array<string>(subject.length);
  for (let i = 0; i < subject.length; i += 1) {
    hex[i] = subject.charCodeAt(i).toString(16).padStart(4, '0');
  }
  return hex.join('');
}

function validIdentity({ set, order, directory }: AddressFields): boolean {
  return SETS.has(set) && ORDERS.has(order) && DIGEST.test(directory);
}

function validPrefix(path: string, order: SelectionDirectoryOrder): boolean {
  return PREFIX.test(path) && path.length <= SelectionDirectoryRoute.maxDepth(order);
}
