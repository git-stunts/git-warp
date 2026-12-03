import type LiveGraphReference from '../domain/graph/reference/LiveGraphReference.ts';
import type ObservedGraphRoot from '../domain/graph/reference/ObservedGraphRoot.ts';
import type UnavailableGraphTarget from '../domain/graph/reference/UnavailableGraphTarget.ts';

/**
 * Reads the current root of a live graph reference (#819).
 *
 * The port has one read operation and no write operation, so a resolver
 * that reaches another repository gives the domain no storage mutation
 * authority over it. The domain calls it at most once per locator in one
 * reading execution, and only after the capability and schema checks pass.
 * A locator with no root is an {@link UnavailableGraphTarget}, not an error.
 */
export default abstract class GraphReferenceResolverPort {
  abstract resolve(_reference: LiveGraphReference): Promise<ObservedGraphRoot | UnavailableGraphTarget>;
}
