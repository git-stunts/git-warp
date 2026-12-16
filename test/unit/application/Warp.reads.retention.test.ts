import { afterEach, assert, expect, it, vi } from 'vitest';
import { CompletedObservationReceipt, ContinuedCoverage, GrantLimitedContinuedCoverage, Coordinate, PageSize, ReadBudget, TraversalAperture, WarpTraversalReadGrant, ObserverIdentity, Optic, Purpose } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import ObservationCustodyService from '../../../src/domain/services/custody/ObservationCustodyService.ts';
import NoOpLogger from '../../../src/infrastructure/adapters/NoOpLogger.ts';
import ObservationIndeterminate from '../../../src/domain/services/custody/ObservationIndeterminate.ts';
import ObservationReconcileOnly from '../../../src/domain/services/custody/ObservationReconcileOnly.ts';
import ObservationRefused from '../../../src/domain/services/custody/ObservationRefused.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeContendedObstruction from '../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeStoreUnavailableError from '../../../src/domain/errors/ConeStoreUnavailableError.ts';
import ConeWriteRecovery from '../../../src/domain/services/write/ConeWriteRecovery.ts';
import { disposeWarpFixtures, git, open, repository, retained, storedStrand, TestAccess } from '../../helpers/WarpWriteFixture.ts';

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

it('ends a retained read before delivery when its captured basis cannot be stored', async () => {
  const read = await query(await repository(), 2);
  const failure = new ConeStoreUnavailableError('store basis', new Error('unavailable'));
  const basis = vi.spyOn(ConeLaneBasis.prototype, 'acquireRetainedCurrentObservation').mockRejectedValueOnce(failure);
  expect(await (await read.read()).receipt).toMatchObject({ status: 'failed', cause: failure.code, records: 0 });
  basis.mockResolvedValueOnce(new ConeContendedObstruction('todos', 3));
  expect(await (await read.read()).receipt).toMatchObject({
    status: 'failed', cause: 'cone_contended', records: 0, repairHints: [{ code: 'retry_read' }],
  });
  basis.mockRejectedValueOnce('transport failure');
  await expect(read.read()).rejects.toBe('transport failure');
});

it('cancels the custody attempt after refused preparation and preserves the next slot', async () => {
  const read = await query(await repository(), 1);
  vi.spyOn(ObservationCustodyService.prototype, 'prepare').mockResolvedValueOnce(new ObservationRefused('support-limit'));
  const failed = await read.read();
  expect(await failed[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
  expect(await failed.receipt).toMatchObject({ status: 'failed', cause: 'retention-preparation-failed', records: 1 });
  expect(await (await read.read()).receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate) });
});

it('returns a failed retained inventory receipt without reserving custody when its read pin is unavailable', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'item', properties: { title: 'item' } })));
  const failure = new ConeStoreUnavailableError('pin inventory', new Error('unavailable'));
  vi.spyOn(ConeReader.prototype, 'pinReadRoot').mockRejectedValueOnce(failure);
  const begin = vi.spyOn(ObservationCustodyService.prototype, 'begin');
  const read = await Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).entities().page(PageSize.of(1)).withCoordinate().read();
  expect(await Array.fromAsync(read)).toEqual([]);
  expect(await read.receipt).toMatchObject({ status: 'failed', cause: failure.code, records: 0, bytes: 0 });
  expect(begin).not.toHaveBeenCalled();
});

it('retains successive inventory pages and cancels a third page before delivery', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(['a', 'b', 'c'].map(subject => intent.entity.add({ subject, properties: { title: subject } }))));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).entities().page(PageSize.of(1)).withCoordinate();
  const first = await (await query.read()).receipt;
  assert(first instanceof CompletedObservationReceipt && first.coverage instanceof ContinuedCoverage);
  const second = await (await query.resume(first.coverage.continuation).read()).receipt;
  assert(second instanceof CompletedObservationReceipt && second.coverage instanceof ContinuedCoverage);
  expect(second.coordinate).toBeInstanceOf(Coordinate);
  expect(second.coordinate?.toString()).not.toBe(first.coordinate?.toString());
  const pins = () => git(path, ['for-each-ref', '--format=%(refname)', 'refs/warp-local/read-sessions']);
  expect(pins()).toMatch(/^refs\/warp-local\/read-sessions\//u);
  const third = await query.resume(second.coverage.continuation).read();
  expect(await third.cancel()).toMatchObject({ status: 'cancelled', records: 0 });
  expect(pins()).toBe('');
});

