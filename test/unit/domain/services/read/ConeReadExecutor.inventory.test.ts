import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import { expect, it, vi } from 'vitest';
import ObservedWarp from '../../../../../src/application/ObservedWarp.ts';
import { bindObservedWarp } from '../../../../../src/application/ObservedWarpRuntime.ts';
import Optic from '../../../../../src/application/Optic.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import type { CreateOpaqueId } from '../../../../../src/domain/api/createOpaqueId.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import { admissionPatch, unmarkedEntityPatch } from '../../../../helpers/entityAdmissionPatches.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { TestAccess } from '../../../../helpers/WarpWriteFixture.ts';
import continuedInventoryPage from '../../../../helpers/continuedInventoryPage.ts';

const births = admissionPatch({ writer: 'alice', lamport: 1, sha: 'a'.repeat(40), firstCounter: 1,
  entities: [{ subject: 'first' }, { subject: 'second' }, { subject: 'third' }] });
const identity: CreateOpaqueId = (namespace, parts) => Promise.resolve([namespace, ...parts].join(':'));

function inventory(entries: readonly PatchEntry[], createId?: CreateOpaqueId) {
  const feed = new MemoryConeFeed('graph');
  if (entries.length > 0) { feed.chains.set('alice', [...entries]); }
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', feed, store: new InMemoryConeRecordStore() });
  const executor = new ConeReadExecutor({ graph: 'graph', access: new TestAccess(), cone: () => Promise.resolve(basis),
    ...(createId === undefined ? {} : { createId }) });
  const view = new ObservedWarp(ObserverIdentity.of('person', 'reader'));
  bindObservedWarp(view, asked => executor.read(asked));
  return Optic(view).forPurpose(Purpose.of('inventory', 'display', 1)).entities();
}

it('completes an empty inventory without acquiring a records-tree pin', async () => {
  using pin = vi.spyOn(ConeReader.prototype, 'pinReadRoot');
  const observation = await inventory([], identity).read();
  expect(await Array.fromAsync(observation)).toEqual([]);
  expect(await observation.receipt).toMatchObject({
    status: 'completed', records: 0, bytes: 0, coverage: expect.any(CompleteCoverage),
  });
  expect(pin).not.toHaveBeenCalled();
});

it('charges the first writer tally and head, then resumes at the next unread admission', async () => {
  const query = inventory([births], identity).page(PageSize.of(1));
  const first = await query.read();
  const answers = await Array.fromAsync(first);
  expect(answers).toMatchObject([{ representation: { subject: 'third' } }]);
  const receipt = await first.receipt;
  expect(receipt).toMatchObject({ records: 2, bytes: new TextEncoder().encode(JSON.stringify(answers[0])).length });
  const rest = await query.resume(continuedInventoryPage(receipt)).page(PageSize.of(2)).read();
  expect(await Array.fromAsync(rest)).toMatchObject([{ representation: { subject: 'second' } }, { representation: { subject: 'first' } }]);
  const end = await rest.receipt;
  expect(end).toMatchObject({ records: 2, aggregate: { records: 4 } });
  expect(() => continuedInventoryPage(end)).toThrow('Expected a continued inventory page');
});

it('settles byte exhaustion before emitting or charging a partial admission', async () => {
  const observation = await inventory([births], identity).withBudget(ReadBudget.of({ records: 64, work: 64, bytes: 1 })).read();
  expect(await Array.fromAsync(observation)).toEqual([]);
  const receipt = await observation.receipt;
  expect(receipt).toMatchObject({ status: 'budget-exhausted', records: 2, bytes: 0 });
  expect(() => continuedInventoryPage(receipt)).toThrow('Expected a continued inventory page');
});

it('refuses unavailable identity construction before issuing an inventory observation', async () => {
  await expect(inventory([births]).read()).rejects.toThrow('Inventory identity provider is unavailable');
});

