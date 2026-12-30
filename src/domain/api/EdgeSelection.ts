import OpticQuestionError from '../errors/OpticQuestionError.ts';
import PresenceCriteria, { type PresenceCriteriaFields } from './PresenceCriteria.ts';

/** What a caller asks of each selected edge. At least one criterion is required. */
export type EdgeSelectionCriteria = PresenceCriteriaFields & {
  /** The label the edge must have; omitted asks nothing about the label. */
  readonly label?: string;
};

/**
 * The criteria of an edge selection (#816 S4) in canonical form: every present edge that has
 * the label `label`, all of `properties` and, when `content` is true, a content attachment. As
 * for a `NodeSelection`, it is part of the question's identity, and the access boundary decides
 * the whole selection.
 */
export default class EdgeSelection extends PresenceCriteria {
  /** The label each edge must have, or null when the selection asks nothing about it. */
  readonly label: string | null;

  private constructor(criteria: EdgeSelectionCriteria) {
    super(criteria);
    this.label = criteria.label === undefined ? null : requireLabel(criteria.label);
    if (this.label === null && this.asksNothing()) {
      throw new OpticQuestionError('An edge selection needs a label, at least one property key, or content');
    }
    Object.freeze(this);
  }

  static of(criteria: EdgeSelectionCriteria): EdgeSelection {
    return new EdgeSelection(criteria);
  }

  equals(other: PresenceCriteria): boolean {
    return other instanceof EdgeSelection && this.label === other.label && this.samePresence(other);
  }
}

function requireLabel(label: string): string {
  if (typeof label !== 'string' || label.length === 0) {
    throw new OpticQuestionError('An edge selection takes its label as a non-empty string');
  }
  return label;
}
