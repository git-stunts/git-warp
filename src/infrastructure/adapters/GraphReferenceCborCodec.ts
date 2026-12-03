import z from 'zod';
import GraphReferenceError from '../../domain/errors/GraphReferenceError.ts';
import type GraphReference from '../../domain/graph/reference/GraphReference.ts';
import GraphReferenceWireBoundary, {
  LIVE_REFERENCE_KIND,
  OWNED_REFERENCE_KIND,
  type GraphReferenceWire,
} from '../../domain/graph/reference/GraphReferenceWireBoundary.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import GraphReferenceCodecPort from '../../ports/GraphReferenceCodecPort.ts';

export const GRAPH_REFERENCE_DOMAIN = 'git-warp/graph-reference';
const WIRE_VERSION = 1;

const COMMON_WIRE = {
  domain: z.literal(GRAPH_REFERENCE_DOMAIN),
  version: z.literal(WIRE_VERSION),
  graph: z.string(),
  handle: z.strictObject({ kind: z.string(), schema: z.number() }),
  capabilities: z.array(z.string()),
};
const OWNED_WIRE = z.strictObject({ ...COMMON_WIRE, kind: z.literal(OWNED_REFERENCE_KIND), pin: z.string() });
/** `repository` is null when the live graph is in the same repository as its parent. */
const LIVE_WIRE = z.strictObject({ ...COMMON_WIRE, kind: z.literal(LIVE_REFERENCE_KIND), repository: z.string().nullable() });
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
    return this.#codec.encode(envelopeOf(GraphReferenceWireBoundary.wireOf(reference)));
  }

  override decode(bytes: Uint8Array): GraphReference {
    const reference = GraphReferenceWireBoundary.referenceOf(fieldsOf(this.#parse(bytes)));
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

/** The version 1 record: the reference fields inside the domain and version envelope. */
function envelopeOf(wire: GraphReferenceWire): ReferenceWire {
  const common: CommonWire = { domain: GRAPH_REFERENCE_DOMAIN, version: WIRE_VERSION, graph: wire.graph, handle: { ...wire.handle }, capabilities: [...wire.capabilities] };
  return wire.kind === OWNED_REFERENCE_KIND
    ? { ...common, kind: OWNED_REFERENCE_KIND, pin: wire.pin }
    : { ...common, kind: LIVE_REFERENCE_KIND, repository: wire.repository };
}

/** The reference fields of a validated version 1 record. */
function fieldsOf(record: ReferenceWire): GraphReferenceWire {
  const common = { graph: record.graph, handle: record.handle, capabilities: record.capabilities };
  return record.kind === OWNED_REFERENCE_KIND
    ? { ...common, kind: OWNED_REFERENCE_KIND, pin: record.pin }
    : { ...common, kind: LIVE_REFERENCE_KIND, repository: record.repository };
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
