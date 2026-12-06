import TraversalApertureError from '../errors/TraversalApertureError.ts';
import { compareStrings } from '../utils/StringComparison.ts';

/**
 * The edge labels a traversal follows (#1052, traversal ruling 2): every label (`ALL`), or a
 * set of labels. Equivalent lists have one canonical form, sorted and without repeats, so they
 * give one question identity. A traversal reads the label from the edge's key, so an edge the
 * filter excludes needs no edge record. Traversal still charges the shared adjacency
 * records used to find the key.
 */
export default class EdgeLabelFilter {
  static readonly ALL: EdgeLabelFilter = new EdgeLabelFilter(null);

  /** The labels it admits, sorted and without repeats; null when it admits every label. */
  readonly labels: readonly string[] | null;

  private constructor(labels: readonly string[] | null) {
    this.labels = labels === null ? null : Object.freeze([...new Set(labels)].sort(compareStrings));
    Object.freeze(this);
  }

  /** A filter that admits exactly `labels`: a non-empty list of non-empty labels. */
  static of(labels: readonly string[]): EdgeLabelFilter {
    const labelCount = Array.isArray(labels) ? labels.length : 0;
    if (labelCount === 0) {
      throw new TraversalApertureError('A label filter needs a non-empty list of labels; omit it to follow every label');
    }
    const entries = [...labels];
    if (!entries.every((label) => typeof label === 'string' && label.length > 0)) {
      throw new TraversalApertureError('A label filter needs non-empty labels');
    }
    return new EdgeLabelFilter(entries);
  }

  admits(label: string): boolean {
    return this.labels === null || this.labels.includes(label);
  }

  /** The labels both admit. Two sets can share none, and the result then admits no label. */
  intersect(other: EdgeLabelFilter): EdgeLabelFilter {
    if (this.labels === null) {
      return other;
    }
    if (other.labels === null) {
      return this;
    }
    return new EdgeLabelFilter(this.labels.filter((label) => other.admits(label)));
  }

  equals(other: EdgeLabelFilter): boolean {
    if (this.labels === null || other.labels === null) {
      return this.labels === other.labels;
    }
    const theirs = other.labels;
    return this.labels.length === theirs.length && this.labels.every((label, index) => label === theirs[index]);
  }
}
