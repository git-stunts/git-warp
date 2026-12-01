import WarpError from '../domain/errors/WarpError.ts';
import ObservationAttemptSourcePort from '../ports/ObservationAttemptSourcePort.ts';
import type ObservationCustodyPort from '../ports/ObservationCustodyPort.ts';
import WarpAccessPort from '../ports/WarpAccessPort.ts';

/** What a test may replace in the composition of Warps opened with one access port. */
export type WarpCompositionOverrideOptions = {
  readonly attempts?: ObservationAttemptSourcePort;
  readonly clock?: () => number;
  readonly wrapCustody?: (custody: ObservationCustodyPort) => ObservationCustodyPort;
  readonly limit?: number;
};

const KNOWN_OPTIONS: ReadonlySet<string> = new Set(['attempts', 'clock', 'wrapCustody', 'limit']);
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

  constructor(options: WarpCompositionOverrideOptions) {
    requirePlainOptions(options);
    const { attempts, clock, wrapCustody, limit } = options;
    requireAttempts(attempts);
    requireFunction(clock, 'clock');
    requireFunction(wrapCustody, 'wrapCustody');
    requireLimit(limit);
    this.attempts = attempts;
    this.clock = clock;
    this.wrapCustody = wrapCustody;
    this.limit = limit;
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
    throw new WarpError('Composition overrides must be a plain object naming only attempts, clock, wrapCustody and limit', OVERRIDES_CODE);
  }
}

function isPlainObject(options: WarpCompositionOverrideOptions): boolean {
  if (typeof options !== 'object' || options === null) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(options);
  return prototype === Object.prototype || prototype === null;
}

function requireAttempts(attempts: ObservationAttemptSourcePort | undefined): void {
  if (attempts !== undefined && !(attempts instanceof ObservationAttemptSourcePort)) {
    throw new WarpError('Composition override attempts must be an ObservationAttemptSourcePort', OVERRIDES_CODE);
  }
}

function requireFunction(value: (() => number) | ((custody: ObservationCustodyPort) => ObservationCustodyPort) | undefined, name: string): void {
  if (value !== undefined && typeof value !== 'function') {
    throw new WarpError(`Composition override ${name} must be a function`, OVERRIDES_CODE);
  }
}

function requireLimit(limit: number | undefined): void {
  if (limit !== undefined && !(Number.isSafeInteger(limit) && limit > 0)) {
    throw new WarpError('Composition override limit must be a positive safe integer', OVERRIDES_CODE);
  }
}
