import { describe, expect, it, vi } from 'vitest';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type { OpticAnswer } from '../../../../../src/domain/api/OpticAnswer.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RefusedObservationReceipt from '../../../../../src/domain/api/RefusedObservationReceipt.ts';
import StructuralObserver, { type WitnessTrace } from '../../../../../src/domain/api/StructuralObserver.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import type { OpticValue } from '../../../../../src/domain/api/OpticValue.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import ObservationReceipts from '../../../../../src/domain/services/read/ObservationReceipts.ts';
import { valueByteLength } from '../../../../../src/domain/services/read/ReadingByteSize.ts';
import RetainedConeRead from '../../../../../src/domain/services/read/RetainedConeRead.ts';
import StructuralFoldExecution from '../../../../../src/domain/services/read/StructuralFoldExecution.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'count', 1);
const RESTRICTED_FOLD = 'access-denied: restricted structural folds are unavailable';

function makeAccess(decision: WarpReadGrant | WarpAccessDenied) {
  return { authorizeRead: vi.fn((_request: WarpReadRequest) => Promise.resolve(decision)) };
}

function makeFold(match: string | readonly string[], hooks?: {
  readonly initial?: () => number;
  readonly update?: (count: number, trace: WitnessTrace) => number;
  readonly emit?: (count: number) => number;
}) {
  return StructuralObserver.fold({
    id: 'tasks.count', version: 1, purpose: PURPOSE, match, expose: [], distinctions: [],
    initial: hooks?.initial ?? (() => 0),
    update: hooks?.update ?? ((count: number) => count + 1),
    emit: hooks?.emit ?? ((count: number) => count),
  });
}

describe('ConeReadExecutor structural fold access policy', () => {
  it.each([
    { label: 'prefix glob', match: 'task:*' },
    { label: 'multi-pattern restricted list', match: ['task:*', 'note:*'] as readonly string[] },
    { label: 'exact subject', match: 'task:a' },
    { label: 'double wildcard', match: '**' },
  ])('refuses $label folds before opening storage, custody, or fold callbacks', async ({ match }) => {
    const grant = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 64, bytes: 4096, work: 64 }) });
    const access = makeAccess(grant);
    const cone = vi.fn(() => Promise.reject(new Error('cone must stay closed')));
    const openCustody = vi.fn(() => Promise.reject(new Error('custody must stay closed')));
    const retention = new RetainedConeRead({
      open: openCustody,
      crypto: new NodeCryptoAdapter(),
      record: { encode: () => new Uint8Array(), dependencies: () => [] },
    });
    const executor = new ConeReadExecutor({ graph: 'graph', access, cone, retention });
    const initial = vi.fn(() => 0);
    const update = vi.fn((count: number) => count + 1);
    const emit = vi.fn((count: number) => count);
    const question = makeFold(match, { initial, update, emit });

    for (const retentionMode of [undefined, 'coordinate'] as const) {
      const observation = await executor.read({
        observer: OBSERVER, purpose: PURPOSE, budget: null, question,
        ...(retentionMode === undefined ? {} : { retention: retentionMode }),
      });
      const answers: OpticAnswer[] = [];
      for await (const answer of observation) { answers.push(answer); }
      const receipt = await observation.receipt;
      expect(answers).toEqual([]);
      expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
      expect(receipt).toMatchObject({ status: 'refused', cause: RESTRICTED_FOLD, records: 0, bytes: 0 });
    }
    expect(access.authorizeRead).toHaveBeenCalledTimes(2);
    expect(cone).not.toHaveBeenCalled();
    expect(openCustody).not.toHaveBeenCalled();
    expect(initial).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('preserves a custom WarpAccessDenied cause for a restricted structural fold', async () => {
    const access = makeAccess(new WarpAccessDenied('custom fold denial'));
    const cone = vi.fn(() => Promise.reject(new Error('cone must stay closed')));
    const executor = new ConeReadExecutor({ graph: 'graph', access, cone });
    const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: makeFold('task:*') });
    expect(await observation.receipt).toMatchObject({
      status: 'refused', cause: 'access-denied: custom fold denial', records: 0, bytes: 0,
    });
    expect(cone).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'single wildcard', match: '*' },
    { label: 'pattern list containing wildcard', match: ['task:*', '*'] as readonly string[] },
  ])('admits unrestricted structural folds for $label', async ({ match }) => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1)), new NodeAdd('other', new Dot('alice', 2))]);
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const grant = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 64, bytes: 4096, work: 64 }) });
    const executor = new ConeReadExecutor({ graph: 'graph', access: makeAccess(grant), cone: () => Promise.resolve(basis) });
    const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: makeFold(match) });
    const answers: OpticAnswer[] = [];
    for await (const answer of observation) { answers.push(answer); }
    expect(answers).toMatchObject([{ value: 1 }, { value: 2 }]);
    expect(await observation.receipt).toMatchObject({ status: 'completed' });
  });

  it.each([
    { mode: 'expose', restriction: { expose: ['color', 'weight'] as readonly string[] } },
    { mode: 'redact', restriction: { redact: ['secretEdge'] as readonly string[] } },
  ])('keeps unrestricted match: * $mode-only edge folds invariant across hidden edge properties and byte thresholds', async ({ restriction }) => {
    const build = (perturbed: boolean) => {
      const store = new InMemoryConeRecordStore();
      const feed = new MemoryConeFeed('graph');
      feed.append('alice', [
        new NodeAdd('task:a', new Dot('alice', 1)),
        new NodeAdd('task:b', new Dot('alice', 2)),
        new EdgeAdd({ from: 'task:a', to: 'task:b', label: 'link', dot: new Dot('alice', 3) }),
        ...(perturbed
          ? [
            new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'link', key: 'secretEdge', value: 'e'.repeat(8192) }),
            new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'link', key: 'weight', value: 7 }),
            new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'link', key: 'color', value: 'blue' }),
          ]
          : [
            new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'link', key: 'color', value: 'blue' }),
            new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'link', key: 'weight', value: 7 }),
          ]),
      ]);
      return ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    };
    const baseline = build(false);
    const perturbed = build(true);
    const run = async (cone: ConeLaneBasis, bytes: number) => {
      const seen: { readonly trace: WitnessTrace; readonly keys: readonly string[] }[] = [];
      const grant = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 64, bytes, work: 64 }) });
      const executor = new ConeReadExecutor({ graph: 'graph', access: makeAccess(grant), cone: () => Promise.resolve(cone) });
      const question = StructuralObserver.fold({
        id: 'edges.props', version: 1, purpose: PURPOSE, match: '*', ...restriction, distinctions: ['color', 'secretEdge'],
        initial: () => 0,
        update: (count: number, trace: WitnessTrace) => {
          seen.push({ trace, keys: Object.keys(trace.properties) });
          return count + 1;
        },
        emit: count => count,
      });
      const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question });
      const readings: OpticAnswer[] = [];
      for await (const answer of observation) { readings.push(answer); }
      const receipt = await observation.receipt;
      return { readings, status: receipt.status, records: receipt.records, bytes: receipt.bytes, seen };
    };
    const ample = await run(baseline, 65536);
    expect(ample.status).toBe('completed');
    const byteThreshold = Math.max(ample.bytes, ample.seen.reduce((sum, item) => sum + valueByteLength(item.trace), 0));
    for (const bytes of [byteThreshold - 1, byteThreshold, byteThreshold + 1]) {
      expect(await run(perturbed, bytes)).toEqual(await run(baseline, bytes));
    }
    expect((await run(baseline, byteThreshold - 1)).status).toBe('budget-exhausted');
    expect((await run(baseline, byteThreshold)).status).toBe('completed');
  });
});

