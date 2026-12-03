import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import GraphReferenceError from '../../../../src/domain/errors/GraphReferenceError.ts';
import GraphReference from '../../../../src/domain/graph/reference/GraphReference.ts';
import LiveGraphReference from '../../../../src/domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../../../src/domain/graph/reference/OwnedGraphReference.ts';
import RemoteRepositoryAuthority from '../../../../src/domain/graph/reference/RemoteRepositoryAuthority.ts';
import GraphReferenceCborCodec, { GRAPH_REFERENCE_DOMAIN } from '../../../../src/infrastructure/adapters/GraphReferenceCborCodec.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import GraphReferenceCodecPort from '../../../../src/ports/GraphReferenceCodecPort.ts';
import { GRAPH_REFERENCES, live, owned, PIN, ThirdKindReference } from '../../../helpers/graphReferenceFixtures.ts';

const references = new GraphReferenceCborCodec(codec);
/** Fixed fast-check seed, so every run checks the same descriptors. */
const SEED = 819;

type Wire = Record<string, unknown>;

/** The version 1 wire map of `reference`, written out independently of the adapter. */
function wireOf(reference: GraphReference): Wire {
  const common = {
    domain: 'git-warp/graph-reference',
    version: 1,
    graph: reference.graph.toString(),
    handle: { kind: reference.handle.kind, schema: reference.handle.schema },
    capabilities: [...reference.capabilities.tokens()],
  };
  if (reference instanceof OwnedGraphReference) {
    return { ...common, kind: 'owned', pin: reference.commitment.toString() };
  }
  const authority = reference instanceof LiveGraphReference ? reference.authority : null;
  return { ...common, kind: 'live', repository: authority instanceof RemoteRepositoryAuthority ? authority.locator : null };
}

/** Ways to make a valid wire map malformed. */
const MUTATIONS: ReadonlyArray<(wire: Wire) => Wire> = [
  (wire) => ({ ...wire, domain: 'git-warp/other' }),
  (wire) => ({ ...wire, version: 2 }),
  (wire) => ({ ...wire, kind: 'pinned-external' }),
  (wire) => ({ ...wire, surplus: true }),
  (wire) => ({ ...wire, graph: '' }),
  (wire) => ({ ...wire, graph: 'has space' }),
  (wire) => ({ ...wire, graph: 7 }),
  (wire) => ({ ...wire, handle: { kind: 'bytes', schema: 1 } }),
  (wire) => ({ ...wire, handle: { kind: 'retained-graph-manifest', schema: 0 } }),
  (wire) => ({ ...wire, handle: { kind: 'retained-graph-manifest' } }),
  (wire) => ({ ...wire, capabilities: ['Bad Token'] }),
  (wire) => ({ ...wire, capabilities: ['b', 'a'] }),
  (wire) => ({ ...wire, capabilities: ['a', 'a'] }),
  (wire) => ({ ...wire, capabilities: 'a' }),
  (wire) => ({ ...wire, kind: wire['kind'] === 'owned' ? 'live' : 'owned' }),
  (wire) => ({ ...wire, pin: 'AB'.repeat(32), kind: 'owned', repository: undefined }),
  (wire) => ({ ...wire, repository: 'has space', kind: 'live', pin: undefined }),
  (wire) => {
    const { graph: _graph, ...rest } = wire;
    return rest;
  },
];

describe('GraphReferenceCborCodec', () => {
  it('implements the graph reference codec port', () => {
    expect(references).toBeInstanceOf(GraphReferenceCodecPort);
    expect(GRAPH_REFERENCE_DOMAIN).toBe('git-warp/graph-reference');
  });

  it('round-trips generated references and re-encodes to the stored bytes', () => {
    fc.assert(fc.property(GRAPH_REFERENCES, (reference) => {
      const bytes = references.encode(reference);
      const decoded = references.decode(bytes);
      expect(decoded.equals(reference)).toBe(true);
      expect(decoded.constructor).toBe(reference.constructor);
      expect(Uint8Array.from(references.encode(decoded))).toEqual(Uint8Array.from(bytes));
      expect(Uint8Array.from(bytes)).toEqual(Uint8Array.from(codec.encode(wireOf(reference))));
    }), { seed: SEED, numRuns: 200 });
  });

  it('decodes the documented wire maps of both kinds', () => {
    const child = references.decode(codec.encode(wireOf(owned('team/child', PIN, ['read:child']))));
    const link = references.decode(codec.encode(wireOf(live('team/other', 'https://example.invalid/r.git'))));
    expect(child).toBeInstanceOf(OwnedGraphReference);
    expect(link).toBeInstanceOf(LiveGraphReference);
  });

  it('throws GraphReferenceError for generated malformed descriptors', () => {
    const mutation = fc.integer({ min: 0, max: MUTATIONS.length - 1 });
    fc.assert(fc.property(GRAPH_REFERENCES, mutation, (reference, index) => {
      const wire = MUTATIONS[index]!(wireOf(reference));
      expect(() => references.decode(codec.encode(wire))).toThrow(GraphReferenceError);
    }), { seed: SEED, numRuns: 400 });
  });

  it('throws GraphReferenceError for a pin that is not a manifest commitment', () => {
    for (const pin of ['AB'.repeat(32), 'ab', '']) {
      const wire = { ...wireOf(owned('team/child')), pin };
      expect(() => references.decode(codec.encode(wire))).toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_INVALID' }));
    }
  });

  it('throws GraphReferenceError for arbitrary bytes that are not a canonical reference', () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 96 }), (bytes) => {
      expect(() => references.decode(bytes)).toThrow(GraphReferenceError);
    }), { seed: SEED, numRuns: 300 });
  });

  it('throws GraphReferenceError for truncated and extended canonical bytes', () => {
    fc.assert(fc.property(GRAPH_REFERENCES, fc.nat(), (reference, cut) => {
      const bytes = references.encode(reference);
      expect(() => references.decode(bytes.subarray(0, cut % bytes.length))).toThrow(GraphReferenceError);
      expect(() => references.decode(Uint8Array.of(...bytes, 0))).toThrow(GraphReferenceError);
    }), { seed: SEED, numRuns: 200 });
  });

  it('refuses a value that is not a graph reference at encode time', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => references.encode({ graph: 'a' })).toThrow(GraphReferenceError);
    expect(() => references.encode(new ThirdKindReference())).toThrow(GraphReferenceError);
  });
});
