import SelectionDirectoryLayout from '../domain/retained/SelectionDirectoryLayout.ts';
import WarpError from '../domain/errors/WarpError.ts';
import type ObservationAttemptSourcePort from '../ports/ObservationAttemptSourcePort.ts';
import type ObservationCustodyPort from '../ports/ObservationCustodyPort.ts';
import WarpAccessPort from '../ports/WarpAccessPort.ts';
import MintedAttemptSource from './MintedAttemptSource.ts';

/** What a test may replace in the composition of Warps opened with one access port. */
export type WarpCompositionOverrideOptions = {
  /** Returns the id of each new write attempt: 32 lowercase hexadecimal characters. */
  readonly attempts?: () => string;
  readonly clock?: () => number;
  readonly wrapCustody?: (custody: ObservationCustodyPort) => ObservationCustodyPort;
  readonly limit?: number;
  /** The most writers a graph admits, in place of the production writer limit (#1329). */
  readonly writers?: number;
  /** Selection directory bucket capacity for a disposable runtime fixture (#1347). */
  readonly selectionDirectory?: SelectionDirectoryLayout;
};

type OverrideFunction = NonNullable<WarpCompositionOverrideOptions['attempts' | 'clock' | 'wrapCustody']>;

const KNOWN_OPTIONS: ReadonlySet<string> = new Set(['attempts', 'clock', 'wrapCustody', 'limit', 'writers', 'selectionDirectory']);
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
  readonly limit: number | undefined;
  readonly writers: number | undefined;
  readonly selectionDirectory: SelectionDirectoryLayout;

  constructor(options: WarpCompositionOverrideOptions) {
    requirePlainOptions(options);
    const { attempts, clock, wrapCustody, limit, writers, selectionDirectory } = options;
    requireFunction(attempts, 'attempts');
    requireFunction(clock, 'clock');
    requireFunction(wrapCustody, 'wrapCustody');
    requireCount(limit, 'limit');
    requireCount(writers, 'writers');
    if (selectionDirectory !== undefined && !(selectionDirectory instanceof SelectionDirectoryLayout)) {
      throw new WarpError('The selection directory override needs a SelectionDirectoryLayout', OVERRIDES_CODE);
    }
    this.selectionDirectory = selectionDirectory ?? SelectionDirectoryLayout.CURRENT;
    this.attempts = attempts === undefined ? undefined : new MintedAttemptSource(attempts);
    this.clock = clock;
    this.wrapCustody = wrapCustody;
    this.limit = limit;
    this.writers = writers;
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
    throw new WarpError('Composition overrides must be a plain object naming only attempts, clock, wrapCustody, limit, writers and selectionDirectory', OVERRIDES_CODE);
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
