import OpticQuestionError from '../errors/OpticQuestionError.ts';
import ObserverProjection from '../services/query/ObserverProjection.ts';
import { matchGlob } from '../utils/matchGlob.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import type { OpticValue } from './OpticValue.ts';
import OpticQuestion from './OpticQuestion.ts';
import Purpose from './Purpose.ts';

type Properties = Readonly<Record<string, OpticValue>>;
export type WitnessTrace = (
  | { readonly kind: 'node'; readonly subject: string }
  | { readonly kind: 'edge'; readonly from: string; readonly to: string; readonly label: string }
) & { readonly properties: Properties; readonly distinctions: readonly string[] };

type Fold<Memory> = {
  readonly id: string;
  readonly purpose: Purpose;
  readonly version: number;
  readonly match: string | readonly string[];
  readonly expose?: readonly string[];
  readonly redact?: readonly string[];
  readonly distinctions: readonly string[];
  readonly initial: () => Memory;
  readonly update: (memory: Memory, trace: WitnessTrace) => Memory;
  readonly emit: (memory: Memory) => OpticValue;
};

/** A versioned projection and left fold. Each read starts with its own memory. */
export default class StructuralObserver extends OpticQuestion {
  readonly name: string;
  readonly purpose: Purpose;
  readonly plan: ObserverProjection;
  readonly start: () => (trace: WitnessTrace) => OpticValue;

  private constructor(fields: Pick<StructuralObserver, 'name' | 'purpose' | 'plan' | 'start'>) {
    super();
    this.name = fields.name;
    this.purpose = fields.purpose;
    this.plan = fields.plan;
    this.start = fields.start;
    Object.freeze(this);
  }

  static fold<Memory>(fields: Fold<Memory>): StructuralObserver {
    if (!(fields.purpose instanceof Purpose) || !Number.isSafeInteger(fields.version) || fields.version < 1) {
      throw new OpticQuestionError('A structural observer needs a purpose and positive question version');
    }
    const { initial, update, emit } = fields;
    if ([initial, update, emit].some(fn => typeof fn !== 'function')) {
      throw new OpticQuestionError('A structural observer needs initialization, update and emission functions');
    }
    const plan = new ObserverProjection({ ...fields, name: fields.id });
    const start = () => {
      let memory = initial();
      return (trace: WitnessTrace) => { memory = update(memory, trace); return emit(memory); };
    };
    return new StructuralObserver({ name: `${fields.id}/v${fields.version}`, purpose: fields.purpose, plan, start });
  }

  matches(id: string): boolean {
    const pattern = this.plan.match;
    return typeof pattern === 'string' ? matchGlob(pattern, id) : pattern.some(item => matchGlob(item, id));
  }

  projection(values: Properties) {
    const { expose, redact, distinctions } = this.plan;
    const entries = Object.entries(values)
      .filter(([key]) => (expose === null || expose.includes(key)) && redact?.includes(key) !== true)
      .sort(([left], [right]) => compareStrings(left, right));
    const properties = Object.freeze(Object.fromEntries(entries));
    return { properties, distinctions: Object.freeze(distinctions.filter(key => Object.hasOwn(properties, key))) };
  }
}
