import QueryError from '../../errors/QueryError.ts';
import type { Aperture } from '../../types/Aperture.ts';
import ObserverBasis from './ObserverBasis.ts';

export type ObserverProjectionFields = {
  readonly name: string;
  readonly match: string | readonly string[];
  readonly expose?: readonly string[];
  readonly redact?: readonly string[];
  readonly basis: ObserverBasis;
};

/** Immutable selection and disclosure rules, independent of a historical source. */
export default class ObserverProjection {
  readonly name: string;
  readonly match: string | readonly string[];
  readonly expose: readonly string[] | null;
  readonly redact: readonly string[] | null;
  readonly basis: ObserverBasis;

  constructor(fields: ObserverProjectionFields) {
    this.name = requireNonEmptyString(fields.name, 'name');
    this.match = normalizeMatch(fields.match);
    this.expose = normalizeOptionalStringList(fields.expose, 'expose');
    this.redact = normalizeOptionalStringList(fields.redact, 'redact');
    this.basis = requireBasis(fields.basis);
    Object.freeze(this);
  }

  toConfig(): Aperture {
    return {
      match: matchToConfigValue(this.match),
      ...(this.expose !== null ? { expose: [...this.expose] } : {}),
      ...(this.redact !== null ? { redact: [...this.redact] } : {}),
      ...(!this.basis.isEmpty() ? { basis: this.basis.toConfigValue() } : {}),
    };
  }
}

function normalizeMatch(match: string | readonly string[]): string | readonly string[] {
  if (typeof match === 'string') {
    return match;
  }
  if (!Array.isArray(match) || match.length === 0) {
    throw new QueryError('observer plan match must be a string or non-empty string array', {
      code: 'E_OBSERVER_PLAN_MATCH',
      context: { field: 'match' },
    });
  }
  return freezeStringList(match, 'match');
}

function matchToConfigValue(match: string | readonly string[]): string | string[] {
  if (typeof match === 'string') {
    return match;
  }
  return [...match];
}

function normalizeOptionalStringList(
  values: readonly string[] | undefined,
  field: string,
): readonly string[] | null {
  if (values === undefined) {
    return null;
  }
  return freezeStringList(values, field);
}

function freezeStringList(values: readonly string[], field: string): readonly string[] {
  if (!Array.isArray(values)) {
    throw new QueryError('observer plan field must be a string array', {
      code: 'E_OBSERVER_PLAN_FIELD',
      context: { field },
    });
  }
  const normalized: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new QueryError('observer plan field entries must be non-empty strings', {
        code: 'E_OBSERVER_PLAN_FIELD',
        context: { field },
      });
    }
    normalized.push(value);
  }
  return Object.freeze(normalized);
}

function requireBasis(basis: ObserverBasis): ObserverBasis {
  if (basis instanceof ObserverBasis) {
    return basis;
  }
  throw new QueryError('observer plan requires an ObserverBasis', {
    code: 'E_OBSERVER_PLAN_BASIS',
  });
}

function requireNonEmptyString(value: string, field: string): string {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  throw new QueryError('observer plan field must be a non-empty string', {
    code: 'E_OBSERVER_PLAN_STRING',
    context: { field },
  });
}
