import { afterEach, expect, it, vi } from 'vitest';
import { Coordinate, ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import ObservationCustodyService from '../../../src/domain/services/custody/ObservationCustodyService.ts';
import ObservationRefused from '../../../src/domain/services/custody/ObservationRefused.ts';
import ConeWriteRecovery from '../../../src/domain/services/write/ConeWriteRecovery.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);
afterEach(() => vi.restoreAllMocks());

async function query(path: string, limit: number) {
  const warp = await open(path, { limit });
  return Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).node('absent').withCoordinate();
}

it('retains a read without sweeping write attempts', async () => {
  const sweep = vi.spyOn(ConeWriteRecovery.prototype, 'sweep');
  const read = await (await query(await repository(), 2)).read();
  expect(await read.receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate) });
  expect(sweep).not.toHaveBeenCalled();
});

it('returns a failed receipt before delivery when the retention store refuses to open', async () => {
  const path = await repository();
  const first = await (await query(path, 2)).read();
  expect(await first.receipt).toMatchObject({ status: 'completed' });
  const second = await (await query(path, 3)).read();
  expect(await second[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
  expect(await second.receipt).toMatchObject({ status: 'failed', cause: 'E_WARP_RETENTION_OPEN' });
});

it('keeps the charged property bytes when custody refuses settlement after delivery', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'task' }),
    intent.property.set({ subject: 'task', key: 'title', value: 'ship' }),
  ]));
  vi.spyOn(ObservationCustodyService.prototype, 'settle').mockResolvedValue(new ObservationRefused('support-limit'));
  const read = await Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).node('task').prop('title').withCoordinate().read();
  const iterator = read[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ value: { value: 'ship' }, done: false });
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(await read.receipt).toMatchObject({
    status: 'failed', cause: 'retention-settlement-failed', records: 1, bytes: 6,
    aggregate: { records: 1, bytes: 6 },
  });
});
