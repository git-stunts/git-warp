import { expect, it } from 'vitest';
import ContentAttachment from '../../../src/domain/api/ContentAttachment.ts';
import ContentOwner, { type ContentOwnerDescriptor } from '../../../src/domain/api/ContentOwner.ts';
import ContentQuestion from '../../../src/domain/api/ContentQuestion.ts';
import EdgeQuestion from '../../../src/domain/api/EdgeQuestion.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import CompletedObservationReceipt from '../../../src/domain/api/CompletedObservationReceipt.ts';
import OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import OpticContentReading from '../../../src/domain/api/OpticContentReading.ts';

const node: ContentOwnerDescriptor = { kind: 'node', subject: 'A' };
const edge: ContentOwnerDescriptor = { kind: 'edge', from: 'A', to: 'B', label: 'knows' };

function attachment(owner: ContentOwnerDescriptor): ContentAttachment<OpticObservation<Uint8Array>> {
  return new ContentAttachment({ id: 'asset', mime: null, size: null, owner,
    open: () => new OpticObservation<Uint8Array>(new CompletedObservationReceipt({
      graph: 'graph', observer: 'reader', purpose: 'display', question: 'content.open/v1', records: 0,
    })) });
}

it.each([
  new NodeQuestion('A\0B'), new EdgeQuestion('\x01A', 'B', 'knows'),
  new EdgeQuestion('A', 'B\0C', 'knows'), new EdgeQuestion('A', 'B', '\x01knows'),
])('refuses a reserved owner while building the content question', question => {
  expect(() => new ContentQuestion(question)).toThrow(/must not/);
});

it.each<readonly [ContentOwnerDescriptor, ContentOwnerDescriptor]>([
  [node, { ...node, subject: 'B' }], [node, edge], [edge, node],
  [edge, { ...edge, from: 'C' }], [edge, { ...edge, to: 'C' }], [edge, { ...edge, label: 'likes' }],
])('refuses attachment metadata belonging to a different owner', (owner, other) => {
  expect(() => new OpticContentReading(new ContentOwner(owner), attachment(other), [])).toThrow(/owner/);
});

it.each([node, edge])('accepts an independently constructed matching owner or an absent attachment', async descriptor => {
  const owner = new ContentOwner(descriptor);
  const content = attachment(descriptor);
  const answer = new OpticContentReading(owner, content, []);
  expect(answer.attachment).toBe(content);
  expect(await answer.attachment?.open().receipt).toBeInstanceOf(CompletedObservationReceipt);
  expect(new OpticContentReading(owner, null, []).attachment).toBeNull();
});

it('rejects invalid owners and attachment metadata from JavaScript callers', () => {
  // @ts-expect-error Exercise the JavaScript constructor boundary.
  expect(() => new ContentQuestion(node)).toThrow(/node or edge owner/);
  // @ts-expect-error A descriptor alone is not a validated owner.
  expect(() => new OpticContentReading(node, null, [])).toThrow(/validated owner/);
  // @ts-expect-error A raw attachment object has no stream capability.
  expect(() => new OpticContentReading(new ContentOwner(node), {}, [])).toThrow(/validated owner/);
});
