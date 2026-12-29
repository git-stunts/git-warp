import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import { MAX_REF_LISTING_ENTRIES } from '../../domain/services/cone/RefListingLimit.ts';

/** One `for-each-ref --format='%(objectname) %(refname)'` line. */
const REF_TARGET_LINE = /^([0-9a-f]{40}|[0-9a-f]{64}) (\S+)$/u;
/** `for-each-ref` printed a line that is not an object id and a ref name. */
export const E_REF_LISTING_MALFORMED = 'E_REF_LISTING_MALFORMED';

/**
 * Validates an optional ref-target listing cap as an integer from 0 to
 * `MAX_REF_LISTING_ENTRIES`, the largest `--count` that `for-each-ref` accepts (#1484, #1500).
 */
export function validateRefListingMaxEntries(maxEntries: number | undefined): number | undefined {
  if (maxEntries !== undefined && !isRefListingCap(maxEntries)) {
    throw new AdapterValidationError(
      `maxEntries must be an integer from 0 to ${String(MAX_REF_LISTING_ENTRIES)}`,
      { context: { maxEntries } },
    );
  }
  return maxEntries;
}

function isRefListingCap(maxEntries: number): boolean {
  return Number.isSafeInteger(maxEntries) && maxEntries >= 0 && maxEntries <= MAX_REF_LISTING_ENTRIES;
}

/** The `for-each-ref` arguments that list refs under `prefix` with their targets, optionally bounded (#1484). */
export function refTargetListingArgs(prefix: string, maxEntries?: number): string[] {
  const validated = validateRefListingMaxEntries(maxEntries);
  const args = ['for-each-ref', '--format=%(objectname) %(refname)'];
  if (validated !== undefined && validated > 0) {
    args.push(`--count=${String(validated)}`);
  }
  args.push(prefix);
  return args;
}

/** Parses that listing into ref name → object id, refusing any line it cannot read. */
export function parseRefTargetListing(output: string, prefix: string): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();
  for (const line of output.split('\n').filter((each) => each.trim() !== '')) {
    const [ref, oid] = parseRefTargetLine(line, prefix);
    targets.set(ref, oid);
  }
  return targets;
}

function parseRefTargetLine(line: string, prefix: string): readonly [string, string] {
  const match = REF_TARGET_LINE.exec(line);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new PersistenceError(`Malformed for-each-ref line: ${line}`, E_REF_LISTING_MALFORMED, { context: { ref: prefix } });
  }
  return [match[2], match[1]];
}
