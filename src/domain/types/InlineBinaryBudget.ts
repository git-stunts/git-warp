import assetByteLength from '../storage/assetByteLength.ts';
import WarpError from '../errors/WarpError.ts';
import { isPropValue, type PropValue } from './PropValue.ts';

const MAX_INLINE_BINARY_BYTES = 64 * 1024;

/** Snapshots one property while charging every binary allocation against its budget. */
export default class InlineBinaryBudget {
  #remaining = MAX_INLINE_BINARY_BYTES;

  constructor() { Object.freeze(this); }

  static copy(value: PropValue): PropValue {
    const snapshot = new InlineBinaryBudget().#copy(value);
    if (!isPropValue(snapshot)) {
      throw new WarpError('Inline snapshot contains an invalid property value', 'E_INLINE_PROPERTY_VALUE');
    }
    return snapshot;
  }

  #copy(value: PropValue): PropValue {
    if (value instanceof Uint8Array) {
      const length = assetByteLength(value);
      this.#consumeBytes(length);
      const snapshot = new Uint8Array(length);
      snapshot.set(value);
      return snapshot;
    }
    if (value === null || typeof value !== 'object') { return value; }
    if (Array.isArray(value)) { return this.#copyArray(value); }
    requirePlainPropertyObject(value);
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, this.#copy(entry)]));
  }

  #copyArray(value: PropValue[]): PropValue[] {
    const snapshot: PropValue[] = [];
    const { length } = value;
    for (let index = 0; index < length; index += 1) {
      if (!Object.hasOwn(value, index)) {
        throw new WarpError('Inline array contains an absent property value', 'E_INLINE_PROPERTY_VALUE');
      }
      const { [index]: entry } = value;
      if (entry === undefined) {
        throw new WarpError('Inline array contains an absent property value', 'E_INLINE_PROPERTY_VALUE');
      }
      snapshot.push(this.#copy(entry));
    }
    return snapshot;
  }

  #consumeBytes(length: number): void {
    if (length > this.#remaining) {
      throw new WarpError(
        'Inline binary property exceeds 64 KiB',
        'E_INLINE_BINARY_LIMIT',
        { context: { maximum: MAX_INLINE_BINARY_BYTES } },
      );
    }
    this.#remaining -= length;
  }
}

function requirePlainPropertyObject(value: PropValue): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if (!hasPlainPropertyPrototype(value)) {
    throw new WarpError('Inline snapshot requires plain property objects', 'E_INLINE_PROPERTY_VALUE');
  }
}

function hasPlainPropertyPrototype(value: object): boolean {
  if (Object.prototype.toString.call(value) !== '[object Object]') {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === null || Reflect.getPrototypeOf(prototype) === null;
}