describe('StructuralFoldExecution direct matching and cancellation', () => {
  it('filters non-matching nodes and edges when executed directly with a narrower plan', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [
      new NodeAdd('task:a', new Dot('alice', 1)),
      new NodeAdd('task:b', new Dot('alice', 2)),
      new NodeAdd('private', new Dot('alice', 3)),
      new NodeAdd('task:deleted', new Dot('alice', 4)),
      new NodeRemove('task:deleted', [Dot.encode(new Dot('alice', 4))]),
      new EdgeAdd({ from: 'task:a', to: 'task:b', label: 'visible', dot: new Dot('alice', 5) }),
      new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'visible', key: 'color', value: 'blue' }),
      new EdgeAdd({ from: 'task:a', to: 'private', label: 'hidden', dot: new Dot('alice', 6) }),
    ]);
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const basis = await cone.advance();
    if (!('root' in basis)) { throw new Error('expected cone basis'); }
    const question = StructuralObserver.fold({
      id: 'tasks.filter', version: 1, purpose: PURPOSE, match: 'task:*', expose: ['color'], distinctions: [],
      initial: () => '',
      update: (_prev: string, trace: WitnessTrace) => trace.kind === 'edge' ? `${trace.label}:${String(trace.properties['color'])}` : trace.subject,
      emit: value => value,
    });
    const budget = ReadBudget.of({ records: 64, bytes: 4096, work: 64 });
    const request = new WarpReadRequest({
      graph: 'graph', observer: OBSERVER, purpose: PURPOSE, question: question.name,
      subject: null, key: null, budget: null, witnessScope: 'fold', projection: question.plan,
    });
    const execution = new StructuralFoldExecution({
      reportDefect: () => undefined, question, cone, basis, receipt: new ObservationReceipts(request), budget,
    });
    const iter = execution.readings(() => false);
    const values: OpticValue[] = [];
    for (;;) {
      const next = await iter.next();
      if (next.done === true) {
        expect(next.value).toMatchObject({ status: 'completed' });
        break;
      }
      values.push(next.value.value);
    }
    expect(values).toEqual(expect.arrayContaining(['task:a', 'task:b', 'visible:blue']));
    expect(values).toHaveLength(3);
  });

  it('returns cancelled instead of budget-exhausted when cancelled during walkFamily charging', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1)), new NodeAdd('task:b', new Dot('alice', 2))]);
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const basis = await cone.advance();
    if (!('root' in basis)) { throw new Error('expected cone basis'); }
    const question = makeFold('*');
    const budget = ReadBudget.of({ records: 64, bytes: 4096, work: 64 });
    const request = new WarpReadRequest({
      graph: 'graph', observer: OBSERVER, purpose: PURPOSE, question: question.name,
      subject: null, key: null, budget: null, witnessScope: 'fold', projection: question.plan,
    });
    const execution = new StructuralFoldExecution({
      reportDefect: () => undefined, question, cone, basis, receipt: new ObservationReceipts(request), budget,
    });
    let isCancelled = false;
    const originalWalk = cone.reader.walkFamily.bind(cone.reader);
    vi.spyOn(cone.reader, 'walkFamily').mockImplementationOnce((root, family, charge) => {
      return originalWalk(root, family, () => {
        isCancelled = true;
        return charge();
      });
    });
    const iter = execution.readings(() => isCancelled);
    const first = await iter.next();
    expect(first.done).toBe(true);
    expect(first.value).toMatchObject({ status: 'cancelled', records: 0, bytes: 0 });
  });
});
