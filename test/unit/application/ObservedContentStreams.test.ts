import { expect, it, vi } from 'vitest';
import PersistenceError from '../../../src/domain/errors/PersistenceError.ts';
import { ObserverIdentity, Purpose, ReadBudget, TraversalAperture, TraversalDirection, WarpAccessDenied, WarpReadGrant, WarpTraversalReadGrant } from '../../../index.ts';
import CapturedContentExecution from '../../../src/domain/services/read/CapturedContentExecution.ts';
import ObservedContentStreams from '../../../src/application/ObservedContentStreams.ts';
import WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import type WarpAccessPort from '../../../src/ports/WarpAccessPort.ts';
import type AssetStoragePort from '../../../src/ports/AssetStoragePort.ts';
import nullLogger from '../../../src/domain/utils/nullLogger.ts';
import { TestAccess } from '../../helpers/WarpWriteFixture.ts';

const budget = ReadBudget.of({ records: 1, bytes: 2, work: 1 });
const request = new WarpReadRequest({
  graph: 'test', observer: ObserverIdentity.of('person', 'reader'), purpose: Purpose.of('attachment', 'display', 1),
  question: 'node.content/v1', subject: 'node', key: null, budget,
});
const grant = new WarpReadGrant({ authority: 'read', budget });

function fixture(open: AssetStoragePort['open']) {
  const access: WarpAccessPort = new TestAccess();
  const authorize = vi.spyOn(access, 'authorizeRead').mockResolvedValue(grant);
  return { streams: new ObservedContentStreams({ stage: vi.fn(), open }, access), authorize };
}

it('checks a dormant open against shutdown before starting authorization', async () => {
  const { streams, authorize } = fixture(vi.fn());
  const dormant = streams.open(request, 'asset');
  await streams.close();
  expect(await dormant.receipt).toMatchObject({ status: 'refused', cause: 'warp-closed' });
  expect(authorize).not.toHaveBeenCalled();
});

it('quiesces an in-flight grant without opening storage after cancellation', async () => {
  const open = vi.fn();
  const { streams, authorize } = fixture(open);
  const started = Promise.withResolvers<void>();
  const allowed = Promise.withResolvers<WarpReadGrant>();
  authorize.mockImplementation(async () => { started.resolve(); return await allowed.promise; });
  const source = streams.open(request, 'asset');
  const outcome = source.receipt;
  await started.promise;
  const closed = streams.close();
  allowed.resolve(grant);
  await closed;
  expect(await outcome).toMatchObject({ status: 'cancelled', bytes: 0 });
  expect(open).not.toHaveBeenCalled();
});

it('accounts for bytes before budget exhaustion and for operational storage failures', async () => {
  const { streams } = fixture(async function* () {
    yield Uint8Array.of(1);
    yield Uint8Array.of(2, 3);
  });
  expect(await streams.open(request, 'asset').receipt).toMatchObject({ status: 'budget-exhausted', bytes: 1 });
  const failed = fixture(async function* () {
    yield Uint8Array.of(1);
    throw new PersistenceError('missing', 'NOT_FOUND');
  });
  expect(await failed.streams.open(request, 'asset').receipt).toMatchObject({ status: 'failed', bytes: 1 });
});

it('refuses before storage and exposes unexpected storage defects to the consumer', async () => {
  const open = vi.fn(async function* () { yield Uint8Array.of(1); throw new Error('storage defect'); });
  const { streams, authorize } = fixture(open);
  authorize.mockResolvedValueOnce(new WarpAccessDenied('revoked'));
  expect(await streams.open(request, 'asset').receipt).toMatchObject({ status: 'refused', bytes: 0 });
  expect(open).not.toHaveBeenCalled();
  const stream = streams.open(request, 'asset');
  const iterator = stream[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ done: false, value: Uint8Array.of(1) });
  await expect(iterator.next()).rejects.toThrow('storage defect');
  expect(await stream.receipt).toMatchObject({ status: 'failed', bytes: 1 });
});

