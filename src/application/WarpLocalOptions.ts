import ReadBudget from '../domain/api/ReadBudget.ts';
import type { WarpWriteBudget } from '../domain/api/WarpWriteGrant.ts';
import WarpError from '../domain/errors/WarpError.ts';
import WriteOutcomeRetention, {
  WRITE_OUTCOME_BYTES,
  WRITE_OUTCOME_RECORDS,
} from '../domain/services/write/WriteOutcomeRetention.ts';
import {
  DEFAULT_LOCAL_READ_BUDGET,
  DEFAULT_LOCAL_WRITE_BUDGET,
} from '../infrastructure/adapters/LocalWarpAccessAdapter.ts';
import { MAX_CBOR_DECODE_BYTES } from '../infrastructure/codecs/CborCodec.ts';
import type LoggerPort from '../ports/LoggerPort.ts';
import GitStorage from './GitStorage.ts';
import WarpAddress from './WarpAddress.ts';
import { readWarpOpenLogger } from './WarpOpenOptions.ts';

/** Partial finite budget overrides accepted by `Warp.openLocal`. */
export type WarpLocalBudgetLimits = {
  readonly records?: number;
  readonly bytes?: number;
  readonly work?: number;
};

/** Bounded local write-outcome retention overrides for `Warp.openLocal`. */
export type WarpLocalRetentionOptions = {
  readonly maxTransitions?: number;
  readonly maxBytes?: number;
};

/** Options accepted by `Warp.openLocal(graph, options?)` (#1454). */
export type WarpLocalOptions = {
  readonly at?: string | GitStorage;
  readonly readBudget?: ReadBudget | WarpLocalBudgetLimits;
  readonly writeBudget?: WarpWriteBudget | WarpLocalBudgetLimits;
  readonly retention?: WarpLocalRetentionOptions;
  readonly logger?: LoggerPort;
};

/** Validated local open parameters ready for composition. */
export type ParsedWarpLocalOptions = {
  readonly address: WarpAddress;
  readonly readBudget: ReadBudget;
  readonly writeBudget: WarpWriteBudget;
  readonly retention: WriteOutcomeRetention | undefined;
  readonly logger: LoggerPort | undefined;
};

const KNOWN_LOCAL_OPTIONS: ReadonlySet<string> = new Set([
  'at',
  'readBudget',
  'writeBudget',
  'retention',
  'logger',
]);
const BUDGET_KEYS: ReadonlySet<string> = new Set(['records', 'bytes', 'work']);
const RETENTION_KEYS: ReadonlySet<string> = new Set(['maxTransitions', 'maxBytes']);

type PlainOptionCandidate = WarpLocalOptions | WarpLocalBudgetLimits | WarpLocalRetentionOptions;

/** Validates `graph` and `options` for `Warp.openLocal`. */
export function parseWarpLocalOptions(
  graph: string,
  options: WarpLocalOptions = {},
): ParsedWarpLocalOptions {
  if (!isPlainObjectWithKeys(options, KNOWN_LOCAL_OPTIONS)) {
    throw new WarpError(
      'Warp.openLocal options must be a plain object naming only `at`, `readBudget`, `writeBudget`, `retention` and `logger`',
      'E_WARP_LOCAL_OPTIONS',
    );
  }
  const address = WarpAddress.of(resolveStorage(options.at), graph);
  const readBudget = resolveReadBudget(options.readBudget);
  const writeBudget = resolveWriteBudget(options.writeBudget);
  const retention = resolveRetention(options.retention);
  const logger = readWarpOpenLogger(options.logger === undefined ? {} : { logger: options.logger });
  return Object.freeze({ address, readBudget, writeBudget, retention, logger });
}

function resolveStorage(at: string | GitStorage | undefined): GitStorage {
  if (at === undefined) {
    return GitStorage.root();
  }
  if (at instanceof GitStorage) {
    return at;
  }
  if (typeof at === 'string' && at.length > 0) {
    return GitStorage.at(at);
  }
  throw new WarpError('Warp.openLocal `at` must be a non-empty path or GitStorage', 'E_WARP_LOCAL_AT');
}

