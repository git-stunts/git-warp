import OpticQuestionError from '../errors/OpticQuestionError.ts';
import PresenceCriteria, { type PresenceCriteriaFields } from './PresenceCriteria.ts';

/** What a caller asks each selected node to show. At least one criterion is required. */
export type NodeSelectionCriteria = PresenceCriteriaFields;

/**
 * The criteria of a node selection (#816 S4) in canonical form: every live node that has all
 * of `properties` and, when `content` is true, a content attachment. The selection is part of
 * the question's identity: a continuation must ask the same one, and the access boundary
 * decides the whole selection.
 */
export default class NodeSelection extends PresenceCriteria {
  private constructor(criteria: NodeSelectionCriteria) {
    super(criteria);
    if (this.asksNothing()) {
      throw new OpticQuestionError('A node selection needs at least one property key, or content');
    }
    Object.freeze(this);
  }

  static of(criteria: NodeSelectionCriteria): NodeSelection {
    return new NodeSelection(criteria);
  }

  equals(other: PresenceCriteria): boolean {
    return other instanceof NodeSelection && this.samePresence(other);
  }
}
