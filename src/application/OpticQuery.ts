import StructuralObserver from '../domain/api/StructuralObserver.ts';
import WitnessSequenceQuestion from '../domain/api/WitnessSequenceQuestion.ts';
import Observer from '../domain/api/Observer.ts';
import type { OpticValue } from '../domain/api/OpticValue.ts';
import WitnessPropertyQuestion from '../domain/api/WitnessPropertyQuestion.ts';
import ContentQuestion from '../domain/api/ContentQuestion.ts';
import EdgeSelection, { type EdgeSelectionCriteria } from '../domain/api/EdgeSelection.ts';
import EdgeSelectionQuestion from '../domain/api/EdgeSelectionQuestion.ts';
import EntityInventoryQuestion from '../domain/api/EntityInventoryQuestion.ts';
import NodeSelection, { type NodeSelectionCriteria } from '../domain/api/NodeSelection.ts';
import NodeSelectionQuestion from '../domain/api/NodeSelectionQuestion.ts';
import EdgeQuestion from '../domain/api/EdgeQuestion.ts';
import EdgesAroundQuestion from '../domain/api/EdgesAroundQuestion.ts';
import PageContinuation from '../domain/api/PageContinuation.ts';
import PagedOpticQuestion from '../domain/api/PagedOpticQuestion.ts';
import PageSize from '../domain/api/PageSize.ts';
import TraversalAperture, { type TraversalBounds } from '../domain/api/TraversalAperture.ts';
import TraversalQuestion from '../domain/api/TraversalQuestion.ts';
import PageSizeError from '../domain/errors/PageSizeError.ts';
import NodePropertyQuestion from '../domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../domain/api/NodeQuestion.ts';
import type OpticObservation from '../domain/api/OpticObservation.ts';
import type OpticQuestion from '../domain/api/OpticQuestion.ts';
import Purpose from '../domain/api/Purpose.ts';
import ReadBudget from '../domain/api/ReadBudget.ts';
import OpticError from '../domain/errors/OpticError.ts';
import OpticQuestionError from '../domain/errors/OpticQuestionError.ts';
import { askObservedRead, type ObservedView } from './ObservedReadRuntime.ts';

type QueryFields = {
  readonly retention?: 'coordinate';
  readonly view: ObservedView;
  readonly purpose: Purpose | null;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion | null;
  /** The page this query resumes; omitted or null for a first read. */
  readonly continuation?: PageContinuation | null;
};

/** An immutable question. Building one reads nothing: `read` starts its one execution. */
export default class OpticQuery {
  readonly #fields: QueryFields;

  constructor(fields: QueryFields) {
    this.#fields = Object.freeze({ ...fields });
    Object.freeze(this);
  }

