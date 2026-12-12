import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompletedObservationReceipt, ContinuedCoverage, ObserverIdentity, Optic, PageSize, Purpose, RefusedObservationReceipt } from '../../../index.ts';
import type { OpticObservation, OpticQuery, OpticReceipt, PageContinuation } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/** #1052, decision D1: a Warp that closes refuses new reads, and its read executor refuses every resume. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function receiptOf(observation: OpticObservation): Promise<OpticReceipt> {
  for await (const reading of observation) {
    expect(reading).toBeDefined();
  }
  return await observation.receipt;
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

describe('Warp reads after close', () => {
  it('refuses a resume after close without reading, and throws on a new read', async () => {
    const warp = await open(await repository());
    retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'project' }),
      intent.node.add({ subject: 'task:a' }),
      intent.node.add({ subject: 'task:b' }),
      intent.edge.add({ from: 'project', to: 'task:a', label: 'has' }),
      intent.edge.add({ from: 'project', to: 'task:b', label: 'has' }),
    ]));
    const query: OpticQuery = Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('project').edgesAround().page(PageSize.of(1));
    const first = await receiptOf(await query.read());

    await warp.close();
    const afterClose = await receiptOf(await query.resume(continuationOf(first)).read());

    expect(afterClose).toBeInstanceOf(RefusedObservationReceipt);
    expect(afterClose).toMatchObject({ cause: 'continuation-session-closed', records: 0 });
    await expect(query.read()).rejects.toMatchObject({ code: 'E_WARP_CLOSED' });
  });
});

it('releases the inventory pin once when closing during the first read', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'one', properties: { title: 'one' } })));
  const acquired = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pin = GitConeRecordStoreAdapter.prototype.pinReadRoot;
  const releasePin = vi.fn(async (release: () => Promise<void>) => await release());
  vi.spyOn(GitConeRecordStoreAdapter.prototype, 'pinReadRoot').mockImplementation(async function(this: GitConeRecordStoreAdapter, root) {
    const release = await pin.call(this, root);
    acquired.resolve();
    await resume.promise;
    return async () => await releasePin(release);
  });
  const reading = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
    .forPurpose(Purpose.of('inventory', 'display', 1)).entities().read();
  await acquired.promise;
  const closing = warp.close();
  resume.resolve();
  const [observation] = await Promise.all([reading, closing]);
  expect(await observation.receipt).toMatchObject({ status: 'cancelled' });
  expect(releasePin).toHaveBeenCalledTimes(1);
});

it('closes cleanly when an ordinary inventory retries a pin deletion after losing its acknowledgement', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.entity.add({ subject: 'one', properties: { title: 'one' } })));
  const lostAcknowledgement = new Error('lost inventory-release acknowledgement');
  const releasePin = vi.fn(async (release: () => Promise<void>) => await release());
  releasePin.mockImplementationOnce(async release => {
    await release();
    throw lostAcknowledgement;
  });
  const pin = GitConeRecordStoreAdapter.prototype.pinReadRoot;
  vi.spyOn(GitConeRecordStoreAdapter.prototype, 'pinReadRoot').mockImplementation(async function(this: GitConeRecordStoreAdapter, root) {
    const release = await pin.call(this, root);
    return async () => await releasePin(release);
  });
  const observation = await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).entities().read();
  const iterator = observation[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ done: false });
  await expect(iterator.next()).rejects.toBe(lostAcknowledgement);
  expect(await observation.receipt).toMatchObject({ status: 'completed' });
  await expect(warp.close()).resolves.toBeUndefined();
  expect(releasePin).toHaveBeenCalledTimes(2);
});
