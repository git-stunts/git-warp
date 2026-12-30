import OpticQuestionError from '../errors/OpticQuestionError.ts';
import { compareStrings } from '../utils/StringComparison.ts';

/** What a caller asks each selected node to show. At least one criterion is required. */
export type NodeSelectionCriteria = {
  /** The property keys the node must have, all of them. A property set to null counts; a cleared one does not. */
  readonly properties?: readonly string[];
  /** True to select only nodes that have a content attachment; false or omitted asks nothing about content. */
  readonly content?: boolean;
};

/**
 * The criteria of a node selection (#816 S4) in canonical form: every live node that has all
 * of `properties` and, when `content` is true, a content attachment. The keys are sorted and
 * each appears once, so two selections that ask the same are equal. The selection is part of
 * the question's identity: a continuation must ask the same one, and the access boundary
 * decides the whole selection.
 */
export default class NodeSelection {
  readonly properties: readonly string[];
  readonly content: boolean;

  private constructor(properties: readonly string[], content: boolean) {
    this.properties = Object.freeze([...new Set(properties)].sort(compareStrings));
    this.content = content;
    Object.freeze(this);
  }

  static of(criteria: NodeSelectionCriteria): NodeSelection {
    const properties = requireKeys(criteria.properties ?? []);
    const content = requireFlag(criteria.content ?? false);
    if (properties.length === 0 && !content) {
      throw new OpticQuestionError('A node selection needs at least one property key, or content');
    }
    return new NodeSelection(properties, content);
  }

  /** Whether two selections, either of which may be absent, are the same. */
  static same(left: NodeSelection | null, right: NodeSelection | null): boolean {
    return left === null || right === null ? left === right : left.equals(right);
  }

  equals(other: NodeSelection): boolean {
    return this.content === other.content
      && this.properties.length === other.properties.length
      && this.properties.every((key, position) => key === other.properties[position]);
  }
}

function requireKeys(keys: readonly string[]): readonly string[] {
  if (!listsKeys(keys)) {
    throw new OpticQuestionError('A node selection takes its properties as non-empty string keys');
  }
  return keys;
}

function listsKeys(keys: readonly string[]): boolean {
  // findIndex() visits the holes of a sparse array; every() skips them.
  return Array.isArray(keys) && keys.findIndex((key) => typeof key !== 'string' || key.length === 0) === -1;
}

function requireFlag(content: boolean): boolean {
  if (typeof content !== 'boolean') {
    throw new OpticQuestionError('A node selection takes content as true or false');
  }
  return content;
}
