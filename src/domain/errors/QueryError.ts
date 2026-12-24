import WarpError, { type WarpErrorOptions } from './WarpError.ts';

/**
 * Error class for query builder, optic, observer, selector and graph read operations.
 *
 * Each code this class throws is a `static readonly` constant below
 * (for example `QueryError.E_NO_STATE`); throw sites and handlers use the
 * constant, never the string (#265). `QUERY_ERROR` is the default code.
 */
export default class QueryError extends WarpError {
  static readonly E_ADJACENCY_NO_ALIVE_NODES = 'E_ADJACENCY_NO_ALIVE_NODES';
  static readonly E_CHECKPOINT_BASIS_FACT = 'E_CHECKPOINT_BASIS_FACT';
  static readonly E_CHECKPOINT_BASIS_MANIFEST = 'E_CHECKPOINT_BASIS_MANIFEST';
  static readonly E_CHECKPOINT_PATCH_FACT_STREAM = 'E_CHECKPOINT_PATCH_FACT_STREAM';
  static readonly E_COMMIT_NOT_PATCH = 'E_COMMIT_NOT_PATCH';
  static readonly E_GC_STALE = 'E_GC_STALE';
  static readonly E_GRAPH_DIFF = 'E_GRAPH_DIFF';
  static readonly E_INVALID_STATE = 'E_INVALID_STATE';
  static readonly E_NEIGHBORHOOD_OPTIC = 'E_NEIGHBORHOOD_OPTIC';
  static readonly E_NODE_OPTIC = 'E_NODE_OPTIC';
  static readonly E_NODE_PROPERTY_OPTIC = 'E_NODE_PROPERTY_OPTIC';
  static readonly E_NO_STATE = 'E_NO_STATE';
  static readonly E_OBSERVER_BASIS_DISTINCTION = 'E_OBSERVER_BASIS_DISTINCTION';
  static readonly E_OBSERVER_BASIS_TYPE = 'E_OBSERVER_BASIS_TYPE';
  static readonly E_OBSERVER_MATCH_TYPE = 'E_OBSERVER_MATCH_TYPE';
  static readonly E_OBSERVER_NO_GRAPH = 'E_OBSERVER_NO_GRAPH';
  static readonly E_OBSERVER_PLAN_BASIS = 'E_OBSERVER_PLAN_BASIS';
  static readonly E_OBSERVER_PLAN_FIELD = 'E_OBSERVER_PLAN_FIELD';
  static readonly E_OBSERVER_PLAN_FIELDS = 'E_OBSERVER_PLAN_FIELDS';
  static readonly E_OBSERVER_PLAN_MATCH = 'E_OBSERVER_PLAN_MATCH';
  static readonly E_OBSERVER_PLAN_SOURCE_UNKNOWN = 'E_OBSERVER_PLAN_SOURCE_UNKNOWN';
  static readonly E_OBSERVER_PLAN_STRING = 'E_OBSERVER_PLAN_STRING';
  static readonly E_OBSERVER_QUERY_READ_MODEL = 'E_OBSERVER_QUERY_READ_MODEL';
  static readonly E_OBSERVER_SOURCE_UNKNOWN = 'E_OBSERVER_SOURCE_UNKNOWN';
  static readonly E_OPTIC_BASIS_INVALID = 'E_OPTIC_BASIS_INVALID';
  static readonly E_OPTIC_NEIGHBORHOOD_OPTIONS = 'E_OPTIC_NEIGHBORHOOD_OPTIONS';
  static readonly E_OPTIC_NO_BOUNDED_BASIS = 'E_OPTIC_NO_BOUNDED_BASIS';
  static readonly E_OPTIC_READ_IDENTITY = 'E_OPTIC_READ_IDENTITY';
  static readonly E_OPTIC_SCHEMA = 'E_OPTIC_SCHEMA';
  static readonly E_OPTIC_TAIL_BUDGET_EXCEEDED = 'E_OPTIC_TAIL_BUDGET_EXCEEDED';
  static readonly E_OPTIC_TRAVERSAL_OPTIONS = 'E_OPTIC_TRAVERSAL_OPTIONS';
  static readonly E_OPTIC_TRAVERSAL_UNBOUNDED = 'E_OPTIC_TRAVERSAL_UNBOUNDED';
  static readonly E_PROVENANCE_DEGRADED = 'E_PROVENANCE_DEGRADED';
  static readonly E_QUERY_AGGREGATE_TERMINAL = 'E_QUERY_AGGREGATE_TERMINAL';
  static readonly E_QUERY_AGGREGATE_TYPE = 'E_QUERY_AGGREGATE_TYPE';
  static readonly E_QUERY_COORDINATE_INVALID = 'E_QUERY_COORDINATE_INVALID';
  static readonly E_QUERY_DEPTH_RANGE = 'E_QUERY_DEPTH_RANGE';
  static readonly E_QUERY_DEPTH_TYPE = 'E_QUERY_DEPTH_TYPE';
  static readonly E_QUERY_LABEL_TYPE = 'E_QUERY_LABEL_TYPE';
  static readonly E_QUERY_MATCH_TYPE = 'E_QUERY_MATCH_TYPE';
  static readonly E_QUERY_NO_STATE = 'E_QUERY_NO_STATE';
  static readonly E_QUERY_READ_MODEL_STATE = 'E_QUERY_READ_MODEL_STATE';
  static readonly E_QUERY_SELECT_FIELD = 'E_QUERY_SELECT_FIELD';
  static readonly E_QUERY_SELECT_TYPE = 'E_QUERY_SELECT_TYPE';
  static readonly E_QUERY_SUPPORT_RULE = 'E_QUERY_SUPPORT_RULE';
  static readonly E_QUERY_TRANSLATION_COST_STATE = 'E_QUERY_TRANSLATION_COST_STATE';
  static readonly E_QUERY_WHERE_TYPE = 'E_QUERY_WHERE_TYPE';
  static readonly E_QUERY_WHERE_VALUE_TYPE = 'E_QUERY_WHERE_VALUE_TYPE';
  static readonly E_SELECTOR_ABSTRACT = 'E_SELECTOR_ABSTRACT';
  static readonly E_SELECTOR_INVALID = 'E_SELECTOR_INVALID';
  static readonly E_SELECTOR_REGISTRY_FROZEN = 'E_SELECTOR_REGISTRY_FROZEN';
  static readonly E_STALE_STATE = 'E_STALE_STATE';
  static readonly E_TRANSLATION_COST_INVALID_MATCH = 'E_TRANSLATION_COST_INVALID_MATCH';
  static readonly E_TRAVERSAL_OPTIC = 'E_TRAVERSAL_OPTIC';
  static readonly E_WORLDLINE_SELECTOR = 'E_WORLDLINE_SELECTOR';
  static readonly E_WORLDLINE_SOURCE = 'E_WORLDLINE_SOURCE';
  static readonly QUERY_ERROR = 'QUERY_ERROR';

  constructor(message: string, options: WarpErrorOptions = {}) {
    super(message, QueryError.QUERY_ERROR, options);
  }
}
