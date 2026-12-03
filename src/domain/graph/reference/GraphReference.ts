import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphCapabilitySet from './GraphCapabilitySet.ts';
import GraphIdentity from './GraphIdentity.ts';
import GraphReferenceHandle from './GraphReferenceHandle.ts';
import type GraphReferenceRetention from './GraphReferenceRetention.ts';
import type ResolverAuthority from './ResolverAuthority.ts';

/** The descriptor parts that every graph reference names. */
export type GraphReferenceParts = {
  readonly graph: GraphIdentity;
  readonly handle: GraphReferenceHandle;
  readonly capabilities: GraphCapabilitySet;
};

/**
 * A typed reference from a node or edge to a child WARP graph (#819).
 *
 * There are two kinds, told apart by `instanceof`:
 * {@link OwnedGraphReference} owns a child graph in the same repository,
 * pinned to one retained manifest commitment; {@link LiveGraphReference}
 * links to a graph that a resolver reads once per reading execution. Pinned
 * external references are not a kind (2026-11-16 decision).
 *
 * Each reference names the graph, the resolver authority, the handle kind
 * and schema, the capability tokens a reading must hold, and its retention
 * posture. A reference grants no mutation authority over its target.
 */
export default abstract class GraphReference {
  readonly graph: GraphIdentity;
  readonly handle: GraphReferenceHandle;
  readonly capabilities: GraphCapabilitySet;

  protected constructor(parts: GraphReferenceParts) {
    requireParts(parts);
    this.graph = parts.graph;
    this.handle = parts.handle;
    this.capabilities = parts.capabilities;
  }

  /** The repository that holds the referenced graph. */
  abstract get authority(): ResolverAuthority;

  /** What this reference promises about the child graph's retention. */
  abstract get retention(): GraphReferenceRetention;

  /** True when `other` is a reference of the same kind with equal parts. */
  abstract equals(other: GraphReference): boolean;

  /** True when the parts that every reference names are equal. */
  protected sharesParts(other: GraphReference): boolean {
    return other.graph.equals(this.graph) && other.handle.equals(this.handle) && other.capabilities.equals(this.capabilities);
  }
}

function requireParts(parts: GraphReferenceParts): void {
  const complete = parts.graph instanceof GraphIdentity && parts.handle instanceof GraphReferenceHandle
    && parts.capabilities instanceof GraphCapabilitySet;
  if (!complete) {
    throw new GraphReferenceError('A graph reference needs a graph identity, a handle and a capability set', 'E_GRAPH_REFERENCE_INVALID');
  }
}
