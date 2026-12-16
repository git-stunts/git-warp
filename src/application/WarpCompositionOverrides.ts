import SelectionDirectoryLayout from '../domain/retained/SelectionDirectoryLayout.ts';
import WarpError from '../domain/errors/WarpError.ts';
import type ObservationAttemptSourcePort from '../ports/ObservationAttemptSourcePort.ts';
import type ObservationCustodyPort from '../ports/ObservationCustodyPort.ts';
import type RandomPort from '../ports/RandomPort.ts';
import WarpAccessPort from '../ports/WarpAccessPort.ts';
import MintedAttemptSource from './MintedAttemptSource.ts';

/** What a test may replace in the composition of Warps opened with one access port. */
export type WarpCompositionOverrideOptions = {
  /** Returns the id of each new write attempt: 32 lowercase hexadecimal characters. */
  readonly attempts?: () => string;
  readonly clock?: () => number;
  readonly wrapCustody?: (custody: ObservationCustodyPort) => ObservationCustodyPort;
  /** Returns `length` entropy bytes for `warp.id()` in place of the production RandomPort (#1450). */
  readonly random?: (length: number) => Uint8Array;
  readonly limit?: number;
  /** The most writers a graph admits, in place of the production writer limit (#1329). */
  readonly writers?: number;
  /** The most pending attempt records one sweep reads, in place of the production sweep page, `SWEEP_LIMIT` (#1341). */
  readonly sweepPage?: number;
  /** Selection directory bucket capacity for a disposable runtime fixture (#1347). */
  readonly selectionDirectoryBucketCapacity?: number;
};

type OverrideFunction = NonNullable<WarpCompositionOverrideOptions['attempts' | 'clock' | 'wrapCustody' | 'random']>;

const KNOWN_OPTIONS: ReadonlySet<string> = new Set(['attempts', 'clock', 'wrapCustody', 'random', 'limit', 'writers', 'sweepPage', 'selectionDirectoryBucketCapacity']);
const OVERRIDES_CODE = 'E_WARP_COMPOSITION_OVERRIDES';

/**
 * Validated capability replacements for the Warps opened with one access port (#1249).
 * Only the `/testing` entry point records them; `composeWarpWrites` reads them, and an
 * access port that no test overrode composes with none.
 */
export default class WarpCompositionOverrides {
  static readonly #recorded = new WeakMap<WarpAccessPort, WarpCompositionOverrides>();
  static readonly #none = new WarpCompositionOverrides({});

  readonly attempts: ObservationAttemptSourcePort | undefined;
  readonly clock: (() => number) | undefined;
  readonly wrapCustody: ((custody: ObservationCustodyPort) => ObservationCustodyPort) | undefined;
  readonly random: RandomPort | undefined;
  readonly limit: number | undefined;
  readonly writers: number | undefined;
  readonly sweepPage: number | undefined;
  readonly selectionDirectory: SelectionDirectoryLayout;

  constructor(options: WarpCompositionOverrideOptions) {
    requirePlainOptions(options);
    const { attempts, clock, wrapCustody, random, limit, writers, sweepPage, selectionDirectoryBucketCapacity } = options;
    requireFunction(attempts, 'attempts');
    requireFunction(clock, 'clock');
    requireFunction(wrapCustody, 'wrapCustody');
    requireFunction(random, 'random');
    requireCount(limit, 'limit');
    requireCount(writers, 'writers');
    requireCount(sweepPage, 'sweepPage');
    this.selectionDirectory = directoryLayout(selectionDirectoryBucketCapacity);
    this.attempts = attempts === undefined ? undefined : new MintedAttemptSource(attempts);
    this.clock = clock;
    this.wrapCustody = wrapCustody;
    this.random = random === undefined ? undefined : Object.freeze({ randomBytes: random });
    this.limit = limit;
    this.writers = writers;
    this.sweepPage = sweepPage;
    Object.freeze(this);
  }

  /** Replaces the overrides recorded for `access`. */
  static record(access: WarpAccessPort, overrides: WarpCompositionOverrides): void {
    if (!(access instanceof WarpAccessPort)) {
      throw new WarpError('Composition overrides need a WarpAccessPort', 'E_WARP_COMPOSITION_ACCESS');
    }
    WarpCompositionOverrides.#recorded.set(access, overrides);
  }

  /** The overrides recorded for `access`, or none. */
  static for(access: WarpAccessPort): WarpCompositionOverrides {
    return WarpCompositionOverrides.#recorded.get(access) ?? WarpCompositionOverrides.#none;
  }
}

function requirePlainOptions(options: WarpCompositionOverrideOptions): void {
  if (!isPlainObject(options) || !Object.keys(options).every((key) => KNOWN_OPTIONS.has(key))) {
    throw new WarpError('Composition overrides must be a plain object naming only attempts, clock, wrapCustody, random, limit, writers, sweepPage and selectionDirectoryBucketCapacity', OVERRIDES_CODE);
  }
}

function isPlainObject(options: WarpCompositionOverrideOptions): boolean {
  if (typeof options !== 'object' || options === null) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(options);
  return prototype === Object.prototype || prototype === null;
}

function requireFunction(value: OverrideFunction | undefined, name: string): void {
  if (value !== undefined && typeof value !== 'function') {
    throw new WarpError(`Composition override ${name} must be a function`, OVERRIDES_CODE);
  }
}

function requireCount(count: number | undefined, name: string): void {
  if (count !== undefined && !(Number.isSafeInteger(count) && count > 0)) {
    throw new WarpError(`Composition override ${name} must be a positive safe integer`, OVERRIDES_CODE);
  }
}

function directoryLayout(capacity: number | undefined): SelectionDirectoryLayout {
  if (capacity === undefined) {
    return SelectionDirectoryLayout.CURRENT;
  }
  if (!SelectionDirectoryLayout.supports(capacity)) {
    throw new WarpError('Selection directory fixture capacity must be an integer within the production bucket limit', OVERRIDES_CODE);
  }
  return new SelectionDirectoryLayout(capacity);
}
