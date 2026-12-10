import LiveSelector from '../../types/LiveSelector.ts';
import CoordinateSelector from '../../types/CoordinateSelector.ts';
import StrandSelector from '../../types/StrandSelector.ts';
import WorldlineSelector from '../../types/WorldlineSelector.ts';
import QueryError from '../../errors/QueryError.ts';
import ObserverProjection, { type ObserverProjectionFields } from './ObserverProjection.ts';
import type { ObserverConfig, WorldlineSource } from '../../capabilities/QueryCapability.ts';

export type ObserverPlanFields = ObserverProjectionFields & {
  readonly source: WorldlineSelector | WorldlineSource;
};

/** Runtime-backed source/config plan for an observer reading. */
export default class ObserverPlan {
  readonly #source: WorldlineSelector;
  readonly #projection: ObserverProjection;
  readonly name: ObserverProjection['name'];
  readonly match: ObserverProjection['match'];
  readonly expose: ObserverProjection['expose'];
  readonly redact: ObserverProjection['redact'];
  readonly basis: ObserverProjection['basis'];
  readonly sourceKind: WorldlineSource['kind'];

  constructor(fields: ObserverPlanFields) {
    const checkedFields = requireFields(fields);
    const source = WorldlineSelector.from(checkedFields.source).clone();
    this.#source = source;
    this.#projection = new ObserverProjection(checkedFields);
    this.name = this.#projection.name;
    this.match = this.#projection.match;
    this.expose = this.#projection.expose;
    this.redact = this.#projection.redact;
    this.basis = this.#projection.basis;
    this.sourceKind = selectorToSource(source).kind;
    Object.freeze(this);
  }

  get source(): WorldlineSource {
    return selectorToSource(this.#source);
  }

  toConfig(): ObserverConfig { return this.#projection.toConfig(); }
}

function requireFields(fields: ObserverPlanFields | null | undefined): ObserverPlanFields {
  if (fields !== null && typeof fields === 'object') {
    return fields;
  }
  throw new QueryError('observer plan requires object fields', {
    code: 'E_OBSERVER_PLAN_FIELDS',
  });
}

function selectorToSource(source: WorldlineSelector): WorldlineSource {
  if (source instanceof LiveSelector) {
    return source.toDTO();
  }
  if (source instanceof CoordinateSelector) {
    return source.toDTO();
  }
  if (source instanceof StrandSelector) {
    return source.toDTO();
  }
  throw new QueryError(`unrecognized observer plan source kind: ${source.constructor.name}`, {
    code: 'E_OBSERVER_PLAN_SOURCE_UNKNOWN',
    context: { sourceKind: source.constructor.name },
  });
}
