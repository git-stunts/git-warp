import { afterEach, expect, it } from 'vitest';
import { CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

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
