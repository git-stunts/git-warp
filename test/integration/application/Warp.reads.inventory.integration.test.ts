import { afterEach, expect, it, vi } from 'vitest';
import { CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose, WarpAccessDenied } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

it('completes an empty entity inventory without emitting an occurrence or a continuation', async () => {
  const warp = await open(await repository());
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1));
  const observation = await query.entities().page(PageSize.of(1)).read();
  const answers = [];
  for await (const answer of observation) { answers.push(answer); }
  expect(answers).toEqual([]);
  expect(await observation.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
});

it('resumes across two writers at the original basis after another admission', async () => {
  const warp = await open(await repository());
  const add = (subject: string) => intent.entity.add({ subject, properties: { title: subject } });
  retained(await warp.as('alice').execute(add('first')));
  retained(await warp.as('bob').execute(add('second')));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().page(PageSize.of(1));
  const first = await query.read();
  const readings = [];
  for await (const value of first) { readings.push(value); }
  expect(readings).toHaveLength(1);
  const receipt = await first.receipt;
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new Error('expected a second inventory page');
  }
  retained(await warp.as('alice').execute(add('later')));
  const second = await query.resume(receipt.coverage.continuation).read();
  for await (const value of second) { readings.push(value); }
  expect(await second.receipt).toMatchObject({ status: 'completed', coverage: expect.any(CompleteCoverage) });
  expect(readings).toHaveLength(2);
  for (const subject of ['first', 'second']) {
    expect(readings).toContainEqual(expect.objectContaining({
      representation: { subject }, initialProperties: { title: subject },
    }));
  }
});

it('authorizes a graph-wide inventory before emitting any admissions', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'private', properties: {} })));
  const authorize = vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('private inventory'));
  const observer = ObserverIdentity.of('person', 'reader');
  const purpose = Purpose.of('inventory', 'display', 1);
  const observation = await Optic(warp.forObserver(observer)).forPurpose(purpose).entities().read();
  const answers = [];
  for await (const answer of observation) { answers.push(answer); }
  expect(answers).toEqual([]);
  expect(authorize).toHaveBeenCalledOnce();
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ observer, purpose, subject: null, edge: null }));
  expect(await observation.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
});
