import OpticQuestionError from '../errors/OpticQuestionError.ts';
import Observer from './Observer.ts';
import { requireObserverReading } from './ObserverRuntime.ts';
import OpticQuestion from './OpticQuestion.ts';
import projectWitnessReading from './projectWitnessReading.ts';
import type OpticReading from './OpticReading.ts';
import type { OpticValue } from './OpticValue.ts';
import Purpose from './Purpose.ts';

/** One declared observer projection over the captured property of a node. */
export default class WitnessPropertyQuestion extends OpticQuestion {
  readonly name: string;
  readonly purpose: Purpose;
  readonly subject: string;
  readonly key: string;
  readonly #observer: Observer<OpticValue>;

  constructor(observer: Observer<OpticValue>) {
    super();
    if (!(observer instanceof Observer) || !(observer.purpose instanceof Purpose) || observer.version === null) {
      throw new OpticQuestionError('A witness requires an observer with a declared purpose and question version');
    }
    const target = requireObserverReading(observer).descriptor;
    if (target.kind !== 'property.get') { throw new OpticQuestionError('Expected a property observer'); }
    this.#observer = observer;
    this.name = `${observer.id}/v${observer.version}`;
    this.purpose = observer.purpose;
    this.subject = target.subject;
    this.key = target.key;
    Object.freeze(this);
  }

  project(reading: OpticReading): OpticReading {
    return projectWitnessReading(reading, value => Observer.decodeValue(this.#observer, value));
  }
}
