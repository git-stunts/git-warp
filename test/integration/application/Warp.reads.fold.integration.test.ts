import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import {
  CompletedObservationReceipt,
  type Intent,
  ObserverIdentity,
  Optic,
  type OpticAnswer,
  type OpticReceipt,
  Purpose,
  ReadBudget,
  RefusedObservationReceipt,
  StructuralObserver,
  WarpAccessDenied,
  type WitnessTrace,
} from '../../../index.ts';
import type Warp from '../../../src/application/Warp.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { textDecode } from '../../../src/domain/utils/bytes.ts';
import { valueByteLength } from '../../../src/domain/services/read/ReadingByteSize.ts';
import { createManyObserver, intent, reading } from '../../../advanced.ts';
import { composed, disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

const READER = ObserverIdentity.of('person', 'reader');
const RESTRICTED_FOLD = 'access-denied: restricted structural folds are unavailable';

type TraceSnapshot = {
  readonly trace: WitnessTrace;
  readonly propertyKeys: readonly string[];
};

type ObservedRun = {
  readonly readings: readonly OpticAnswer[];
  readonly status: OpticReceipt['status'];
  readonly records: number;
  readonly bytes: number;
  readonly cause: string | null;
  readonly core: string | null;
};

async function resolveCore(path: string, receipt: OpticReceipt): Promise<string | null> {
  if (!(receipt instanceof CompletedObservationReceipt) || receipt.coordinate === null) { return null; }
  const reopened = await composed(path);
  try {
    const coordinate = ObservationCoordinate.parse(receipt.coordinate.toString());
    assert(coordinate !== null, 'Retained coordinate must parse');
    const original = await (await reopened.openCustody()).resolve(coordinate);
    assert(original instanceof ResolvedObservation, 'Retained coordinate must resolve');
    return textDecode(original.core());
  } finally {
    await reopened.close();
  }
}

async function collectObservation(path: string, observation: Awaited<ReturnType<ReturnType<typeof Optic>['read']>>): Promise<ObservedRun> {
  const readings = await Array.fromAsync(observation);
  const receipt = await observation.receipt;
  const cause = receipt instanceof RefusedObservationReceipt ? receipt.cause : null;
  const core = await resolveCore(path, receipt);
  return { readings, status: receipt.status, records: receipt.records, bytes: receipt.bytes, cause, core };
}

function hiddenTopologyIntents(hiddenCount: number): Intent[] {
  const ops: Intent[] = [];
  for (let index = 0; index < hiddenCount; index++) {
    const subject = `private:${String(index).padStart(3, '0')}`;
    ops.push(intent.node.add({ subject }));
    if (index > 0) {
      ops.push(intent.edge.add({ from: `private:${String(index - 1).padStart(3, '0')}`, to: subject, label: 'secret-link' }));
    }
  }
  return ops;
}

async function seedPropertyPair(perturbed: boolean): Promise<{ readonly path: string; readonly warp: Warp }> {
  const path = await repository();
  const warp = await open(path);
  const alice = warp.as('alice');
  if (!perturbed) {
    retained(await alice.execute([
      intent.entity.add({ subject: 'task:a', properties: { title: 'Alpha', tag: 'p1' } }),
      intent.entity.add({ subject: 'task:b', properties: { title: 'Beta', tag: 'p2' } }),
      intent.edge.add({ from: 'task:a', to: 'task:b', label: 'link' }),
    ]));
    return { path, warp };
  }
  retained(await alice.execute([
    intent.entity.add({ subject: 'task:a', properties: { secret: 's'.repeat(8192), tag: 'p1', title: 'Alpha', hiddenZ: 'z'.repeat(4096) } }),
    intent.entity.add({ subject: 'task:b', properties: { hiddenNote: 'y'.repeat(8192), tag: 'p2', title: 'Beta' } }),
    intent.edge.add({ from: 'task:a', to: 'task:b', label: 'link' }),
  ]));
  retained(await warp.as('bob').execute(intent.property.set({ subject: 'task:a', key: 'secret', value: 'bob-race' })));
  return { path, warp };
}

async function seedSequenceGraph(hiddenCount: number): Promise<{ readonly path: string; readonly warp: Warp }> {
  const path = await repository();
  const warp = await open(path);
  const alice = warp.as('alice');
  const siblingNoise = hiddenCount > 0 ? { hiddenBlob: 'h'.repeat(8192) } : {};
  retained(await alice.execute([
    intent.entity.add({ subject: 'user:a', properties: { role: 'editor', ...siblingNoise } }),
    intent.entity.add({ subject: 'user:b', properties: { role: 'viewer', ...siblingNoise } }),
    ...hiddenTopologyIntents(hiddenCount),
  ]));
  if (hiddenCount > 0) {
    retained(await warp.as('bob').execute(intent.property.set({ subject: 'user:a', key: 'hiddenBlob', value: 'bob-sibling' })));
  }
  return { path, warp };
}

it('folds node and edge traces as pulled and stops before exceeding the read budget', async () => {
  const access = new TestAccess();
  const authorize = vi.spyOn(access, 'authorizeRead');
  const warp = await open(await repository(), {}, access);
  const subjects = ['task:a', 'task:b', 'task:c', 'task:d'];
  retained(await warp.as('alice').execute([
    ...subjects.map(subject => intent.node.add({ subject })),
    intent.edge.add({ from: 'task:a', to: 'task:b', label: 'link' }),
  ]));
  const step = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'tasks.count', version: 1, purpose: Purpose.of('tasks', 'count', 1),
    match: '*', expose: [], distinctions: [],
    initial: () => 0, update: step, emit: count => count,
  });
  const query = Optic(warp.forObserver(READER)).witness(observer);
  const observation = await query.read();
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
    witnessScope: 'fold', projection: expect.objectContaining({ match: '*', expose: [] }),
  }));
  const iterator = observation[Symbol.asyncIterator]();
  expect(step).not.toHaveBeenCalled();
  expect(await iterator.next()).toMatchObject({ done: false, value: { value: 1 } });
  expect(step).toHaveBeenCalledTimes(1);
  for (let count = 2; count <= 5; count++) {
    expect(await iterator.next()).toMatchObject({ done: false, value: { value: count } });
  }
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(await observation.receipt).toMatchObject({ status: 'completed' });
  step.mockClear();
  const limited = await query.withBudget(ReadBudget.of({ records: 5, bytes: 256, work: 5 })).read();
  expect(await limited.receipt).toMatchObject({ status: 'budget-exhausted' });
  expect(step.mock.calls.length).toBeLessThan(5);
});

