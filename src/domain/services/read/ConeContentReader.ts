import ContentAttachment from '../../api/ContentAttachment.ts';
import ContentOwner from '../../api/ContentOwner.ts';
import type ContentQuestion from '../../api/ContentQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';
import OpticContentReading from '../../api/OpticContentReading.ts';
import type { Plurality } from '../../api/Plurality.ts';
import type ContentAttachmentRecord from '../../graph/ContentAttachmentRecord.ts';
import ContentAttachmentProjection from '../ContentAttachmentProjection.ts';
import { CONTENT_PROPERTY_KEY, encodeEdgeKey } from '../KeyCodec.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { edgeVisible } from '../state/StateSerializer.ts';

export type OpenCapturedContent = (handle: string) => AsyncIterable<Uint8Array, void, undefined>;

/** Projects attachment registers from the owner's records at the captured root. */
export async function readConeContent(question: ContentQuestion, scope: {
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly openContent: OpenCapturedContent;
}): Promise<OpticContentReading> {
  const { owner } = question;
  const { reader } = scope.cone;
  const { root } = scope.basis;
  if (owner instanceof NodeQuestion) {
    const node = await reader.node(root, owner.subject);
    const state = hydrateConeState([node], []);
    return reading(new ContentOwner({ kind: 'node', subject: owner.subject }),
      ContentAttachmentProjection.forNode(state, owner.subject), scope.openContent,
      [ConePluralityReader.node(node), ConePluralityReader.register(node, CONTENT_PROPERTY_KEY)]);
  }
  const { from, to, label } = owner;
  const endpoints = from === to ? [from] : [from, to];
  const key = encodeEdgeKey(from, to, label);
  const snapshot = await reader.records(root, [...endpoints.map(id => ConeRecordKey.forNode(id)), ConeRecordKey.forEdge(key)]);
  const edge = snapshot.edge(key);
  const state = hydrateConeState(endpoints.map(id => snapshot.node(id)), [edge]);
  return reading(new ContentOwner({ kind: 'edge', from, to, label }),
    edgeVisible(state, key) ? ContentAttachmentProjection.forEdge(state, owner) : null, scope.openContent,
    [ConePluralityReader.edge(edge)]);
}

function reading(owner: ContentOwner, record: ContentAttachmentRecord | null, open: OpenCapturedContent, pluralities: readonly (Plurality | null)[]): OpticContentReading {
  const payload = record?.payload;
  const attachment = payload === undefined ? null : new ContentAttachment({
    id: payload.handle.toString(), owner: owner.descriptor, mime: payload.mime?.toString() ?? null,
    size: payload.size?.toNumber() ?? null, open: () => open(payload.handle.toString()),
  });
  return new OpticContentReading(owner, attachment, pluralities.filter(item => item !== null));
}