function resolveReadBudget(readBudget: ReadBudget | WarpLocalBudgetLimits | undefined): ReadBudget {
  if (readBudget === undefined) {
    return DEFAULT_LOCAL_READ_BUDGET;
  }
  if (readBudget instanceof ReadBudget) {
    return readBudget;
  }
  if (!isPlainObjectWithKeys(readBudget, BUDGET_KEYS)) {
    throw new WarpError(
      'Warp.openLocal `readBudget` must be a ReadBudget or plain object naming only `records`, `bytes` and `work`',
      'E_WARP_LOCAL_READ_BUDGET',
    );
  }
  return ReadBudget.of(mergeBudgetLimits(readBudget, DEFAULT_LOCAL_READ_BUDGET));
}

function resolveWriteBudget(writeBudget: WarpWriteBudget | WarpLocalBudgetLimits | undefined): WarpWriteBudget {
  if (writeBudget === undefined) {
    return DEFAULT_LOCAL_WRITE_BUDGET;
  }
  if (!isPlainObjectWithKeys(writeBudget, BUDGET_KEYS)) {
    throw new WarpError(
      'Warp.openLocal `writeBudget` must be a plain object naming only `records`, `bytes` and `work`',
      'E_WARP_LOCAL_WRITE_BUDGET',
    );
  }
  const merged = mergeBudgetLimits(writeBudget, DEFAULT_LOCAL_WRITE_BUDGET);
  if (![merged.records, merged.bytes, merged.work].every(isPositiveSafeInteger)) {
    throw new WarpError(
      'Warp.openLocal `writeBudget` limits must be positive safe integers',
      'E_WARP_LOCAL_WRITE_BUDGET',
    );
  }
  return Object.freeze(merged);
}

function mergeBudgetLimits(
  input: WarpLocalBudgetLimits,
  defaults: WarpWriteBudget,
): WarpWriteBudget {
  return {
    records: input.records === undefined ? defaults.records : input.records,
    bytes: input.bytes === undefined ? defaults.bytes : input.bytes,
    work: input.work === undefined ? defaults.work : input.work,
  };
}

function resolveRetention(
  retention: WarpLocalRetentionOptions | undefined,
): WriteOutcomeRetention | undefined {
  if (retention === undefined) {
    return undefined;
  }
  if (!isPlainObjectWithKeys(retention, RETENTION_KEYS)) {
    throw new WarpError(
      'Warp.openLocal `retention` must be a plain object naming only `maxTransitions` and `maxBytes`',
      'E_WARP_LOCAL_RETENTION',
    );
  }
  return buildRetention(retention);
}

function buildRetention(retention: WarpLocalRetentionOptions): WriteOutcomeRetention | undefined {
  const { maxTransitions, maxBytes } = retention;
  assertOptionalLimit(maxTransitions, 'maxTransitions');
  assertOptionalLimit(maxBytes, 'maxBytes');
  if (maxTransitions === undefined && maxBytes === undefined) {
    return undefined;
  }
  const records = maxTransitions ?? WRITE_OUTCOME_RECORDS;
  const bytes = maxBytes ?? WRITE_OUTCOME_BYTES;
  return new WriteOutcomeRetention({
    records,
    bytes,
    recordBytes: Math.min(MAX_CBOR_DECODE_BYTES, bytes),
  });
}

function assertOptionalLimit(value: number | undefined, name: string): void {
  if (value !== undefined && !isPositiveSafeInteger(value)) {
    throw new WarpError(
      `Warp.openLocal retention \`${name}\` must be a positive safe integer`,
      'E_WARP_LOCAL_RETENTION',
    );
  }
}

function isPlainObjectWithKeys(
  value: PlainOptionCandidate,
  allowedKeys: ReadonlySet<string>,
): boolean {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null)
    && Object.keys(value).every((key) => allowedKeys.has(key));
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}
