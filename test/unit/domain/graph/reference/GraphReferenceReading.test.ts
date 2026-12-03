import { describe, expect, expectTypeOf, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import GraphCapabilitySet from '../../../../../src/domain/graph/reference/GraphCapabilitySet.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import GraphReferenceHandle from '../../../../../src/domain/graph/reference/GraphReferenceHandle.ts';
import GraphReferenceObstruction from '../../../../../src/domain/graph/reference/GraphReferenceObstruction.ts';
import GraphReferenceReading from '../../../../../src/domain/graph/reference/GraphReferenceReading.ts';
import LiveGraphReference from '../../../../../src/domain/graph/reference/LiveGraphReference.ts';
import MissingGraphCapability from '../../../../../src/domain/graph/reference/MissingGraphCapability.ts';
import ObservedGraphRoot from '../../../../../src/domain/graph/reference/ObservedGraphRoot.ts';
import OwnedGraphReference from '../../../../../src/domain/graph/reference/OwnedGraphReference.ts';
import PinnedGraphRoot from '../../../../../src/domain/graph/reference/PinnedGraphRoot.ts';
import SameRepositoryAuthority from '../../../../../src/domain/graph/reference/SameRepositoryAuthority.ts';
import UnavailableGraphTarget from '../../../../../src/domain/graph/reference/UnavailableGraphTarget.ts';
import UnsupportedGraphReferenceSchema from '../../../../../src/domain/graph/reference/UnsupportedGraphReferenceSchema.ts';
import ManifestCommitment from '../../../../../src/domain/retained/ManifestCommitment.ts';
import GraphReferenceResolverPort from '../../../../../src/ports/GraphReferenceResolverPort.ts';
import { capabilities, live, NEWER_PIN, owned, PIN, ThirdKindReference } from '../../../../helpers/graphReferenceFixtures.ts';

/** A resolver that counts its calls and observes `root` for every locator except `missing`. */
class CountingResolver extends GraphReferenceResolverPort {
  calls = 0;

  override resolve(reference: LiveGraphReference): Promise<ObservedGraphRoot | UnavailableGraphTarget> {
    this.calls += 1;
    if (reference.graph.toString() === 'missing') {
      return Promise.resolve(new UnavailableGraphTarget(reference));
    }
    return Promise.resolve(new ObservedGraphRoot(reference, new ManifestCommitment(this.calls === 1 ? PIN : NEWER_PIN)));
  }
}

function reading(grant: GraphCapabilitySet = GraphCapabilitySet.EMPTY): { resolver: CountingResolver; reading: GraphReferenceReading } {
  const resolver = new CountingResolver();
  return { resolver, reading: new GraphReferenceReading({ resolver, grant }) };
}

describe('GraphReferenceReading', () => {
  it('resolves a live locator one time per reading execution and names the observed root', async () => {
    const run = reading();
    const first = await run.reading.resolve(live('team/other', 'remote'));
    const second = await run.reading.resolve(live('team/other', 'remote'));

    expect(run.resolver.calls).toBe(1);
    expect(first).toBeInstanceOf(ObservedGraphRoot);
    expect(second).toBe(first);
    expect(first instanceof ObservedGraphRoot ? first.root.toString() : null).toBe(PIN);
    expect(first instanceof ObservedGraphRoot ? first.reference.graph.toString() : null).toBe('team/other');

    await run.reading.resolve(live('team/third', 'remote'));
    expect(run.resolver.calls).toBe(2);

    const next = reading();
    await next.reading.resolve(live('team/other', 'remote'));
    expect(next.resolver.calls).toBe(1);
  });

  it('takes an owned pin as its root without opening child state', async () => {
    const run = reading();
    const resolution = await run.reading.resolve(owned('team/child'));

    expect(resolution).toBeInstanceOf(PinnedGraphRoot);
    expect(resolution instanceof PinnedGraphRoot ? resolution.root.toString() : null).toBe(PIN);
    expect(resolution instanceof PinnedGraphRoot ? resolution.reference : null).toBeInstanceOf(OwnedGraphReference);
    expect(run.resolver.calls).toBe(0);
  });

  it('gives a missing capability obstruction and does not call the resolver', async () => {
    const run = reading(capabilities('read:a'));
    const resolution = await run.reading.resolve(live('team/other', 'remote', ['read:a', 'read:b']));
    const ownedResolution = await run.reading.resolve(owned('team/child', PIN, ['read:c']));

    expect(resolution).toBeInstanceOf(MissingGraphCapability);
    expect(resolution).toBeInstanceOf(GraphReferenceObstruction);
    expect(resolution instanceof MissingGraphCapability ? resolution.missing.tokens() : null).toEqual(['read:b']);
    expect(ownedResolution).toBeInstanceOf(MissingGraphCapability);
    expect(run.resolver.calls).toBe(0);
  });

  it('gives an unsupported schema obstruction and does not call the resolver', async () => {
    const run = reading();
    const reference = new LiveGraphReference({
      graph: new GraphIdentity('team/other'),
      handle: new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, 99),
      capabilities: GraphCapabilitySet.EMPTY,
      authority: SameRepositoryAuthority.INSTANCE,
    });
    const resolution = await run.reading.resolve(reference);

    expect(resolution).toBeInstanceOf(UnsupportedGraphReferenceSchema);
    expect(resolution instanceof UnsupportedGraphReferenceSchema ? resolution.reference.handle.schema : null).toBe(99);
    expect(run.resolver.calls).toBe(0);
  });

  it('gives an unavailable target obstruction from the resolver', async () => {
    const run = reading();
    const resolution = await run.reading.resolve(live('missing', 'remote'));

    expect(resolution).toBeInstanceOf(UnavailableGraphTarget);
    expect(resolution).toBeInstanceOf(GraphReferenceObstruction);
    expect(run.resolver.calls).toBe(1);
    await run.reading.resolve(live('missing', 'remote'));
    expect(run.resolver.calls).toBe(1);
  });

  it('refuses a resolver answer for another reference', async () => {
    class StrayResolver extends GraphReferenceResolverPort {
      override resolve(): Promise<ObservedGraphRoot | UnavailableGraphTarget> {
        return Promise.resolve(new ObservedGraphRoot(live('team/stray'), new ManifestCommitment(PIN)));
      }
    }
    const run = new GraphReferenceReading({ resolver: new StrayResolver(), grant: GraphCapabilitySet.EMPTY });
    await expect(run.resolve(live('team/other'))).rejects.toThrow(GraphReferenceError);
  });

  it('refuses a reference of neither kind as an impossible state', async () => {
    const run = reading();
    await expect(run.reading.resolve(new ThirdKindReference())).rejects.toThrow(GraphReferenceError);
    expect(run.resolver.calls).toBe(0);
  });

  it('refuses malformed reading parts and resolution parts', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new GraphReferenceReading({ resolver: {}, grant: GraphCapabilitySet.EMPTY })).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new GraphReferenceReading({ resolver: new CountingResolver(), grant: [] })).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ObservedGraphRoot(live('a'), PIN)).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ObservedGraphRoot(owned('a'), new ManifestCommitment(PIN))).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new PinnedGraphRoot(live('a'))).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new UnavailableGraphTarget(owned('a'))).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new MissingGraphCapability(live('a'), [])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new UnsupportedGraphReferenceSchema('a')).toThrow(GraphReferenceError);
  });

  it('gives the domain no write operation through the resolver port', () => {
    expectTypeOf<keyof GraphReferenceResolverPort>().toEqualTypeOf<'resolve'>();
    expectTypeOf<GraphReferenceResolverPort['resolve']>().parameters.toEqualTypeOf<[LiveGraphReference]>();
    expectTypeOf<GraphReferenceResolverPort['resolve']>().returns.toEqualTypeOf<Promise<ObservedGraphRoot | UnavailableGraphTarget>>();
    expect(Object.getOwnPropertyNames(CountingResolver.prototype)).toEqual(['constructor', 'resolve']);
  });
});
