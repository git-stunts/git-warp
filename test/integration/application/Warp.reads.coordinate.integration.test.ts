import { afterEach, assert, expect, it } from 'vitest';
import { Coordinate, CompletedObservationReceipt, ObserverIdentity, Optic, Purpose, WarpAccessDenied } from '../../../index.ts';
import { AssetHandle } from '@git-stunts/git-cas';
import ObservationDependency from '../../../src/domain/services/custody/ObservationDependency.ts';
import ObservationDependencyClaim from '../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import nodeCrypto from '../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { intent } from '../../../advanced.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { composed, disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

it('retains a requested empty-graph node read so its Coordinate resolves after reopening storage', async () => {
  const path = await repository();
  const warp = await open(path);
  const reader = ObserverIdentity.of('person', 'reader');
  const query = Optic(warp.forObserver(reader)).forPurpose(Purpose.of('tasks', 'display', 1)).node('absent');
  const ordinary = await (await query.read()).receipt;
  expect(ordinary).toBeInstanceOf(CompletedObservationReceipt);
  const result = await (await query.withCoordinate().read()).receipt;
  assert(result instanceof CompletedObservationReceipt, 'The requested completed observation must carry its Coordinate');
  assert(result.coordinate instanceof Coordinate, 'The requested completed observation must carry its Coordinate');
  expect(ordinary).toMatchObject({ coordinate: null });
  const saved = result.coordinate.toString();
  await warp.close();

  const reopened = await composed(path);
  try {
    const coordinate = ObservationCoordinate.parse(saved);
    assert(coordinate !== null, 'The retained Coordinate did not round trip');
    const original = await (await reopened.openCustody()).resolve(coordinate);
    assert(original instanceof ResolvedObservation, 'The saved read has no retained evidence');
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

it('pins the captured asset tree in custody when an attachment changes after the read', async () => {
  const path = await repository();
  const warp = await open(path);
  const writer = warp.as('alice');
  const content = await writer.stage('original payload');
  assert(!(content instanceof WarpAccessDenied), 'The writer must be allowed to stage content');
  retained(await writer.execute([intent.node.add({ subject: 'a' }), intent.node.attachContent({ subject: 'a', content })]));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('attachments', 'display', 1)).node('a').content().withCoordinate();
  const captured = await (await query.read()).receipt;
  expect(captured).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate) });
  assert(captured instanceof CompletedObservationReceipt, 'Expected a retained content observation');
  assert(captured.coordinate instanceof Coordinate, 'Expected a retained content observation');
  retained(await writer.execute(intent.node.clearContent({ subject: 'a' })));
  await warp.close();
  const reopened = await composed(path);
  try {
    const coordinate = ObservationCoordinate.parse(captured.coordinate.toString());
    assert(coordinate !== null, 'Invalid content Coordinate');
    const original = await (await reopened.openCustody()).resolve(coordinate);
    assert(original instanceof ResolvedObservation, 'Missing retained content evidence');
    const manifest = new ObservationDependency('tree', AssetHandle.parse(content.id).oid);
    const expected = await ObservationDependencyClaim.of(nodeCrypto, [manifest]);
    expect(original.preparation.bindings.dependencies.equals(expected)).toBe(true);
  } finally {
    await reopened.close();
  }
});
