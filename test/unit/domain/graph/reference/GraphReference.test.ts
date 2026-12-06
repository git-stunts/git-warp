import { describe, expect, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import GraphCapabilitySet from '../../../../../src/domain/graph/reference/GraphCapabilitySet.ts';
import GraphCapabilityToken from '../../../../../src/domain/graph/reference/GraphCapabilityToken.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import GraphReference from '../../../../../src/domain/graph/reference/GraphReference.ts';
import GraphReferenceHandle from '../../../../../src/domain/graph/reference/GraphReferenceHandle.ts';
import GraphReferenceRetention from '../../../../../src/domain/graph/reference/GraphReferenceRetention.ts';
import LiveGraphReference from '../../../../../src/domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../../../../src/domain/graph/reference/OwnedGraphReference.ts';
import RemoteRepositoryAuthority from '../../../../../src/domain/graph/reference/RemoteRepositoryAuthority.ts';
import ResolverAuthority from '../../../../../src/domain/graph/reference/ResolverAuthority.ts';
import SameRepositoryAuthority from '../../../../../src/domain/graph/reference/SameRepositoryAuthority.ts';
import ManifestCommitment from '../../../../../src/domain/retained/ManifestCommitment.ts';
import { RETAINED_GRAPH_MANIFEST_SCHEMA } from '../../../../../src/domain/retained/RetainedGraphManifest.ts';
import { capabilities, live, NEWER_PIN, owned, PIN } from '../../../../helpers/graphReferenceFixtures.ts';

/** The kind a reference names, found by `instanceof` dispatch only. */
function kindOf(reference: GraphReference): string {
  if (reference instanceof OwnedGraphReference) {
    return `owned ${reference.commitment.toString()}`;
  }
  if (reference instanceof LiveGraphReference) {
    return `live ${reference.authority instanceof RemoteRepositoryAuthority ? reference.authority.locator : 'here'}`;
  }
  return 'unknown';
}

describe('GraphReference', () => {
  it('tells an owned pinned child apart from an external live locator by instanceof', () => {
    const child = owned('team/child');
    const link = live('team/other', 'https://example.invalid/repo.git');

    expect(child).toBeInstanceOf(GraphReference);
    expect(link).toBeInstanceOf(GraphReference);
    expect(kindOf(child)).toBe(`owned ${PIN}`);
    expect(kindOf(link)).toBe('live https://example.invalid/repo.git');
    expect(kindOf(live('team/other'))).toBe('live here');
  });

  it('names graph identity, authority, handle, capabilities and retention posture', () => {
    const child = owned('team/child', PIN, ['read:child']);
    const link = live('team/other', null, ['read:other']);

    expect(child.graph.toString()).toBe('team/child');
    expect(child.authority).toBe(SameRepositoryAuthority.INSTANCE);
    expect(child.handle.kind).toBe(GraphReferenceHandle.RETAINED_MANIFEST_KIND);
    expect(child.handle.schema).toBe(RETAINED_GRAPH_MANIFEST_SCHEMA);
    expect(child.capabilities.tokens()).toEqual(['read:child']);
    expect(child.retention).toBe(GraphReferenceRetention.RETAINED_BY_OWNER);
    expect(child.retention.retainsChild).toBe(true);
    expect(link.authority).toBeInstanceOf(ResolverAuthority);
    expect(link.retention).toBe(GraphReferenceRetention.NOT_RETAINED);
    expect(link.retention.retainsChild).toBe(false);
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.isFrozen(link)).toBe(true);
  });

  it('exposes no public field named basis or frontier (#1050)', () => {
    for (const reference of [owned('a'), live('b', 'remote')]) {
      expect(Object.keys(reference)).not.toContain('basis');
      expect(Object.keys(reference)).not.toContain('frontier');
    }
  });

  it('compares references by value', () => {
    expect(owned('a').equals(owned('a'))).toBe(true);
    expect(owned('a').equals(owned('a', NEWER_PIN))).toBe(false);
    expect(owned('a').equals(owned('b'))).toBe(false);
    expect(owned('a').equals(owned('a', PIN, ['x']))).toBe(false);
    expect(owned('a').equals(live('a'))).toBe(false);
    expect(live('a').equals(live('a'))).toBe(true);
    expect(live('a', 'r').equals(live('a', 'r'))).toBe(true);
    expect(live('a', 'r').equals(live('a', 's'))).toBe(false);
    expect(live('a').equals(live('a', 'r'))).toBe(false);
    expect(live('a').equals(owned('a'))).toBe(false);
    expect(live('a').equals(live('b'))).toBe(false);
    const otherSchema = new LiveGraphReference({
      graph: new GraphIdentity('a'),
      handle: new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, 2),
      capabilities: capabilities(),
      authority: SameRepositoryAuthority.INSTANCE,
    });
    expect(live('a').equals(otherSchema)).toBe(false);
  });

  it('keys a live locator by authority and graph, without ambiguity', () => {
    expect(live('a/b').locatorKey()).toBe(live('a/b', null, ['t']).locatorKey());
    expect(live('b', 'r/a').locatorKey()).not.toBe(live('a/b', 'r').locatorKey());
    expect(live('a').locatorKey()).not.toBe(live('a', 'r').locatorKey());
  });

  it('refuses malformed descriptors with GraphReferenceError', () => {
    const graph = new GraphIdentity('a');
    const handle = GraphReferenceHandle.retainedManifest();
    const none = capabilities();
    const commitment = new ManifestCommitment(PIN);
    const refusals: Array<() => unknown> = [
      () => new GraphIdentity(''),
      () => new GraphIdentity('a b'),
      () => new GraphIdentity('../x'),
      () => new GraphIdentity('team/writers'),
      () => new GraphReferenceHandle('bytes', 1),
      () => new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, 0),
      () => new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, 1.5),
      () => new GraphCapabilityToken(''),
      () => new GraphCapabilityToken('Upper'),
      () => new GraphCapabilityToken('x'.repeat(GraphCapabilityToken.MAX_LENGTH + 1)),
      () => capabilities('a', 'a'),
      () => capabilities(...Array.from({ length: GraphCapabilitySet.MAX_TOKENS + 1 }, (_, index) => `t${String(index)}`)),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new GraphCapabilitySet(['a']),
      () => new RemoteRepositoryAuthority(''),
      () => new RemoteRepositoryAuthority('has space'),
      () => new RemoteRepositoryAuthority('x'.repeat(RemoteRepositoryAuthority.MAX_LENGTH + 1)),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnedGraphReference({ graph: 'a', handle, capabilities: none, commitment }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnedGraphReference({ graph, handle: 1, capabilities: none, commitment }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnedGraphReference({ graph, handle, capabilities: [], commitment }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnedGraphReference({ graph, handle, capabilities: none, commitment: PIN }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new LiveGraphReference({ graph, handle, capabilities: none, authority: 'here' }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new LiveGraphReference({ graph: null, handle, capabilities: none, authority: SameRepositoryAuthority.INSTANCE }),
    ];
    for (const refuse of refusals) {
      expect(refuse).toThrow(GraphReferenceError);
    }
  });

  it('keeps capability sets canonical and computes missing grants', () => {
    const needed = capabilities('b', 'a', 'c');
    expect(needed.tokens()).toEqual(['a', 'b', 'c']);
    expect(needed.missingFrom(capabilities('b')).tokens()).toEqual(['a', 'c']);
    expect(needed.missingFrom(capabilities('a', 'b', 'c', 'd')).isEmpty()).toBe(true);
    expect(needed.equals(capabilities('c', 'b', 'a'))).toBe(true);
    expect(needed.equals(capabilities('a', 'b'))).toBe(false);
    expect(needed.equals(capabilities('a', 'b', 'd'))).toBe(false);
    expect(GraphCapabilitySet.EMPTY.isEmpty()).toBe(true);
  });

  it('knows which handle schemas this runtime reads', () => {
    expect(GraphReferenceHandle.retainedManifest().isSupported()).toBe(true);
    expect(new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, RETAINED_GRAPH_MANIFEST_SCHEMA + 1).isSupported()).toBe(false);
  });
});
