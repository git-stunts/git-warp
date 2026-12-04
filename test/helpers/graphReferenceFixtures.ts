import fc from 'fast-check';
import ManifestCommitment from '../../src/domain/retained/ManifestCommitment.ts';
import GraphCapabilitySet from '../../src/domain/graph/reference/GraphCapabilitySet.ts';
import GraphCapabilityToken from '../../src/domain/graph/reference/GraphCapabilityToken.ts';
import GraphIdentity from '../../src/domain/graph/reference/GraphIdentity.ts';
import GraphReference from '../../src/domain/graph/reference/GraphReference.ts';
import GraphReferenceHandle from '../../src/domain/graph/reference/GraphReferenceHandle.ts';
import GraphReferenceRetention from '../../src/domain/graph/reference/GraphReferenceRetention.ts';
import LiveGraphReference from '../../src/domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../src/domain/graph/reference/OwnedGraphReference.ts';
import RemoteRepositoryAuthority from '../../src/domain/graph/reference/RemoteRepositoryAuthority.ts';
import SameRepositoryAuthority from '../../src/domain/graph/reference/SameRepositoryAuthority.ts';
import OwnershipFact, { type ReferenceOwner } from '../../src/domain/graph/reference/OwnershipFact.ts';
import ReferenceAttachmentId from '../../src/domain/graph/reference/ReferenceAttachmentId.ts';
import AttachmentKey from '../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../src/domain/graph/NodeRecord.ts';
import { RESERVED_GRAPH_NAME_SEGMENTS } from '../../src/domain/utils/RefLayout.ts';

export const PIN = 'ab'.repeat(32);
export const NEWER_PIN = 'cd'.repeat(32);
export const PARENT = new GraphIdentity('team/parent');
export const NODE = NodeRecord.fromLegacyNodeId('user:alice');
export const SLOT = new AttachmentKey('avatar-graph');

/** An ownership fact of `reference` in the parent graph; defaults: owner NODE, slot SLOT, attachment `attachment-1`. */
export function fact(reference: OwnedGraphReference, options: { owner?: ReferenceOwner; slot?: string; attachment?: string } = {}): OwnershipFact {
  return new OwnershipFact({
    parent: PARENT,
    owner: options.owner ?? NODE,
    slot: new AttachmentKey(options.slot ?? SLOT.toString()),
    attachment: new ReferenceAttachmentId(options.attachment ?? 'attachment-1'),
    reference,
  });
}

/** A reference of neither shipped kind: the impossible state that dispatch must refuse. */
export class ThirdKindReference extends GraphReference {
  constructor() {
    super({ graph: new GraphIdentity('third'), handle: GraphReferenceHandle.retainedManifest(), capabilities: GraphCapabilitySet.EMPTY });
  }

  override get authority(): SameRepositoryAuthority {
    return SameRepositoryAuthority.INSTANCE;
  }

  override get retention(): GraphReferenceRetention {
    return GraphReferenceRetention.NOT_RETAINED;
  }

  override equals(other: GraphReference): boolean {
    return other === this;
  }
}

/** A capability set over `tokens`. */
export function capabilities(...tokens: string[]): GraphCapabilitySet {
  return new GraphCapabilitySet(tokens.map((token) => new GraphCapabilityToken(token)));
}

/** An owned reference to `graph` pinned to `pin`, needing `tokens`. */
export function owned(graph: string, pin: string = PIN, tokens: readonly string[] = []): OwnedGraphReference {
  return new OwnedGraphReference({
    graph: new GraphIdentity(graph),
    handle: GraphReferenceHandle.retainedManifest(),
    capabilities: capabilities(...tokens),
    commitment: new ManifestCommitment(pin),
  });
}

/** A live reference to `graph` under `repository` (null: the same repository), needing `tokens`. */
export function live(graph: string, repository: string | null = null, tokens: readonly string[] = []): LiveGraphReference {
  return new LiveGraphReference({
    graph: new GraphIdentity(graph),
    handle: GraphReferenceHandle.retainedManifest(),
    capabilities: capabilities(...tokens),
    authority: repository === null ? SameRepositoryAuthority.INSTANCE : new RemoteRepositoryAuthority(repository),
  });
}

const SEGMENT = fc.stringMatching(/^[a-z][a-z0-9_-]{0,11}$/u).filter((segment) => !RESERVED_GRAPH_NAME_SEGMENTS.has(segment));
const GRAPH_NAME = fc.array(SEGMENT, { minLength: 1, maxLength: 3 }).map((segments) => segments.join('/'));
const TOKEN = fc.stringMatching(/^[a-z0-9][a-z0-9._:/-]{0,23}$/u);
const TOKENS = fc.uniqueArray(TOKEN, { maxLength: 6 });
const DIGEST = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''));
const SCHEMA = fc.integer({ min: 1, max: 2 ** 31 });
const LOCATOR = fc.stringMatching(/^[\x21-\x7e]{1,40}$/u);

function handle(schema: number): GraphReferenceHandle {
  return new GraphReferenceHandle(GraphReferenceHandle.RETAINED_MANIFEST_KIND, schema);
}

/** Generated valid owned references. */
export const OWNED_REFERENCES: fc.Arbitrary<OwnedGraphReference> = fc.record({
  graph: GRAPH_NAME, tokens: TOKENS, pin: DIGEST, schema: SCHEMA,
}).map((fields) => new OwnedGraphReference({
  graph: new GraphIdentity(fields.graph),
  handle: handle(fields.schema),
  capabilities: capabilities(...fields.tokens),
  commitment: new ManifestCommitment(fields.pin),
}));

/** Generated valid live references, half of them in the same repository. */
export const LIVE_REFERENCES: fc.Arbitrary<LiveGraphReference> = fc.record({
  graph: GRAPH_NAME, tokens: TOKENS, schema: SCHEMA, repository: fc.option(LOCATOR, { nil: null }),
}).map((fields) => new LiveGraphReference({
  graph: new GraphIdentity(fields.graph),
  handle: handle(fields.schema),
  capabilities: capabilities(...fields.tokens),
  authority: fields.repository === null ? SameRepositoryAuthority.INSTANCE : new RemoteRepositoryAuthority(fields.repository),
}));

/** Generated valid references of both kinds. */
export const GRAPH_REFERENCES: fc.Arbitrary<GraphReference> = fc.oneof(OWNED_REFERENCES, LIVE_REFERENCES);
