import { afterEach, expect, it } from 'vitest';
import { Coordinate, CompletedObservationReceipt, ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { composed, disposeWarpFixtures, open, repository } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

it('retains a requested empty-graph node read so its Coordinate resolves after reopening storage', async () => {
  const path = await repository();
  const warp = await open(path);
  const reader = ObserverIdentity.of('person', 'reader');
  const query = Optic(warp.forObserver(reader)).forPurpose(Purpose.of('tasks', 'display', 1)).node('absent');
  const ordinary = await (await query.read()).receipt;
  expect(ordinary).toBeInstanceOf(CompletedObservationReceipt);
  const result = await (await query.withCoordinate().read()).receipt;
  if (!(result instanceof CompletedObservationReceipt) || !(result.coordinate instanceof Coordinate)) {
    throw new Error('The requested completed observation must carry its Coordinate');
  }
  expect(ordinary).toMatchObject({ coordinate: null });
  const saved = result.coordinate.toString();
  await warp.close();

  const reopened = await composed(path);
  try {
    const coordinate = ObservationCoordinate.parse(saved);
    if (coordinate === null) { throw new Error('The retained Coordinate did not round trip'); }
    const original = await (await reopened.openCustody()).resolve(coordinate);
    if (!(original instanceof ResolvedObservation)) { throw new Error('The saved read has no retained evidence'); }
    expect(original.preparation.bindings.writePremise).toBeNull();
    expect(original.core().byteLength).toBeGreaterThan(0);
  } finally {
    await reopened.close();
  }
});

it('spends no custody slot on an ordinary read and refuses completion when the sole slot is spent', async () => {
  const warp = await open(await repository(), { limit: 1 });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).node('absent');
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed', coordinate: null });
  expect(await (await query.withCoordinate().read()).receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate) });
  const failed = await query.withCoordinate().read();
  const iterator = failed[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(await failed.receipt).toMatchObject({ status: 'failed', cause: 'retention-reservation-failed' });
});
