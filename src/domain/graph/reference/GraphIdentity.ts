import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { validateGraphName } from '../../utils/RefLayout.ts';

/**
 * The name of a graph that a graph reference targets (#819). It obeys the
 * same rules as every graph name in the ref layout, so a reference cannot
 * name a graph that the repository could not hold.
 */
export default class GraphIdentity {
  readonly #name: string;

  constructor(name: string) {
    this.#name = requireGraphName(name);
    Object.freeze(this);
  }

  equals(other: GraphIdentity): boolean {
    return other.#name === this.#name;
  }

  toString(): string {
    return this.#name;
  }
}

/** Applies the ref-layout graph name rules, and reports a violation as a graph reference refusal. */
function requireGraphName(name: string): string {
  try {
    validateGraphName(name);
  } catch {
    throw new GraphReferenceError('A graph reference names a graph that the ref layout refuses', 'E_GRAPH_REFERENCE_INVALID', {
      context: { graph: name },
    });
  }
  return name;
}
