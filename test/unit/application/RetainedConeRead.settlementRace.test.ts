import ObservationRefused from '../../../src/domain/services/custody/ObservationRefused.ts';
import OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import RetainedObservation from '../../../src/domain/services/custody/RetainedObservation.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { CompletedObservationReceipt, Coordinate, ObserverIdentity, OpticReading, Purpose, ReadBudget, WarpReadGrant } from '../../../index.ts';
import WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import { intent } from '../../../advanced.ts';
import { buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import RetainedConeRead from '../../../src/domain/services/read/RetainedConeRead.ts';
import ObservationReceipts from '../../../src/domain/services/read/ObservationReceipts.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import nodeCrypto from '../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { composed, disposeWarpFixtures, git, GRAPH, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

const request = new WarpReadRequest({
  graph: 'todos', observer: ObserverIdentity.of('person', 'reader'), purpose: Purpose.of('tasks', 'display', 1),
  question: 'node.presence/v1', subject: 'todo', key: null, budget: null, retention: 'coordinate',
});
const grant = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 2, bytes: 32, work: 4 }) });
const receipt = new ObservationReceipts(request);
const reading = new OpticReading({ subject: 'todo', key: null, value: null, present: false });
const format = { dependencies: () => [], encode: () => Uint8Array.of(1) };

function execution() {
  return {
    async *readings() {
      yield await Promise.resolve(reading);
      return receipt.completed(1);
    },
    cancelled: () => receipt.cancelled(0),
    failed: (cause: string) => receipt.failed(cause),
  };
}

it.each(['retained', 'refused'])('returns the %s settlement outcome to a concurrent cancellation', async outcome => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo' })));
  const storedBasis = git(path, ['rev-parse', buildConeHeadRef(GRAPH)]);
  const product = await composed(path);
  try {
    const custody = await product.openCustody();
    const settle = custody.settle.bind(custody);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const durable = Promise.withResolvers<boolean>();
    vi.spyOn(custody, 'settle').mockImplementation(async (...args) => {
      entered.resolve();
      await release.promise;
      const result = outcome === 'retained' ? await settle(...args) : new ObservationRefused('support-limit');
      durable.resolve(result instanceof RetainedObservation);
      return result;
    });
    const retention = new RetainedConeRead({ open: () => Promise.resolve(custody), crypto: nodeCrypto, record: format });
    const observation = new OpticObservation(retention.execution({ request, grant, basis: storedBasis, execution: execution() }));
    const result = observation.receipt;
    await entered.promise;
    const cancellation = observation.cancel();
    release.resolve();
    const terminal = await result;
    expect(await cancellation).toBe(terminal);
    const wasRetained = await durable.promise;
    if (outcome === 'refused') {
      expect(wasRetained).toBe(false);
      expect(terminal).toMatchObject({ status: 'failed', cause: 'retention-settlement-failed' });
    } else {
      expect(wasRetained).toBe(true);
      expect(terminal).toBeInstanceOf(CompletedObservationReceipt);
      expect(terminal instanceof CompletedObservationReceipt && terminal.coordinate).toBeInstanceOf(Coordinate);
    }
  } finally {
    await product.close();
  }
});

it('cancels the prepared reservation when collection finishes before settlement claims it', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo' })));
  const basis = git(path, ['rev-parse', buildConeHeadRef(GRAPH)]);
  const product = await composed(path);
  try {
    const custody = await product.openCustody();
    const settle = vi.spyOn(custody, 'settle');
    const cancel = vi.spyOn(custody, 'cancel');
    const collected = Promise.withResolvers<void>();
    const source = execution();
    const iterator = source.readings();
    const completed = receipt.completed(1);
    const next = iterator.next.bind(iterator);
    vi.spyOn(iterator, 'next').mockImplementationOnce(next).mockResolvedValueOnce({
      done: true,
      get value() {
        collected.resolve();
        return completed;
      },
    });
    const retention = new RetainedConeRead({ open: () => Promise.resolve(custody), crypto: nodeCrypto, record: format });
    const wrapped = retention.execution({ request, grant, basis, execution: { ...source, readings: () => iterator } });
    let cancelled = false;
    const readings = wrapped.readings(() => cancelled);
    expect(await readings.next()).toEqual({ done: false, value: reading });
    const terminal = readings.next();
    await collected.promise;
    cancelled = true;
    expect(await terminal).toMatchObject({ done: true, value: { status: 'cancelled' } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
  } finally {
    await product.close();
  }
});

it.each(['first reading', 'binding hash', 'custody open', 'custody admission'])('starts no new custody work after cancellation during %s', async phase => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo' })));
  const basis = git(path, ['rev-parse', buildConeHeadRef(GRAPH)]);
  const product = await composed(path);
  try {
    const custody = await product.openCustody();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    async function barrier(stage: string) {
      if (phase === stage) {
        entered.resolve();
        await release.promise;
      }
    }
    const crypto = new NodeCryptoAdapter();
    const hash = crypto.hash.bind(crypto);
    vi.spyOn(crypto, 'hash').mockImplementationOnce(async (...args) => {
      await barrier('binding hash');
      return await hash(...args);
    });
    const openCustody = vi.fn(async () => {
      await barrier('custody open');
      return custody;
    });
    const admit = custody.begin.bind(custody);
    const begin = vi.spyOn(custody, 'begin').mockImplementation(async bindings => {
      await barrier('custody admission');
      return await admit(bindings);
    });
    const prepare = vi.spyOn(custody, 'prepare');
    const cancel = vi.spyOn(custody, 'cancel');
    const retention = new RetainedConeRead({ open: openCustody, crypto, record: format });
    const source = {
      ...execution(),
      async *readings() {
        await barrier('first reading');
        yield reading;
        return receipt.completed(1);
      },
    };
    const observation = new OpticObservation(retention.execution({ request, grant, basis, execution: source }));
    const next = observation[Symbol.asyncIterator]().next();
    await entered.promise;
    const cancellation = observation.cancel();
    release.resolve();
    expect(await next).toMatchObject({ done: true });
    expect(await cancellation).toMatchObject({ status: 'cancelled' });
    expect(openCustody).toHaveBeenCalledTimes(phase === 'custody open' || phase === 'custody admission' ? 1 : 0);
    expect(begin).toHaveBeenCalledTimes(phase === 'custody admission' ? 1 : 0);
    expect(prepare).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(phase === 'custody admission' ? 1 : 0);
  } finally {
    await product.close();
  }
});
