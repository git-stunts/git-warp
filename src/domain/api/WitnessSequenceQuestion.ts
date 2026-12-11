import OpticQuestionError from '../errors/OpticQuestionError.ts';
import Observer from './Observer.ts';
import { observerReadings } from './ObserverRuntime.ts';
import OpticQuestion from './OpticQuestion.ts';
import type { OpticValue } from './OpticValue.ts';
import Purpose from './Purpose.ts';

/** A declared sequence of bounded projections, pulled one target at a time. */
export default class WitnessSequenceQuestion extends OpticQuestion {
  readonly name: string;
  readonly purpose: Purpose;
  readonly #observer: Observer<OpticValue>;

  constructor(observer: Observer<OpticValue>) {
    super();
    if (!(observer instanceof Observer) || observer.cardinality !== 'many'
      || !(observer.purpose instanceof Purpose) || observer.version === null) {
      throw new OpticQuestionError('A witness sequence requires a declared many-reading observer');
    }
    this.#observer = observer;
    this.name = `${observer.id}/v${observer.version}`;
    this.purpose = observer.purpose;
    Object.freeze(this);
  }

  targets() { return observerReadings(this.#observer); }
  project(value: OpticValue): OpticValue { return Observer.decodeValue(this.#observer, value); }
}
