import StructuralObserver from '../../api/StructuralObserver.ts';
import WitnessSequenceQuestion from '../../api/WitnessSequenceQuestion.ts';
import WitnessPropertyQuestion from '../../api/WitnessPropertyQuestion.ts';
import EntityInventoryQuestion from '../../api/EntityInventoryQuestion.ts';
import ContentQuestion from '../../api/ContentQuestion.ts';
import EdgeQuestion from '../../api/EdgeQuestion.ts';
import type EdgesAroundQuestion from '../../api/EdgesAroundQuestion.ts';
import type EdgeSelection from '../../api/EdgeSelection.ts';
import EdgeSelectionQuestion from '../../api/EdgeSelectionQuestion.ts';
import type { EdgeIntentFields } from '../../api/Intent.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import type NodeSelection from '../../api/NodeSelection.ts';
import NodeSelectionQuestion from '../../api/NodeSelectionQuestion.ts';
import type NodeQuestion from '../../api/NodeQuestion.ts';
import type TraversalAperture from '../../api/TraversalAperture.ts';
import TraversalQuestion from '../../api/TraversalQuestion.ts';

/** What a question names, for the access boundary to decide: a node and property, an edge, a traversal aperture, or a selection. */
export type ReadQuestionTarget = {
  readonly subject: string | null;
  readonly key: string | null;
  readonly edge: EdgeIntentFields | null;
  readonly aperture: TraversalAperture | null;
  /** Present only for a node or edge selection. */
  readonly selection?: NodeSelection | EdgeSelection;
};

/** The questions that name no node, edge or property by themselves. */
type GraphWideQuestion = StructuralObserver | EntityInventoryQuestion | SelectionQuestion | WitnessSequenceQuestion;

type SelectionQuestion = NodeSelectionQuestion | EdgeSelectionQuestion;

/** A question the cone read executor answers. */
export type AnswerableQuestion = StructuralObserver | WitnessSequenceQuestion | WitnessPropertyQuestion | EntityInventoryQuestion | SelectionQuestion | ContentQuestion | NodeQuestion | NodePropertyQuestion | EdgeQuestion | EdgesAroundQuestion | TraversalQuestion;

/**
 * The target an answerable question names. An edges-around question names only its centre
 * node: the access boundary does not see the edges or neighbours a page will emit. A traversal
 * names its origin and its whole aperture, so the boundary decides everything it may reach. A
 * selection names what each node or edge must show, and no node or edge.
 */
export default function readQuestionTarget(question: AnswerableQuestion): ReadQuestionTarget {
  return targetOfOwner(question instanceof ContentQuestion ? question.owner : question);
}

function targetOfOwner(question: Exclude<AnswerableQuestion, ContentQuestion>): ReadQuestionTarget {
  if (graphWide(question)) { return graphWideTarget(question); }
  if (propertyTarget(question)) {
    return { subject: question.subject, key: question.key, edge: null, aperture: null };
  }
  if (question instanceof TraversalQuestion) {
    return { subject: question.subject, key: null, edge: null, aperture: question.aperture };
  }
  if (question instanceof EdgeQuestion) {
    return { subject: null, key: null, edge: { from: question.from, to: question.to, label: question.label }, aperture: null };
  }
  return { subject: question.subject, key: null, edge: null, aperture: null };
}

function graphWideTarget(question: GraphWideQuestion): ReadQuestionTarget {
  const target = { subject: null, key: null, edge: null, aperture: null };
  return selects(question) ? { ...target, selection: question.selection } : target;
}

function graphWide(question: AnswerableQuestion): question is GraphWideQuestion {
  return question instanceof StructuralObserver || inventoryOrSelection(question) || question instanceof WitnessSequenceQuestion;
}

function inventoryOrSelection(question: AnswerableQuestion): question is EntityInventoryQuestion | SelectionQuestion {
  return question instanceof EntityInventoryQuestion || selects(question);
}

function selects(question: AnswerableQuestion): question is SelectionQuestion {
  return question instanceof NodeSelectionQuestion || question instanceof EdgeSelectionQuestion;
}

function propertyTarget(question: AnswerableQuestion): question is NodePropertyQuestion | WitnessPropertyQuestion {
  return question instanceof NodePropertyQuestion || question instanceof WitnessPropertyQuestion;
}