  forPurpose(purpose: Purpose): OpticQuery {
    if (!(purpose instanceof Purpose)) {
      throw new OpticError('forPurpose requires a Purpose instance', {
        code: 'E_OPTIC_PURPOSE',
      });
    }
    return new OpticQuery({ ...this.#fields, purpose });
  }

  /** Asks for a budget instead of the observer's default. Policy may still refuse it. */
  withBudget(budget: ReadBudget): OpticQuery {
    if (!(budget instanceof ReadBudget)) {
      throw new OpticError('withBudget requires a ReadBudget instance', {
        code: 'E_OPTIC_BUDGET',
      });
    }
    return new OpticQuery({ ...this.#fields, budget });
  }

  /** Asks custody to retain the evidence and issue a Coordinate on completion. */
  withCoordinate(): OpticQuery {
    return new OpticQuery({ ...this.#fields, retention: 'coordinate' });
  }

  witness(observer: Observer<OpticValue> | StructuralObserver): OpticQuery {
    const question = witnessQuestion(observer);
    const purpose = this.#fields.purpose ?? question.purpose;
    return new OpticQuery({ ...this.#fields, purpose, question });
  }

  entities(): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new EntityInventoryQuestion() });
  }

  /**
   * Asks for the live nodes that have every property key in `properties` and, when `content` is
   * true, a content attachment, one page per read (#816). It needs at least one criterion. The
   * read opens the records of the nodes it selects and of no other node.
   */
  nodesWith(criteria: NodeSelectionCriteria): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new NodeSelectionQuestion(NodeSelection.of(criteria)) });
  }

  /**
   * Asks for the present edges that have the label `label`, every property key in `properties`
   * and, when `content` is true, a content attachment, one page per read (#816). It needs at
   * least one criterion. An edge is present when it and both its nodes are alive.
   */
  edgesWith(criteria: EdgeSelectionCriteria): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new EdgeSelectionQuestion(EdgeSelection.of(criteria)) });
  }

  node(subject: string): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new NodeQuestion(subject) });
  }

  /** Asks for the attachment of the selected node or edge. */
  content(): OpticQuery {
    const owner = this.#fields.question;
    if (!(owner instanceof NodeQuestion || owner instanceof EdgeQuestion)) {
      throw new OpticQuestionError('Select a node or edge before asking for its content');
    }
    return new OpticQuery({ ...this.#fields, question: new ContentQuestion(owner) });
  }

  /** Asks whether the edge `from -label-> to` is present, named as a write names it (#1052, D1). */
  edge(from: string, to: string, label: string): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new EdgeQuestion(from, to, label) });
  }

  /** Asks for a property of the node asked about. An edge property question is not yet supported (#1277). */
  prop(key: string): OpticQuery {
    const { question } = this.#fields;
    if (!(question instanceof NodeQuestion) && !(question instanceof NodePropertyQuestion)) {
      throw new OpticQuestionError('Ask about a node before one of its properties');
    }
    return new OpticQuery({ ...this.#fields, question: new NodePropertyQuestion(question.subject, key) });
  }

  /** Asks for the edges around the node asked about, one page per read (#1052, D1). */
  edgesAround(): OpticQuery {
    const { question } = this.#fields;
    if (!(question instanceof NodeQuestion)) {
      throw new OpticQuestionError('Ask about a node before the edges around it');
    }
    return new OpticQuery({ ...this.#fields, question: new EdgesAroundQuestion(question.subject) });
  }

  /**
   * Asks for a breadth-first traversal from the node asked about, one page per read (#1052).
   * `maxDepth` is required; `direction` defaults to outgoing edges and `labels` to every label.
   * The access boundary decides the whole aperture, and a continuation must ask the same one.
   */
  traverse(bounds: TraversalBounds): OpticQuery {
    const { question } = this.#fields;
    if (!(question instanceof NodeQuestion)) {
      throw new OpticQuestionError('Ask about a node before a traversal from it');
    }
    return new OpticQuery({ ...this.#fields, question: new TraversalQuestion(TraversalAperture.of({ ...bounds, origin: question.subject })) });
  }

  /** Sets how many readings one page emits. Only a pageable question has pages. */
  page(size: PageSize): OpticQuery {
    const { question } = this.#fields;
    if (!(question instanceof PagedOpticQuestion)) {
      throw new OpticQuestionError('Only a pageable question, such as nodesWith, edgesWith, edgesAround or traverse, has pages');
    }
    if (!(size instanceof PageSize)) {
      throw new PageSizeError('page requires a PageSize instance');
    }
    return new OpticQuery({ ...this.#fields, question: question.withPageSize(size) });
  }

  /**
   * Reads the next page of a paged read. The continuation comes from the previous page's
   * `ContinuedCoverage`, admits one read, and must be asked with the same question, observer
   * and purpose.
   */
  resume(continuation: PageContinuation): OpticQuery {
    if (!(continuation instanceof PageContinuation)) {
      throw new OpticError('resume requires a PageContinuation from a ContinuedCoverage', { code: 'E_OPTIC_CONTINUATION' });
    }
    return new OpticQuery({ ...this.#fields, continuation });
  }

  async read(): Promise<OpticObservation> {
    const { view, purpose, budget, question, continuation } = this.#fields;
    if (purpose === null) {
      throw new OpticError('A read needs a purpose: call forPurpose', {
        code: 'E_OPTIC_PURPOSE',
      });
    }
    if (question === null) {
      throw new OpticQuestionError('A read needs a question');
    }
    requireWitnessPurpose(question, purpose);
    return await askObservedRead(view, { purpose, budget, question, continuation: continuation ?? null, ...(this.#fields.retention && { retention: this.#fields.retention }) });
  }
}

function witnessQuestion(observer: Observer<OpticValue> | StructuralObserver) {
  if (observer instanceof StructuralObserver) { return observer; }
  if (!(observer instanceof Observer)) { throw new OpticQuestionError('A witness requires an observer'); }
  return observer.cardinality === 'many' ? new WitnessSequenceQuestion(observer) : new WitnessPropertyQuestion(observer);
}

function requireWitnessPurpose(question: OpticQuestion, purpose: Purpose): void {
  if (question instanceof StructuralObserver || question instanceof WitnessSequenceQuestion || question instanceof WitnessPropertyQuestion) {
    if (purpose.toString() !== question.purpose.toString()) {
      throw new OpticQuestionError('A witness requires its declared purpose');
    }
  }
}
