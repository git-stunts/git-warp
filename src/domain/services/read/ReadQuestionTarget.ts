import type EdgeQuestion from '../../api/EdgeQuestion.ts';
import EdgesAroundQuestion from '../../api/EdgesAroundQuestion.ts';
import type { EdgeIntentFields } from '../../api/Intent.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';

/** What a question names, for the access boundary to decide: a node and property, or an edge. */
export type ReadQuestionTarget = {
  readonly subject: string | null;
  readonly key: string | null;
  readonly edge: EdgeIntentFields | null;
};

/**
 * The target an answerable question names. An edges-around question names only its centre
 * node: the access boundary does not see the edges or neighbours a page will emit.
 */
export default function readQuestionTarget(question: NodeQuestion | NodePropertyQuestion | EdgeQuestion | EdgesAroundQuestion): ReadQuestionTarget {
  if (question instanceof NodePropertyQuestion) {
    return { subject: question.subject, key: question.key, edge: null };
  }
  if (question instanceof NodeQuestion || question instanceof EdgesAroundQuestion) {
    return { subject: question.subject, key: null, edge: null };
  }
  return { subject: null, key: null, edge: { from: question.from, to: question.to, label: question.label } };
}