it('authorizes the projection before folding and only passes redacted properties to callbacks', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute(intent.entity.add({
    subject: 'task:one', properties: { title: 'public', secret: 'private', extra: 'unselected' },
  })));
  const authorize = access.authorizeRead.bind(access);
  using policy = vi.spyOn(access, 'authorizeRead').mockImplementation(async request => {
    return request.projection?.redact?.includes('secret') ? authorize(request) : new WarpAccessDenied('projection denied');
  });
  using scan = vi.spyOn(ConeReader.prototype, 'walkFamily');
  const initial = vi.fn(() => 0);
  const update = vi.fn((count: number, _trace: WitnessTrace) => count + 1);
  const emit = vi.fn((count: number) => count);
  const fields = {
    id: 'tasks.describe', version: 1, purpose: Purpose.of('tasks', 'display', 1),
    match: '*', expose: ['title', 'secret'], distinctions: ['title', 'secret', 'extra'], initial, update, emit,
  };
  const optic = Optic(warp.forObserver(READER));
  const denied = await optic.witness(StructuralObserver.fold(fields)).read();
  expect(await denied.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
  expect(scan).not.toHaveBeenCalled();
  expect(initial).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  const allowed = await optic.witness(StructuralObserver.fold({ ...fields, redact: ['secret'] })).read();
  expect(await allowed.receipt).toMatchObject({ status: 'completed' });
  expect(policy).toHaveBeenCalledTimes(2);
  expect(update.mock.calls).toEqual([[0, {
    kind: 'node', subject: 'task:one', properties: { title: 'public' }, distinctions: ['title'],
  }]]);
  expect(emit.mock.calls).toEqual([[1]]);
});

it('stops the family walk at the work limit when plenty of records and bytes are available', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'task' })));
  const update = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'tasks.work', version: 1, purpose: Purpose.of('tasks', 'count', 1),
    match: '*', distinctions: [], initial: () => 0, update, emit: count => count,
  });
  const query = Optic(warp.forObserver(READER)).witness(observer);
  const limited = await query.withBudget(ReadBudget.of({ work: 1, bytes: 4096, records: 64 })).read();
  expect(await limited.receipt).toMatchObject({ status: 'budget-exhausted', records: 1, bytes: 0 });
  expect(update).not.toHaveBeenCalled();
});

