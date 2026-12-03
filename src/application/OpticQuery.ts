import EdgeQuestion from '../domain/api/EdgeQuestion.ts';
import NodePropertyQuestion from '../domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../domain/api/NodeQuestion.ts';
import type OpticObservation from '../domain/api/OpticObservation.ts';
import type OpticQuestion from '../domain/api/OpticQuestion.ts';
import Purpose from '../domain/api/Purpose.ts';
import ReadBudget from '../domain/api/ReadBudget.ts';
import OpticError from '../domain/errors/OpticError.ts';
import OpticQuestionError from '../domain/errors/OpticQuestionError.ts';
import type ObservedWarp from './ObservedWarp.ts';
import { askObservedWarp } from './ObservedWarpRuntime.ts';

type QueryFields = {
  readonly view: ObservedWarp;
  readonly purpose: Purpose | null;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion | null;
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

  node(subject: string): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new NodeQuestion(subject) });
  }

  /** Asks whether the edge `from -label-> to` is present, named as a write names it (#1052, D1). */
  edge(from: string, to: string, label: string): OpticQuery {
    return new OpticQuery({ ...this.#fields, question: new EdgeQuestion(from, to, label) });
  }

  /** Asks for a property of the node asked about. v21 asks no property of an edge (#1277). */
  prop(key: string): OpticQuery {
    const { question } = this.#fields;
    if (!(question instanceof NodeQuestion) && !(question instanceof NodePropertyQuestion)) {
      throw new OpticQuestionError('Ask about a node before one of its properties');
    }
    return new OpticQuery({ ...this.#fields, question: new NodePropertyQuestion(question.subject, key) });
  }

  async read(): Promise<OpticObservation> {
    const { view, purpose, budget, question } = this.#fields;
    if (purpose === null) {
      throw new OpticError('A read needs a purpose: call forPurpose', {
        code: 'E_OPTIC_PURPOSE',
      });
    }
    if (question === null) {
      throw new OpticQuestionError('A read needs a question');
    }
    return await askObservedWarp(view, { purpose, budget, question });
  }
}
