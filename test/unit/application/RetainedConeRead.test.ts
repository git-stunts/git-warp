import { afterEach, expect, it, vi } from 'vitest';
import { Coordinate, ObserverIdentity, OpticReading, Purpose, ReadBudget, WarpReadGrant } from '../../../index.ts';
import WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import { intent } from '../../../advanced.ts';
import { buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import EdgeSelection from '../../../src/domain/api/EdgeSelection.ts';
import NodeSelection from '../../../src/domain/api/NodeSelection.ts';
import { textDecode } from '../../../src/domain/utils/bytes.ts';
import RetainedConeRead from '../../../src/domain/services/read/RetainedConeRead.ts';
import ObservationReceipts from '../../../src/domain/services/read/ObservationReceipts.ts';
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
const basis = 'a'.repeat(40);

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

it('propagates a custody-open defect and delegates failure, cancellation and defect reporting', async () => {
  const defect = new Error('broken custody provider');
  const retention = new RetainedConeRead({ open: () => Promise.reject(defect), crypto: nodeCrypto, record: format });
  const reportDefect = vi.fn();
  const wrapped = retention.execution({ request, grant, basis, execution: { ...execution(), reportDefect } });
  await expect(wrapped.readings(() => false).next()).rejects.toBe(defect);
  wrapped.reportDefect?.(defect);
  expect(reportDefect).toHaveBeenCalledWith(defect);
  expect(wrapped.failed('observation-failed')).toMatchObject({ status: 'failed', cause: 'observation-failed' });
  expect(wrapped.cancelled()).toMatchObject({ status: 'cancelled' });
  const silent = retention.execution({ request, grant, basis, execution: execution() });
  expect(silent.reportDefect?.(defect)).toBeUndefined();
});

it.each(['before delivery', 'after delivery', 'completed'])('settles custody for a read ending %s', async phase => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo' })));
  const storedBasis = git(path, ['rev-parse', buildConeHeadRef(GRAPH)]);
  const product = await composed(path);
  try {
    const custody = await product.openCustody();
    const cancel = vi.spyOn(custody, 'cancel');
    const retention = new RetainedConeRead({ open: () => Promise.resolve(custody), crypto: nodeCrypto, record: format });
    const wrapped = retention.execution({ request, grant, basis: storedBasis, execution: execution() });
    let cancelled = phase === 'before delivery';
    const iterator = wrapped.readings(() => cancelled);
    if (!cancelled) {
      expect(await iterator.next()).toEqual({ done: false, value: reading });
      cancelled = phase === 'after delivery';
    }
    const terminal = await iterator.next();
    if (phase === 'completed') {
      expect(terminal).toMatchObject({ done: true, value: { status: 'completed', coordinate: expect.any(Coordinate) } });
      expect(cancel).not.toHaveBeenCalled();
    } else {
      expect(terminal).toMatchObject({ done: true, value: { status: 'cancelled' } });
      expect(cancel).toHaveBeenCalledTimes(phase === 'before delivery' ? 0 : 1);
    }
  } finally {
    await product.close();
  }
});

it('propagates incomplete receipts without opening custody', async () => {
  const open = vi.fn(() => Promise.reject(new Error('unnecessary custody open')));
  const retention = new RetainedConeRead({ open, crypto: nodeCrypto, record: format });
  const exhausted = receipt.exhausted(0);
  const wrapped = retention.execution({ request, grant, basis, execution: {
    ...execution(),
    // An already exhausted read terminates without emitting a value.
    // eslint-disable-next-line require-yield
    async *readings() { return await Promise.resolve(exhausted); },
  } });
  expect(await wrapped.readings(() => false).next()).toEqual({ done: true, value: exhausted });
  expect(open).not.toHaveBeenCalled();
});

it('retains the selection of a node selection, and leaves the evidence of another question unchanged (#816 S4)', async () => {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'todo' })));
  const storedBasis = git(path, ['rev-parse', buildConeHeadRef(GRAPH)]);
  const product = await composed(path);
  try {
    const custody = await product.openCustody();
    const settle = vi.spyOn(custody, 'settle');
    const retention = new RetainedConeRead({ open: () => Promise.resolve(custody), crypto: nodeCrypto, record: format });
    const evidence = async (asked: WarpReadRequest): Promise<string> => {
      const iterator = retention.execution({ request: asked, grant, basis: storedBasis, execution: execution() }).readings(() => false);
      await iterator.next();
      expect(await iterator.next()).toMatchObject({ value: { status: 'completed' } });
      return textDecode(settle.mock.lastCall?.[1].core.outcome() ?? new Uint8Array());
    };
    const selection = NodeSelection.of({ properties: ['title', 'owner'], content: true });
    const { graph, observer, purpose } = request;
    const selecting = new WarpReadRequest({ graph, observer, purpose, question: 'node.selection/v1', subject: null, key: null, selection, budget: null, retention: 'coordinate' });
    expect(await evidence(selecting)).toContain('"selection":{"content":true,"properties":["owner","title"]}');
    const edges = new WarpReadRequest({ ...selecting, question: 'edge.selection/v1', selection: EdgeSelection.of({ label: 'links' }) });
    expect(await evidence(edges)).toContain('"selection":{"content":false,"label":"links","properties":[]}');
    expect(await evidence(request)).not.toContain('selection');
  } finally {
    await product.close();
  }
});
