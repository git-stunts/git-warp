/**
 * WorldlineSelector — abstract base for worldline selector descriptors.
 *
 * A worldline selector specifies which worldline an observer projects.
 * Three variants: LiveSelector (canonical worldline),
 * CoordinateSelector (hypothetical worldline at specific writer tips),
 * StrandSelector (single writer's isolated worldline).
 *
 * @module domain/types/WorldlineSelector
 */

import QueryError from '../errors/QueryError.ts';

type WorldlineSelectorCtor = new (...args: never[]) => WorldlineSelector;

/**
 * Validates a ceiling value. Must be null, undefined, or a non-negative integer.
 */
function validateCeiling(ceiling: number | null | undefined): number | null {
  if (ceiling === undefined || ceiling === null) {
    return null;
  }
  if (typeof ceiling !== 'number' || !Number.isInteger(ceiling) || ceiling < 0) {
    throw new QueryError(`ceiling must be null or a non-negative integer, got ${typeof ceiling === 'number' ? ceiling : typeof ceiling}`, { code: QueryError.E_SELECTOR_INVALID });
  }
  return ceiling;
}

/**
 * Subclass registry — populated by each subclass module on import.
 * A keyed map admits registered kinds only; inherited object names never match.
 */
const registry = new Map<string, WorldlineSelectorCtor>();
let registryFrozen = false;

/**
 * Abstract base for worldline selectors.
 *
 * Subclasses: LiveSelector, CoordinateSelector, StrandSelector.
 * Use WorldlineSelector.from() to convert plain { kind } objects
 * at API boundaries.
 */
class WorldlineSelector {
  /**
   * Deep-clone this selector.
   */
  clone(): WorldlineSelector {
    throw new QueryError('WorldlineSelector.clone() is abstract', { code: QueryError.E_SELECTOR_ABSTRACT });
  }

  /**
   * Convert this selector to a plain DTO matching the WorldlineSource shape.
   */
  toDTO(): { kind: string; [key: string]: unknown } { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
    throw new QueryError('WorldlineSelector.toDTO() is abstract', { code: QueryError.E_SELECTOR_ABSTRACT });
  }

  /**
   * Register a subclass for use in from().
   */
  static _register(kind: string, ctor: WorldlineSelectorCtor): void {
    if (registryFrozen) {
      throw new QueryError('WorldlineSelector registry is frozen — cannot register after first use', { code: QueryError.E_SELECTOR_REGISTRY_FROZEN });
    }
    registry.set(kind, ctor);
  }

  /**
   * Normalize a raw source descriptor into a WorldlineSelector instance.
   *
   * Accepts class instances (returned as-is), plain { kind } objects
   * (converted to the appropriate subclass), and null/undefined
   * (defaults to LiveSelector).
   */
  static from(raw: WorldlineSelector | { kind: string; [key: string]: unknown } | null | undefined): WorldlineSelector { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
    if (raw instanceof WorldlineSelector) {
      return raw;
    }
    // Freeze registry on first use — prevents post-init hijacking
    registryFrozen = true;
    return fromPlainObject(raw);
  }
}

/**
 * Builds a WorldlineSelector from a plain object or null/undefined.
 *
 * Note: the kind->constructor-args mapping is hardcoded for the three
 * known selector kinds. Adding a new kind requires editing this function.
 *
 * Kept separate from the class to reduce static from() complexity.
 */
function fromPlainObject(raw: { kind: string; [key: string]: unknown } | null | undefined): WorldlineSelector { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const value = raw ?? { kind: 'live' };
  const { kind } = value;
  const Ctor = registry.get(kind);
  if (Ctor === undefined) {
    throw new QueryError(`unknown worldline selector kind: ${String(kind)}`, { code: QueryError.E_SELECTOR_INVALID }); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  }
  if (kind === 'live') {
    return new (Ctor as new (ceiling: unknown) => WorldlineSelector)(value['ceiling']); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  }
  if (kind === 'coordinate') {
    return new (Ctor as new (frontier: unknown, ceiling: unknown, checkpointSha: unknown) => WorldlineSelector)(value['frontier'], value['ceiling'], value['checkpointSha']); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  }
  return new (Ctor as new (strandId: unknown, ceiling: unknown) => WorldlineSelector)(value['strandId'], value['ceiling']); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
}

export { validateCeiling };
export default WorldlineSelector;
