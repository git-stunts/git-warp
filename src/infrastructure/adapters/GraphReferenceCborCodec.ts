import z from 'zod';
import GraphReferenceError from '../../domain/errors/GraphReferenceError.ts';
import GraphCapabilitySet from '../../domain/graph/reference/GraphCapabilitySet.ts';
import GraphCapabilityToken from '../../domain/graph/reference/GraphCapabilityToken.ts';
import GraphIdentity from '../../domain/graph/reference/GraphIdentity.ts';
import type { default as GraphReference, GraphReferenceParts } from '../../domain/graph/reference/GraphReference.ts';
import GraphReferenceHandle from '../../domain/graph/reference/GraphReferenceHandle.ts';
import LiveGraphReference from '../../domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../domain/graph/reference/OwnedGraphReference.ts';
import RemoteRepositoryAuthority from '../../domain/graph/reference/RemoteRepositoryAuthority.ts';
import SameRepositoryAuthority from '../../domain/graph/reference/SameRepositoryAuthority.ts';
import ManifestCommitment from '../../domain/retained/ManifestCommitment.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import GraphReferenceCodecPort from '../../ports/GraphReferenceCodecPort.ts';

export const GRAPH_REFERENCE_DOMAIN = 'git-warp/graph-reference';
const WIRE_VERSION = 1;
const OWNED_KIND = 'owned';
const LIVE_KIND = 'live';

const COMMON_WIRE = {
  domain: z.literal(GRAPH_REFERENCE_DOMAIN),
  version: z.literal(WIRE_VERSION),
  graph: z.string(),
  handle: z.strictObject({ kind: z.string(), schema: z.number() }),
  capabilities: z.array(z.string()),
};
const OWNED_WIRE = z.strictObject({ ...COMMON_WIRE, kind: z.literal(OWNED_KIND), pin: z.string() });
/** `repository` is null when the live graph is in the same repository as its parent. */
const LIVE_WIRE = z.strictObject({ ...COMMON_WIRE, kind: z.literal(LIVE_KIND), repository: z.string().nullable() });
const REFERENCE_WIRE = z.discriminatedUnion('kind', [OWNED_WIRE, LIVE_WIRE]);

type ReferenceWire = z.infer<typeof REFERENCE_WIRE>;
type CommonWire = Omit<z.infer<typeof OWNED_WIRE>, 'kind' | 'pin'>;

/**
 * Canonical CBOR of a graph reference (#819), domain `git-warp/graph-reference`
 * version 1. The field map is written in sorted key order. A value decodes
 * only when re-encoding it reproduces the stored bytes exactly, so alternate
 * encodings, unsorted capability lists and surplus bytes are refused rather
 * than normalized. Every refusal is a `GraphReferenceError`.
 *
 * Version 1 is a persisted format: later versions must keep reading it.
 */
export default class GraphReferenceCborCodec extends GraphReferenceCodecPort {
  readonly #codec: CodecPort;

  constructor(codec: CodecPort) {
    super();
    this.#codec = codec;
  }

  override encode(reference: GraphReference): Uint8Array {
    return this.#codec.encode(wireOf(reference));
  }

  override decode(bytes: Uint8Array): GraphReference {
    const reference = referenceOf(this.#parse(bytes));
    if (!bytesEqual(this.encode(reference), bytes)) {
      throw new GraphReferenceError('Graph reference bytes are not in canonical form', 'E_GRAPH_REFERENCE_NON_CANONICAL');
    }
    return reference;
  }

  /** The validated wire map of `bytes`; any codec or shape failure is a graph reference refusal. */
  #parse(bytes: Uint8Array): ReferenceWire {
    try {
      return REFERENCE_WIRE.parse(this.#codec.decode<unknown>(bytes));
    } catch {
      throw new GraphReferenceError('Bytes are not a version 1 graph reference record', 'E_GRAPH_REFERENCE_UNDECODABLE');
    }
  }
}

function wireOf(reference: GraphReference): ReferenceWire {
  if (reference instanceof OwnedGraphReference) {
    return { ...commonWireOf(reference), kind: OWNED_KIND, pin: reference.commitment.toString() };
  }
  if (reference instanceof LiveGraphReference) {
    const { authority } = reference;
    return { ...commonWireOf(reference), kind: LIVE_KIND, repository: authority instanceof RemoteRepositoryAuthority ? authority.locator : null };
  }
  throw new GraphReferenceError('Only owned and live graph references have an encoding', 'E_GRAPH_REFERENCE_INVALID');
}

function commonWireOf(reference: GraphReference): CommonWire {
  return {
    domain: GRAPH_REFERENCE_DOMAIN,
    version: WIRE_VERSION,
    graph: reference.graph.toString(),
    handle: { kind: reference.handle.kind, schema: reference.handle.schema },
    capabilities: [...reference.capabilities.tokens()],
  };
}

/** Builds the domain reference; its constructors refuse invalid parts with `GraphReferenceError`. */
function referenceOf(wire: ReferenceWire): GraphReference {
  const parts: GraphReferenceParts = {
    graph: new GraphIdentity(wire.graph),
    handle: new GraphReferenceHandle(wire.handle.kind, wire.handle.schema),
    capabilities: new GraphCapabilitySet(wire.capabilities.map((token) => new GraphCapabilityToken(token))),
  };
  if (wire.kind === OWNED_KIND) {
    return new OwnedGraphReference({ ...parts, commitment: commitmentOf(wire.pin) });
  }
  const authority = wire.repository === null ? SameRepositoryAuthority.INSTANCE : new RemoteRepositoryAuthority(wire.repository);
  return new LiveGraphReference({ ...parts, authority });
}

/** The pinned commitment; its own refusal is restated as a graph reference refusal. */
function commitmentOf(pin: string): ManifestCommitment {
  try {
    return new ManifestCommitment(pin);
  } catch {
    throw new GraphReferenceError('An owned graph reference pin must be a manifest commitment', 'E_GRAPH_REFERENCE_INVALID', { context: { pin } });
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