it('reports a defect to the configured logger when only the stream receipt is consumed', async () => {
  const defect = new Error('failed storage invariant');
  const storage = { stage: vi.fn(), open: () => { throw defect; } };
  const logger = { error: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), child: () => nullLogger };
  const streams = new ObservedContentStreams(storage, new TestAccess(), logger);
  expect(await streams.open(request, 'asset').receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
  expect(logger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: defect, question: 'content.open/v1' }));
});

it('requires a captured identity exactly when a read requests attachment bytes', () => {
  expect(() => new WarpReadRequest({ ...request, contentId: 'asset' })).toThrow(/captured content identity/);
  expect(() => new WarpReadRequest({ ...request, question: 'content.open/v1' })).toThrow(/captured content identity/);
});

it('waits for each active storage iterator to close and reports every teardown failure', async () => {
  const first = new Error('first release failed');
  const second = new Error('second release failed');
  const failures = [first, second].values();
  const { streams } = fixture(async function* () {
    const failure = failures.next().value;
    try {
      yield Uint8Array.of(1);
    } finally {
      await Promise.reject(failure);
    }
  });
  const one = streams.open(request, 'one')[Symbol.asyncIterator]();
  const two = streams.open(request, 'two')[Symbol.asyncIterator]();
  await one.next();
  await two.next();
  await expect(streams.close()).rejects.toMatchObject({ errors: [first, second] });
});

it('charges only delivered bytes when cancellation wins during chunk handoff', async () => {
  const staged = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = CapturedContentExecution.prototype.readings;
  using handoff = vi.spyOn(CapturedContentExecution.prototype, 'readings');
  handoff.mockImplementation(async function* (this: CapturedContentExecution, cancelled) {
    const source = original.call(this, cancelled);
    try {
      let chunk = await source.next();
      while (!chunk.done) {
        if (chunk.value[0] === 2) {
          staged.resolve();
          await release.promise;
        }
        yield chunk.value;
        chunk = await source.next();
      }
      return chunk.value;
    } finally {
      await source.return(this.cancelled());
    }
  });
  const { streams } = fixture(async function* () {
    yield Uint8Array.of(1);
    yield Uint8Array.of(2);
  });
  const observation = streams.open(request, 'asset');
  const iterator = observation[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ done: false, value: Uint8Array.of(1) });
  const pending = iterator.next();
  await staged.promise;
  const stopping = observation.cancel();
  release.resolve();
  expect(await pending).toMatchObject({ done: true });
  expect(await stopping).toMatchObject({ status: 'cancelled', bytes: 1 });
  expect(await streams.open(request, 'asset').receipt).toMatchObject({ status: 'completed', bytes: 2 });
});

it('refuses a traversal-only grant before storage opens', async () => {
  const open = vi.fn();
  const { streams, authorize } = fixture(open);
  authorize.mockResolvedValueOnce(new WarpTraversalReadGrant({
    authority: 'traversal', budget,
    aperture: TraversalAperture.of({ origin: 'node', maxDepth: 1, direction: TraversalDirection.BOTH }),
  }));
  expect(await streams.open(request, 'asset').receipt).toMatchObject({
    status: 'refused', cause: 'access-denied: the access boundary gave no grant', bytes: 0,
  });
  expect(open).not.toHaveBeenCalled();
});

it('discards a storage chunk that arrives after cancellation', async () => {
  const entered = Promise.withResolvers<void>();
  const chunk = Promise.withResolvers<Uint8Array>();
  const { streams } = fixture(async function* () { entered.resolve(); yield await chunk.promise; });
  const stream = streams.open(request, 'asset');
  const pending = stream[Symbol.asyncIterator]().next();
  await entered.promise;
  const stopped = stream.cancel();
  chunk.resolve(Uint8Array.of(1));
  expect(await pending).toMatchObject({ done: true });
  expect(await stopped).toMatchObject({ status: 'cancelled', bytes: 0 });
});
