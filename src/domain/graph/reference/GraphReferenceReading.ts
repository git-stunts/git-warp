import GraphReferenceResolverPort from '../../../ports/GraphReferenceResolverPort.ts';
import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphCapabilitySet from './GraphCapabilitySet.ts';
import type GraphReference from './GraphReference.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import MissingGraphCapability from './MissingGraphCapability.ts';
import type ObservedGraphRoot from './ObservedGraphRoot.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import PinnedGraphRoot from './PinnedGraphRoot.ts';
import type UnavailableGraphTarget from './UnavailableGraphTarget.ts';
import UnsupportedGraphReferenceSchema from './UnsupportedGraphReferenceSchema.ts';

/** What one reading gets for one graph reference. */
export type GraphReferenceResolution =
  | PinnedGraphRoot
  | ObservedGraphRoot
  | MissingGraphCapability
  | UnsupportedGraphReferenceSchema
  | UnavailableGraphTarget;

/**
 * Resolves graph references for one reading execution (#819).
 *
 * The checks run in a fixed order. A reference that needs a capability the
 * grant lacks gets {@link MissingGraphCapability}, and a handle schema this
 * runtime does not read gets {@link UnsupportedGraphReferenceSchema}; the
 * resolver is not called for either. An owned reference resolves to its pin
 * without the resolver. A live locator is resolved at most once: later
 * requests in the same reading get the same result, so every use of a
 * locator in one reading sees one root. A new reading resolves again.
 */
export default class GraphReferenceReading {
  readonly #resolver: GraphReferenceResolverPort;
  readonly #grant: GraphCapabilitySet;
  readonly #resolved = new Map<string, Promise<ObservedGraphRoot | UnavailableGraphTarget>>();

  constructor(parts: { readonly resolver: GraphReferenceResolverPort; readonly grant: GraphCapabilitySet }) {
    if (!(parts.resolver instanceof GraphReferenceResolverPort) || !(parts.grant instanceof GraphCapabilitySet)) {
      throw new GraphReferenceError('A graph reference reading needs a resolver port and a capability grant', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.#resolver = parts.resolver;
    this.#grant = parts.grant;
    Object.freeze(this);
  }

  async resolve(reference: GraphReference): Promise<GraphReferenceResolution> {
    const missing = reference.capabilities.missingFrom(this.#grant);
    if (!missing.isEmpty()) {
      return new MissingGraphCapability(reference, missing);
    }
    if (!reference.handle.isSupported()) {
      return new UnsupportedGraphReferenceSchema(reference);
    }
    if (reference instanceof OwnedGraphReference) {
      return new PinnedGraphRoot(reference);
    }
    return await this.#resolveLive(requireLive(reference));
  }

  #resolveLive(reference: LiveGraphReference): Promise<ObservedGraphRoot | UnavailableGraphTarget> {
    const key = reference.locatorKey();
    const known = this.#resolved.get(key);
    if (known !== undefined) {
      return known;
    }
    const pending = this.#resolver.resolve(reference).then((resolution) => requireAnswerFor(reference, resolution));
    this.#resolved.set(key, pending);
    return pending;
  }
}

/** Every reference that is not owned is live; a third kind is an impossible state. */
function requireLive(reference: GraphReference): LiveGraphReference {
  if (!(reference instanceof LiveGraphReference)) {
    throw new GraphReferenceError('A graph reference is neither owned nor live', 'E_GRAPH_REFERENCE_INVALID');
  }
  return reference;
}

/** Refuses a resolver answer about another locator. */
function requireAnswerFor(
  reference: LiveGraphReference,
  resolution: ObservedGraphRoot | UnavailableGraphTarget,
): ObservedGraphRoot | UnavailableGraphTarget {
  if (resolution.reference.locatorKey() !== reference.locatorKey()) {
    throw new GraphReferenceError('The resolver answered for another graph reference', 'E_GRAPH_REFERENCE_RESOLUTION_MISMATCH', {
      context: { asked: reference.locatorKey(), answered: resolution.reference.locatorKey() },
    });
  }
  return resolution;
}
