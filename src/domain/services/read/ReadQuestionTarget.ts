import type EdgeQuestion from '../../api/EdgeQuestion.ts';
import type { EdgeIntentFields } from '../../api/Intent.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';

/** What a question names, for the access boundary to decide: a node and property, or an edge. */
export type ReadQuestionTarget = {
  readonly subject: string | null;
  readonly key: string | null;
  readonly edge: EdgeIntentFields | null;
};

/** The target an answerable question names. */
export default function readQuestionTarget(question: NodeQuestion | NodePropertyQuestion | EdgeQuestion): ReadQuestionTarget {
  if (question instanceof NodePropertyQuestion) {
    return { subject: question.subject, key: question.key, edge: null };
  }
  if (question instanceof NodeQuestion) {
    return { subject: question.subject, key: null, edge: null };
  }
  return { subject: null, key: null, edge: { from: question.from, to: question.to, label: question.label } };
}
