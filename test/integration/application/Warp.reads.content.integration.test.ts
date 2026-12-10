import GitCasAssetStorageAdapter from '../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { type OpticAnswer, ObserverIdentity, Optic, OpticContentReading, Purpose, WarpAccessDenied } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

it('checks current permission again when captured attachment bytes are opened', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  const writer = warp.as('alice');
  const content = await writer.stage('hello', { mime: 'text/plain' });
  if (content instanceof WarpAccessDenied) { throw new Error(content.cause); }
  retained(await writer.execute([intent.node.add({ subject: 'a' }), intent.node.attachContent({ subject: 'a', content })]));
  const optic = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')));
  const observation = await optic.forPurpose(Purpose.of('attachments', 'display', 1)).node('a').content().read();
  const answers: OpticAnswer[] = [];
  for await (const answer of observation) { answers.push(answer); }
  expect((await observation.receipt).status).toBe('completed');
  expect(answers).toHaveLength(1);
  const answer = answers[0];
  const attachment = answer instanceof OpticContentReading ? answer.attachment : null;
  if (!attachment) { throw new Error('expected a captured attachment'); }
  expect(attachment).toMatchObject({ size: 5, mime: 'text/plain' });
  retained(await writer.execute(intent.node.clearContent({ subject: 'a' })));
  const captured: number[] = [];
  for await (const chunk of attachment.open()) { captured.push(...chunk); }
  expect(new Uint8Array(captured)).toEqual(new TextEncoder().encode('hello'));
  const storage = vi.spyOn(GitCasAssetStorageAdapter.prototype, 'open');
  const denied = vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('revoked'));
  const stream = attachment.open()[Symbol.asyncIterator]();
  await expect(stream.next()).rejects.toThrow('revoked');
  expect(storage).not.toHaveBeenCalled();
  expect(denied).toHaveBeenCalledWith(expect.objectContaining({ subject: 'a', question: 'content.open/v1', contentId: attachment.id }));
  expect(denied).toHaveBeenCalledOnce();
});

it('reads the selected edge attachment only while the edge and both endpoints are visible', async () => {
  const warp = await open(await repository());
  const writer = warp.as('alice');
  const edge = { from: 'a', to: 'b', label: 'link' };
  const staged = await writer.stage('edge');
  if (staged instanceof WarpAccessDenied) { throw new Error(staged.cause); }
  retained(await writer.execute([
    intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }),
    intent.edge.add(edge), intent.edge.attachContent({ ...edge, content: staged }),
  ]));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('attachments', 'display', 1)).edge('a', 'b', 'link').content();
  const before = await query.read();
  const seen: OpticAnswer[] = [];
  for await (const answer of before) { seen.push(answer); }
  expect(seen).toMatchObject([{ attachment: { size: 4, owner: { kind: 'edge', ...edge } } }]);
  expect(await before.receipt).toMatchObject({ status: 'completed', records: 3 });
  retained(await writer.execute(intent.node.remove({ subject: 'b' })));
  const after = await query.read();
  const hidden: OpticAnswer[] = [];
  for await (const answer of after) { hidden.push(answer); }
  expect(hidden).toMatchObject([{ attachment: null }]);
  expect(await after.receipt).toMatchObject({ status: 'completed', records: 3 });
});
