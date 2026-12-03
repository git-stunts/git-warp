import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphReference, { type GraphReferenceParts } from './GraphReference.ts';
import GraphReferenceRetention from './GraphReferenceRetention.ts';
import ResolverAuthority from './ResolverAuthority.ts';

/** The descriptor parts of a live reference. */
export type LiveGraphReferenceParts = GraphReferenceParts & {
  readonly authority: ResolverAuthority;
};

/**
 * An external live link to a graph (#819). It names no root: a resolver
 * reads the graph's current root once per reading execution, and the
 * reading's receipt names the root it observed. A live reference owns
 * nothing, retains nothing, and may point at its own graph or form cycles.
 */
export default class LiveGraphReference extends GraphReference {
  readonly #authority: ResolverAuthority;

  constructor(parts: LiveGraphReferenceParts) {
    super(parts);
    this.#authority = requireAuthority(parts.authority);
    Object.freeze(this);
  }

  override get authority(): ResolverAuthority {
    return this.#authority;
  }

  override get retention(): GraphReferenceRetention {
    return GraphReferenceRetention.NOT_RETAINED;
  }

  /** A key that is equal exactly when two live references name the same graph under the same authority. */
  locatorKey(): string {
    const authority = this.#authority.key();
    return `${String(authority.length)}:${authority}${this.graph.toString()}`;
  }

  override equals(other: GraphReference): boolean {
    return other instanceof LiveGraphReference && this.sharesParts(other) && other.#authority.equals(this.#authority);
  }
}

function requireAuthority(authority: ResolverAuthority): ResolverAuthority {
  if (!(authority instanceof ResolverAuthority)) {
    throw new GraphReferenceError('A live graph reference needs a resolver authority', 'E_GRAPH_REFERENCE_INVALID');
  }
  return authority;
}
