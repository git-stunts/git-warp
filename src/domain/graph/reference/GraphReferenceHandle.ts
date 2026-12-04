import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { RETAINED_GRAPH_MANIFEST_SCHEMA } from '../../retained/RetainedGraphManifest.ts';

const RETAINED_MANIFEST_KIND = 'retained-graph-manifest';
const KINDS: ReadonlySet<string> = new Set([RETAINED_MANIFEST_KIND]);

/**
 * What a graph reference resolves to, and in which schema (#819). The one
 * kind is a retained graph manifest (#815). The schema is the manifest
 * schema that the referenced root is written in.
 *
 * A schema this runtime cannot read is still a valid handle: a reading
 * reports it as a typed obstruction, so a newer writer's reference is
 * kept and refused, not rejected as malformed.
 */
export default class GraphReferenceHandle {
  static readonly RETAINED_MANIFEST_KIND = RETAINED_MANIFEST_KIND;

  readonly kind: string;
  readonly schema: number;

  constructor(kind: string, schema: number) {
    this.kind = requireKind(kind);
    this.schema = requireSchema(schema);
    Object.freeze(this);
  }

  /** A retained graph manifest handle in the schema this runtime writes. */
  static retainedManifest(): GraphReferenceHandle {
    return new GraphReferenceHandle(RETAINED_MANIFEST_KIND, RETAINED_GRAPH_MANIFEST_SCHEMA);
  }

  /** True when this runtime reads roots of this kind and schema. */
  isSupported(): boolean {
    return this.schema === RETAINED_GRAPH_MANIFEST_SCHEMA;
  }

  equals(other: GraphReferenceHandle): boolean {
    return other.kind === this.kind && other.schema === this.schema;
  }
}

function requireKind(kind: string): string {
  if (!KINDS.has(kind)) {
    throw new GraphReferenceError(`Unknown graph reference handle kind ${String(kind)}`, 'E_GRAPH_REFERENCE_INVALID', { context: { kind } });
  }
  return kind;
}

function requireSchema(schema: number): number {
  if (!Number.isSafeInteger(schema) || schema < 1) {
    throw new GraphReferenceError('Graph reference handle schema must be a positive safe integer', 'E_GRAPH_REFERENCE_INVALID', {
      context: { schema },
    });
  }
  return schema;
}
