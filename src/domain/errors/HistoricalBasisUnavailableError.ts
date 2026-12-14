import WarpError from './WarpError.ts';

/** Error code raised when a pinned historical basis cannot be resolved without fallback replay (#1484). */
export const E_HISTORICAL_BASIS_UNAVAILABLE = 'E_HISTORICAL_BASIS_UNAVAILABLE';

/** Structured locator details attached to a historical basis unavailability failure (#1484). */
export type HistoricalBasisUnavailableFields = Readonly<{
  readonly lane: string;
  readonly coordinate?: string;
  readonly revision?: string;
  readonly derivationId?: string;
  readonly reason?: string;
}>;

/** Fail-closed error raised when a pinned historical basis is unavailable in O(1) lookup (#1484). */
export default class HistoricalBasisUnavailableError extends WarpError {
  readonly lane: string;
  readonly coordinate: string | null;
  readonly revision: string | null;
  readonly derivationId: string | null;
  readonly reason: string | null;

  constructor(fields: HistoricalBasisUnavailableFields) {
    super(`Historical basis for lane ${fields.lane} is unavailable`, E_HISTORICAL_BASIS_UNAVAILABLE, {
      context: buildContext(fields),
    });
    this.lane = fields.lane;
    this.coordinate = fields.coordinate ?? null;
    this.revision = fields.revision ?? null;
    this.derivationId = fields.derivationId ?? null;
    this.reason = fields.reason ?? null;
    Object.freeze(this);
  }
}

function buildContext(fields: HistoricalBasisUnavailableFields): Readonly<Record<string, string>> {
  const entries: Array<readonly [string, string]> = [['lane', fields.lane]];
  appendOptional(entries, 'coordinate', fields.coordinate);
  appendOptional(entries, 'revision', fields.revision);
  appendOptional(entries, 'derivationId', fields.derivationId);
  appendOptional(entries, 'reason', fields.reason);
  return Object.freeze(Object.fromEntries(entries));
}

function appendOptional(entries: Array<readonly [string, string]>, key: string, value: string | undefined): void {
  if (value !== undefined) {
    entries.push([key, value]);
  }
}