it('skips the edge callback when cancellation wins during endpoint lookup', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }),
    intent.edge.add({ from: 'a', to: 'b', label: 'link' }),
  ]));
  const update = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'graph.count', version: 1, purpose: Purpose.of('graph', 'count', 1),
    match: '*', distinctions: [], initial: () => 0, update, emit: count => count,
  });
  const query = Optic(warp.forObserver(READER)).witness(observer);
  const observation = await query.read();
  const iterator = observation[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ value: { value: 1 } });
  expect(await iterator.next()).toMatchObject({ value: { value: 2 } });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const records = ConeReader.prototype.records;
  using endpoints = vi.spyOn(ConeReader.prototype, 'records').mockImplementation(async function (this: ConeReader, root, keys) {
    entered.resolve();
    await release.promise;
    return records.call(this, root, keys);
  });
  const pending = iterator.next();
  await entered.promise;
  const stopping = observation.cancel();
  release.resolve();
  expect(await pending).toMatchObject({ done: true });
  expect(await stopping).toMatchObject({ status: 'cancelled', bytes: 2 });
  expect(endpoints).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledTimes(2);
});

describe('Paired-graph witness noninterference (#1442 Option B)', () => {
  it('refuses structurally restricted folds identically across hidden nodes and trie splits', async () => {
    using scan = vi.spyOn(ConeReader.prototype, 'walkFamily');
    const graphs = await Promise.all([0, 1, 35].map(async hiddenCount => {
      const path = await repository();
      const warp = await open(path);
      retained(await warp.as('alice').execute([
        intent.node.add({ subject: 'task:a' }),
        ...hiddenTopologyIntents(hiddenCount),
      ]));
      return { path, warp };
    }));
    const callbacks: WitnessTrace[] = [];
    const restricted = StructuralObserver.fold({
      id: 'tasks.only', version: 1, purpose: Purpose.of('tasks', 'count', 1),
      match: 'task:*', expose: [], distinctions: [],
      initial: () => 0,
      update: (count: number, trace: WitnessTrace) => { callbacks.push(trace); return count + 1; },
      emit: count => count,
    });
    for (const limit of [1, 2, 10, 100]) {
      const budget = ReadBudget.of({ records: limit, bytes: 4096, work: limit });
      const results = await Promise.all(graphs.map(async ({ path, warp }) => {
        const obs = await Optic(warp.forObserver(READER)).witness(restricted).withBudget(budget).withCoordinate().read();
        return await collectObservation(path, obs);
      }));
      const expected: ObservedRun = {
        readings: [], status: 'refused', records: 0, bytes: 0, cause: RESTRICTED_FOLD, core: null,
      };
      for (const result of results) { expect(result).toEqual(expected); }
    }
    expect(callbacks).toEqual([]);
    expect(scan).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'expose', restriction: { expose: ['title', 'tag'] as readonly string[] } },
    { mode: 'redact', restriction: { redact: ['secret', 'hiddenZ', 'hiddenNote'] as readonly string[] } },
  ])('keeps unrestricted match: * with $mode-only restrictions invariant across hidden properties and budgets', async ({ restriction }) => {
    const baseline = await seedPropertyPair(false);
    const perturbed = await seedPropertyPair(true);
    const run = async (target: { readonly path: string; readonly warp: Warp }, budget: ReadBudget) => {
      const seen: TraceSnapshot[] = [];
      const witness = StructuralObserver.fold({
        id: 'tasks.props', version: 1, purpose: Purpose.of('tasks', 'display', 1),
        match: '*', ...restriction, distinctions: ['title', 'secret', 'tag'],
        initial: () => 0,
        update: (count: number, trace: WitnessTrace) => {
          seen.push({ trace, propertyKeys: Object.keys(trace.properties) });
          return count + 1;
        },
        emit: count => ({ seen: count }),
      });
      const obs = await Optic(target.warp.forObserver(READER)).witness(witness).withBudget(budget).withCoordinate().read();
      return { ...(await collectObservation(target.path, obs)), seen };
    };
    const ample = await run(baseline, ReadBudget.of({ records: 128, bytes: 65536, work: 128 }));
    expect(ample.status).toBe('completed');
    expect(ample.core).not.toBeNull();
    const recordThreshold = ample.records;
    const inputBytes = ample.seen.reduce((sum, item) => sum + valueByteLength(item.trace), 0);
    const byteThreshold = Math.max(ample.bytes, inputBytes);
    const budgets = [
      ReadBudget.of({ records: recordThreshold - 1, bytes: 65536, work: recordThreshold - 1 }),
      ReadBudget.of({ records: recordThreshold, bytes: 65536, work: recordThreshold }),
      ReadBudget.of({ records: recordThreshold + 1, bytes: 65536, work: recordThreshold + 1 }),
      ReadBudget.of({ records: 128, bytes: Math.max(1, ample.bytes - 1), work: 128 }),
      ReadBudget.of({ records: 128, bytes: ample.bytes, work: 128 }),
      ReadBudget.of({ records: 128, bytes: byteThreshold - 1, work: 128 }),
      ReadBudget.of({ records: 128, bytes: byteThreshold, work: 128 }),
      ReadBudget.of({ records: 128, bytes: byteThreshold + 1, work: 128 }),
    ];
    for (const budget of budgets) {
      const left = await run(baseline, budget);
      const right = await run(perturbed, budget);
      expect(right).toEqual(left);
    }
    const belowRecord = await run(baseline, ReadBudget.of({ records: recordThreshold - 1, bytes: 65536, work: recordThreshold - 1 }));
    const atRecord = await run(baseline, ReadBudget.of({ records: recordThreshold, bytes: 65536, work: recordThreshold }));
    const belowByte = await run(baseline, ReadBudget.of({ records: 128, bytes: byteThreshold - 1, work: 128 }));
    const atByte = await run(baseline, ReadBudget.of({ records: 128, bytes: byteThreshold, work: 128 }));
    expect(belowRecord.status).toBe('budget-exhausted');
    expect(atRecord.status).toBe('completed');
    expect(belowByte.status).toBe('budget-exhausted');
    expect(atByte.status).toBe('completed');
  });

  it('keeps witnessScope: sequence invariant across hidden nodes, trie splits, edges, and sibling properties', async () => {
    const graphs = await Promise.all([0, 1, 35].map(seedSequenceGraph));
    const run = async (target: { readonly path: string; readonly warp: Warp }, budget: ReadBudget) => {
      const decoded: (string | number | boolean | null)[] = [];
      const plan = createManyObserver(
        { id: 'users.roles', version: 1, purpose: Purpose.of('users', 'display', 1) },
        () => [reading.property({ subject: 'user:a', key: 'role' }), reading.property({ subject: 'user:b', key: 'role' })],
        value => {
          const text = typeof value === 'string' ? value : null;
          decoded.push(text);
          return text;
        },
      );
      const obs = await Optic(target.warp.forObserver(READER)).witness(plan).withBudget(budget).withCoordinate().read();
      return { ...(await collectObservation(target.path, obs)), decoded };
    };
    const ample = await run(graphs[0]!, ReadBudget.of({ records: 64, bytes: 4096, work: 64 }));
    expect(ample.status).toBe('completed');
    expect(ample.core).not.toBeNull();
    const recordComplete = ample.records + 1;
    const byteThreshold = ample.bytes;
    const budgets = [
      ReadBudget.of({ records: recordComplete - 1, bytes: 4096, work: recordComplete - 1 }),
      ReadBudget.of({ records: recordComplete, bytes: 4096, work: recordComplete }),
      ReadBudget.of({ records: recordComplete + 1, bytes: 4096, work: recordComplete + 1 }),
      ReadBudget.of({ records: 64, bytes: Math.max(1, byteThreshold - 1), work: 64 }),
      ReadBudget.of({ records: 64, bytes: byteThreshold, work: 64 }),
      ReadBudget.of({ records: 64, bytes: byteThreshold + 1, work: 64 }),
    ];
    for (const budget of budgets) {
      const baseline = await run(graphs[0]!, budget);
      for (const perturbed of graphs.slice(1)) {
        expect(await run(perturbed, budget)).toEqual(baseline);
      }
    }
    const belowRec = await run(graphs[0]!, ReadBudget.of({ records: recordComplete - 1, bytes: 4096, work: recordComplete - 1 }));
    const atRec = await run(graphs[0]!, ReadBudget.of({ records: recordComplete, bytes: 4096, work: recordComplete }));
    const belowByte = await run(graphs[0]!, ReadBudget.of({ records: 64, bytes: Math.max(1, byteThreshold - 1), work: 64 }));
    const atByte = await run(graphs[0]!, ReadBudget.of({ records: 64, bytes: byteThreshold, work: 64 }));
    expect(belowRec.status).toBe('budget-exhausted');
    expect(atRec.status).toBe('completed');
    expect(belowByte.status).toBe('budget-exhausted');
    expect(atByte.status).toBe('completed');
  });
});
