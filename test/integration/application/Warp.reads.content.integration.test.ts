import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { ObserverIdentity, Optic, OpticContentReading, Purpose, WarpAccessDenied } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

it('checks current permission again when captured attachment bytes are opened', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  const writer = warp.as('alice');
  const content = await writer.stage('hello', { mime: 'text/plain' });
  if (content instanceof WarpAccessDenied) { throw new Error(content.cause); }
  retained(await writer.execute([intent.node.add({ subject: 'a' }), intent.node.attachContent({ subject: 'a', content })]));
  const optic = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')));
  const observation = await optic.forPurpose(Purpose.of('attachments', 'display', 1)).node('a').content().read();
  const answers = [];
  for await (const answer of observation) { answers.push(answer); }
  expect((await observation.receipt).status).toBe('completed');
  expect(answers).toHaveLength(1);
  const answer = answers[0];
  const attachment = answer instanceof OpticContentReading ? answer.attachment : null;
  if (!attachment) { throw new Error('expected a captured attachment'); }
  const denied = vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('revoked'));
  const stream = attachment.open()[Symbol.asyncIterator]();
  await expect(stream.next()).rejects.toThrow();
  expect(denied).toHaveBeenCalledOnce();
});
