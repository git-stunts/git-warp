import ContentAttachment from '../../api/ContentAttachment.ts';
import type ContentOwner from '../../api/ContentOwner.ts';
import type ContentQuestion from '../../api/ContentQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';
import type OpticObservation from '../../api/OpticObservation.ts';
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

export type OpenCapturedContent = (handle: string) => OpticObservation<Uint8Array>;

type ContentReadScope = {
  readonly cone: Pick<ConeLaneBasis, 'reader'>;
  readonly basis: ConeBasis;
  readonly openContent: OpenCapturedContent;
};

/** Projects attachment registers from the owner's records at the captured root. */
export async function readConeContent(question: ContentQuestion, scope: ContentReadScope): Promise<OpticContentReading> {
  const { owner } = question;
  const { reader } = scope.cone;
  const { root } = scope.basis;
  if (owner instanceof NodeQuestion) {
    const node = await reader.node(root, owner.subject);
    const state = hydrateConeState([node], []);
    return reading({
      owner: question.contentOwner,
      record: ContentAttachmentProjection.forNode(state, owner.subject),
      open: scope.openContent,
      pluralities: [ConePluralityReader.node(node), ConePluralityReader.register(node, CONTENT_PROPERTY_KEY)],
    });
  }
  const { from, to, label } = owner;
  const endpoints = from === to ? [from] : [from, to];
  const key = encodeEdgeKey(from, to, label);
  const snapshot = await reader.records(root, [...endpoints.map(id => ConeRecordKey.forNode(id)), ConeRecordKey.forEdge(key)]);
  const edge = snapshot.edge(key);
  const state = hydrateConeState(endpoints.map(id => snapshot.node(id)), [edge]);
  const visible = edgeVisible(state, key);
  return reading({
    owner: question.contentOwner,
    record: visible ? ContentAttachmentProjection.forEdge(state, owner) : null,
    open: scope.openContent,
    pluralities: [ConePluralityReader.edge(edge), visible ? ConePluralityReader.register(edge, CONTENT_PROPERTY_KEY) : null],
  });
}

function reading(fields: {
  owner: ContentOwner;
  record: ContentAttachmentRecord | null;
  open: OpenCapturedContent;
  pluralities: readonly (Plurality | null)[];
}): OpticContentReading {
  const { owner, record, open, pluralities } = fields;
  return new OpticContentReading(owner, record === null ? null : attachment(record, owner, open),
    pluralities.filter(item => item !== null));
}

function attachment(record: ContentAttachmentRecord, owner: ContentOwner, open: OpenCapturedContent): ContentAttachment<OpticObservation<Uint8Array>> {
  const { payload } = record;
  const id = payload.handle.toString();
  return new ContentAttachment({
    id, owner: owner.descriptor, mime: payload.mime?.toString() ?? null,
    size: payload.size?.toNumber() ?? null, open: () => open(id),
  });
}
