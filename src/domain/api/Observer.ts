import Purpose from './Purpose.ts';
import WarpError from '../errors/WarpError.ts';
import { requireNonEmptyString } from '../utils/scalarValidation.ts';
import type { ReadingValue } from './ObservedReading.ts';

export type ObserverCardinality = 'exactly-one' | 'many';

export type ObserverDeclaration = { readonly id: string; readonly purpose: Purpose; readonly version: number };

type ObserverOptions<TValue extends ReadingValue> = {
  readonly decode: (value: ReadingValue) => TValue;
  readonly id: string | ObserverDeclaration;
  readonly cardinality: ObserverCardinality;
};

const OBSERVER_CARDINALITIES: ReadonlySet<ObserverCardinality> = new Set([
  'exactly-one',
  'many',
]);

/** Reusable, immutable plan for one class of bounded observation. */
export default class Observer<TValue extends ReadingValue = ReadingValue> {
  readonly #decode: (value: ReadingValue) => TValue;
  declare private readonly _readingValueType: TValue;
  readonly cardinality: ObserverCardinality;
  readonly id: string;
  readonly purpose: Purpose | null;
  readonly version: number | null;

  constructor(options: ObserverOptions<TValue> | null | undefined) {
    if (options === null || options === undefined) {
      throw new WarpError('Observer options are required', 'E_OBSERVER_OPTIONS');
    }
    const declaration = observerDeclaration(options.id);
    if (!OBSERVER_CARDINALITIES.has(options.cardinality)) {
      throw new WarpError('Observer cardinality is unsupported', 'E_OBSERVER_CARDINALITY');
    }
    if (typeof options.decode !== 'function') {
      throw new WarpError('Observer requires a value decoder', 'E_OBSERVER_DECODER');
    }
    this.id = declaration.id;
    this.purpose = declaration.purpose;
    this.version = declaration.version;
    this.cardinality = options.cardinality;
    this.#decode = options.decode;
    Object.freeze(this);
  }

  static decodeValue<TValue extends ReadingValue>(
    observer: Observer<TValue>,
    value: ReadingValue,
  ): TValue {
    return observer.#decode(value);
  }
}

function observerDeclaration(declaration: string | ObserverDeclaration) {
  if (typeof declaration === 'string') {
    requireNonEmptyString(declaration, 'observer.id');
    return { id: declaration, purpose: null, version: null };
  }
  requireNonEmptyString(declaration?.id, 'observer.id');
  if (!(declaration.purpose instanceof Purpose) || !positiveVersion(declaration.version)) {
    throw new WarpError('A declared observer needs a Purpose and a positive question version', 'E_OBSERVER_DECLARATION');
  }
  return declaration;
}

function positiveVersion(version: number): boolean {
  return Number.isSafeInteger(version) && version >= 1;
}