it.each([PersistenceError.E_REF_IO, PersistenceError.E_MISSING_OBJECT])('returns a failed receipt when the inventory pin fails with %s', async code => {
  using pin = vi.spyOn(ConeReader.prototype, 'pinReadRoot').mockRejectedValue(new PersistenceError('pin failed', code));
  const observation = await inventory([births], identity).read();
  expect(await Array.fromAsync(observation)).toEqual([]);
  expect(await observation.receipt).toMatchObject({ status: 'failed', cause: code, records: 0, bytes: 0 });
  expect(pin).toHaveBeenCalledOnce();
});

it.each([new TypeError('pin defect'), 'unexpected rejection'])('propagates an unexpected defect when opening an inventory pin', async defect => {
  using pin = vi.spyOn(ConeReader.prototype, 'pinReadRoot').mockRejectedValue(defect);
  await expect(inventory([births], identity).read()).rejects.toBe(defect);
  expect(pin).toHaveBeenCalledOnce();
});

it('preserves a refused admission as an operational failure at its index position', async () => {
  const legacy = unmarkedEntityPatch({ writer: 'alice', lamport: 1, sha: 'a'.repeat(40), counter: 1 });
  const observation = await inventory([legacy], identity).read();
  expect(await observation.receipt).toMatchObject({ status: 'failed', records: 2, cause: 'E_ENTITY_ADMISSION_INVENTORY_LEGACY_AMBIGUOUS' });
});

it('stops byte delivery if cancellation wins during ordering-key projection', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<string>();
  const query = inventory([births], () => { entered.resolve(); return release.promise; });
  const observation = await query.read();
  const pending = observation[Symbol.asyncIterator]().next();
  await entered.promise;
  const cancelled = observation.cancel();
  release.resolve('admission:order');
  expect(await pending).toMatchObject({ done: true });
  expect(await cancelled).toMatchObject({ status: 'cancelled', records: 2, bytes: 0 });
});

it('resumes under a smaller work grant and stops at the original remaining allowance', async () => {
  const query = inventory([births], identity);
  const withWork = (work: number) => query.withBudget(ReadBudget.of({ records: 64, bytes: 4096, work }));
  const first = await withWork(4).page(PageSize.of(1)).read();
  const token = continuedInventoryPage(await first.receipt);
  const next = await withWork(1).resume(token).read();
  expect(await Array.fromAsync(next)).toMatchObject([{ representation: { subject: 'second' } }]);
  const narrow = await next.receipt;
  expect(narrow).toMatchObject({ status: 'completed', records: 1, aggregate: { records: 3 } });
  const final = await withWork(64).resume(continuedInventoryPage(narrow)).read();
  expect(await Array.fromAsync(final)).toMatchObject([{ representation: { subject: 'first' } }]);
  expect(await final.receipt).toMatchObject({ status: 'completed', records: 1, aggregate: { records: 4 } });
});

it('completes when the next record is past the last retained admission', async () => {
  const observation = await inventory([births], identity).read();
  expect(await Array.fromAsync(observation)).toHaveLength(3);
  expect(await observation.receipt).toMatchObject({ status: 'completed', records: 4 });
});

it('stops before projecting an admission if cancellation wins during a head read', async () => {
  const createId = vi.fn(identity);
  const observation = await inventory([births], createId).read();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const records = ConeReader.prototype.records;
  using read = vi.spyOn(ConeReader.prototype, 'records').mockImplementationOnce(records)
    .mockImplementationOnce(async function(this: ConeReader, root, keys) {
      entered.resolve();
      await release.promise;
      return records.call(this, root, keys);
    });
  const pending = observation[Symbol.asyncIterator]().next();
  await entered.promise;
  const cancelled = observation.cancel();
  release.resolve();
  expect(await pending).toMatchObject({ done: true });
  expect(await cancelled).toMatchObject({ status: 'cancelled', records: 2, bytes: 0 });
  expect(read).toHaveBeenCalledTimes(2);
  expect(createId).not.toHaveBeenCalled();
});
