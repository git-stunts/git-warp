import OpticQuestionError from '../errors/OpticQuestionError.ts';
import { compareStrings } from '../utils/StringComparison.ts';

/** What a caller asks each selected element to show. */
export type PresenceCriteriaFields = {
  /** The property keys the element must have, all of them. A property set to null counts; a cleared one does not. */
  readonly properties?: readonly string[];
  /** True to select only elements that have a content attachment; false or omitted asks nothing about content. */
  readonly content?: boolean;
};

/**
 * The part of a selection that nodes and edges share (#816 S4), in canonical form: all of
 * `properties` and, when `content` is true, a content attachment. The keys are sorted and each
 * appears once, so two selections that ask the same are equal.
 */
export default abstract class PresenceCriteria {
  readonly properties: readonly string[];
  readonly content: boolean;

  protected constructor(criteria: PresenceCriteriaFields) {
    this.properties = Object.freeze([...new Set(requireKeys(criteria.properties ?? []))].sort(compareStrings));
    this.content = requireFlag(criteria.content ?? false);
  }

  /** Whether two selections, either of which may be absent, are the same. */
  static same(left: PresenceCriteria | null, right: PresenceCriteria | null): boolean {
    return left === null || right === null ? left === right : left.equals(right);
  }

  /** Whether `other` selects the same kind of element by the same criteria. */
  abstract equals(other: PresenceCriteria): boolean;

  /** True when nothing is asked of an element. */
  protected asksNothing(): boolean {
    return this.properties.length === 0 && !this.content;
  }

  protected samePresence(other: PresenceCriteria): boolean {
    return this.content === other.content
      && this.properties.length === other.properties.length
      && this.properties.every((key, position) => key === other.properties[position]);
  }
}

function requireKeys(keys: readonly string[]): readonly string[] {
  if (!listsKeys(keys)) {
    throw new OpticQuestionError('A selection takes its properties as non-empty string keys');
  }
  return keys;
}

function listsKeys(keys: readonly string[]): boolean {
  // findIndex() visits the holes of a sparse array; every() skips them.
  return Array.isArray(keys) && keys.findIndex((key) => typeof key !== 'string' || key.length === 0) === -1;
}

function requireFlag(content: boolean): boolean {
  if (typeof content !== 'boolean') {
    throw new OpticQuestionError('A selection takes content as true or false');
  }
  return content;
}
