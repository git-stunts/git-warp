import { afterEach, expect, it } from 'vitest';
import { CompleteCoverage, ObserverIdentity, Optic, PageSize, Purpose } from '../../../index.ts';
import { disposeWarpFixtures, open, repository } from '../../helpers/WarpWriteFixture.ts';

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