it('settles an empty retained traversal and reports its charged zero when custody refuses the next reservation', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), { limit: 1 }, access);
  const aperture = TraversalAperture.of({ origin: 'absent', maxDepth: 0 });
  vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpTraversalReadGrant({
    authority: 'reader', aperture, budget: ReadBudget.of({ records: 4, bytes: 4096, work: 4 }),
  }));
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).node('absent').traverse({ maxDepth: 0 }).withCoordinate();
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed', records: 0, coordinate: expect.any(Coordinate) });
  expect(await (await query.read()).receipt).toMatchObject({ status: 'failed', records: 0, cause: 'retention-reservation-failed' });
});

it('retains the pinned strand basis for a zero-depth traversal', async () => {
  const path = await repository();
  const access = new TestAccess();
  const warp = await open(path, {}, access);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'root' })));
  const strandId = await storedStrand(path, 'review');
  const view = issuedStrand(warp, strandId).forObserver(ObserverIdentity.of('person', 'reader'));
  const aperture = TraversalAperture.of({ origin: 'root', maxDepth: 0 });
  vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpTraversalReadGrant({
    authority: 'reader', aperture, budget: ReadBudget.of({ records: 4, bytes: 4096, work: 4 }),
  }));
  const query = Optic(view).forPurpose(Purpose.of('tasks', 'display', 1)).node('root').traverse({ maxDepth: 0 }).withCoordinate();
  expect(await (await query.read()).receipt).toMatchObject({ status: 'completed', coordinate: expect.any(Coordinate), records: 0 });
});

it('retains a page stopped by its narrower grant and declines custody when the remaining budget runs out', async () => {
  const warp = await open(await repository());
  for (const writer of ['a', 'b']) {
    retained(await warp.as(writer).execute([1, 2, 3, 4].map(i => intent.entity.add({
      subject: writer + i, properties: { title: writer + i },
    }))));
  }
  const budget = (work: number) => ReadBudget.of({ records: 64, bytes: 10000, work });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).entities().withCoordinate();
  const first = await (await query.withBudget(budget(6)).page(PageSize.of(1)).read()).receipt;
  assert(first instanceof CompletedObservationReceipt && first.coverage instanceof ContinuedCoverage);
  const narrow = await (await query.withBudget(budget(1)).page(PageSize.of(4)).resume(first.coverage.continuation).read()).receipt;
  assert(narrow instanceof CompletedObservationReceipt && narrow.coverage instanceof GrantLimitedContinuedCoverage);
  expect(narrow.coordinate).toBeInstanceOf(Coordinate);
  expect(narrow.coverage.recordLimit).toBe(1);
  const exhausted = await (await query.withBudget(budget(64)).page(PageSize.of(4)).resume(narrow.coverage.continuation).read()).receipt;
  expect(exhausted).toMatchObject({ status: 'budget-exhausted', aggregate: { records: 6 } });
});

it.each(['indeterminate', 'refused', 'reconcile'])('reports %s cleanup without overriding cancellation', async mode => {
  const logger = new NoOpLogger();
  const error = vi.spyOn(logger, 'error');
  const warp = await open(await repository(), {}, new TestAccess(), { logger });
  const cause = new Error('storage unavailable');
  const cancel = vi.spyOn(ObservationCustodyService.prototype, 'cancel').mockImplementation(async attempt => {
    if (mode === 'indeterminate') { return await Promise.resolve(new ObservationIndeterminate('cancellation', cause)); }
    if (mode === 'refused') { return new ObservationRefused('contention'); }
    return new ObservationReconcileOnly(attempt);
  });
  const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('tasks', 'display', 1)).node('task').withCoordinate().read();
  expect(await observation[Symbol.asyncIterator]().next()).toMatchObject({ done: false });
  expect(await observation.cancel()).toMatchObject({ status: 'cancelled' });
  expect(cancel).toHaveBeenCalledTimes(1);
  const call = cancel.mock.calls[0];
  assert(call, 'Cancellation must identify its admitted attempt');
  const [attempt] = call;
  const detail = mode === 'indeterminate' ? { error: cause } : { reason: mode === 'refused' ? 'contention' : 'reconcile-only' };
  expect(error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ attempt: attempt.identity.attemptId.value, ...detail }));
});
