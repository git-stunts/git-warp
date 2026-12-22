import LiveSelector from '../../types/LiveSelector.ts';
import CoordinateSelector from '../../types/CoordinateSelector.ts';
import StrandSelector from '../../types/StrandSelector.ts';
import WorldlineSelector from '../../types/WorldlineSelector.ts';
import QueryError from '../../errors/QueryError.ts';
import ObserverProjection from './ObserverProjection.ts';
import ObserverBasis from './ObserverBasis.ts';
import type { ObserverConfig, WorldlineSource } from '../../capabilities/QueryCapability.ts';

export type ObserverPlanFields = {
  readonly name: string;
  readonly match: string | readonly string[];
  readonly expose?: readonly string[];
  readonly redact?: readonly string[];
  readonly basis: ObserverBasis;
  readonly source: WorldlineSelector | WorldlineSource;
};

/** Runtime-backed source/config plan for an observer reading. */
export default class ObserverPlan {
  readonly #source: WorldlineSelector;
  readonly name: string;
  readonly match: string | readonly string[];
  readonly expose: readonly string[] | null;
  readonly redact: readonly string[] | null;
  readonly basis: ObserverBasis;
  readonly sourceKind: WorldlineSource['kind'];

  constructor(fields: ObserverPlanFields) {
    const checkedFields = requireFields(fields);
    const source = WorldlineSelector.from(checkedFields.source).clone();
    this.#source = source;
    this.basis = requireBasis(checkedFields.basis);
    const projection = new ObserverProjection({ ...checkedFields, distinctions: this.basis.distinctions });
    this.name = projection.name;
    this.match = projection.match;
    this.expose = projection.expose;
    this.redact = projection.redact;
    this.sourceKind = selectorToSource(source).kind;
    Object.freeze(this);
  }

  get source(): WorldlineSource {
    return selectorToSource(this.#source);
  }

  toConfig(): ObserverConfig {
    return {
      match: matchToConfigValue(this.match),
      ...(this.expose !== null ? { expose: [...this.expose] } : {}),
      ...(this.redact !== null ? { redact: [...this.redact] } : {}),
      ...(!this.basis.isEmpty() ? { basis: this.basis.toConfigValue() } : {}),
    };
  }
}

function requireFields(fields: ObserverPlanFields | null | undefined): ObserverPlanFields {
  if (fields !== null && typeof fields === 'object') {
    return fields;
  }
  throw new QueryError('observer plan requires object fields', {
    code: QueryError.E_OBSERVER_PLAN_FIELDS,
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
    code: QueryError.E_OBSERVER_PLAN_SOURCE_UNKNOWN,
    context: { sourceKind: source.constructor.name },
  });
}

function matchToConfigValue(match: string | readonly string[]): string | string[] {
  if (typeof match === 'string') {
    return match;
  }
  return [...match];
}

function requireBasis(basis: ObserverBasis): ObserverBasis {
  if (basis instanceof ObserverBasis) {
    return basis;
  }
  throw new QueryError('observer plan requires an ObserverBasis', {
    code: QueryError.E_OBSERVER_PLAN_BASIS,
  });
}
