import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import EdgeQuestion from '../../../../../src/domain/api/EdgeQuestion.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type { OpticAnswer } from '../../../../../src/domain/api/OpticAnswer.ts';
import OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1052, decision D1: an edge question names `edge(from, to, label)` and answers presence plus plurality. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('todos', 'display', 1);

class RecordingAccess extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  readonly #records: number;

  constructor(records = 16) {
    super();
    this.#records = records;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant> {
    this.asked.push(request);
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: this.#records, bytes: 4096, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

function executorOver(feed: MemoryConeFeed, access: WarpAccessPort = new RecordingAccess()): ConeReadExecutor {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const ready = basis.advance().then(() => basis);
  return new ConeReadExecutor({ graph: 'graph', access, cone: async () => await ready });
}

async function read(executor: ConeReadExecutor, question: EdgeQuestion): Promise<{ readonly readings: OpticAnswer[]; readonly receipt: OpticReceipt }> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question });
  const readings: OpticAnswer[] = [];
  for await (const reading of observation) {
    readings.push(reading);
  }
  return { readings, receipt: await observation.receipt };
}

/** Alice adds `task` and `ada`, then the edge `task -assignedTo-> ada`. */
function assigned(): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [
    new NodeAdd('task', new Dot('alice', 1)),
    new NodeAdd('ada', new Dot('alice', 2)),
    new EdgeAdd({ from: 'task', to: 'ada', label: 'assignedTo', dot: new Dot('alice', 3) }),
  ]);
  return feed;
}

describe('ConeReadExecutor answers edge questions', () => {
  it('answers a present edge with one OpticEdgeReading and a completed receipt', async () => {
    const { readings, receipt } = await read(executorOver(assigned()), new EdgeQuestion('task', 'ada', 'assignedTo'));

    expect(readings).toEqual([new OpticEdgeReading({ from: 'task', to: 'ada', label: 'assignedTo', present: true })]);
    expect(receipt).toBeInstanceOf(CompletedObservationReceipt);
    expect(receipt).toMatchObject({ question: 'edge.presence/v1', records: 3 });
  });

  it('answers absence for an edge never written, another label, and a reversed edge', async () => {
    const executor = executorOver(assigned());
    for (const question of [new EdgeQuestion('task', 'bob', 'assignedTo'), new EdgeQuestion('task', 'ada', 'reviewedBy'), new EdgeQuestion('ada', 'task', 'assignedTo')]) {
      const { readings, receipt } = await read(executor, question);
      expect(readings).toEqual([new OpticEdgeReading({ from: question.from, to: question.to, label: question.label, present: false })]);
      expect(receipt).toBeInstanceOf(CompletedObservationReceipt);
    }
  });

  it('answers absence for a removed edge and for an edge whose endpoint was removed', async () => {
    const removedEdge = assigned();
    removedEdge.append('alice', [new EdgeRemove({ from: 'task', to: 'ada', label: 'assignedTo', observedDots: ['alice:3'] })]);
    const removedEndpoint = assigned();
    removedEndpoint.append('alice', [new NodeRemove('ada', ['alice:2'])]);

    expect((await read(executorOver(removedEdge), new EdgeQuestion('task', 'ada', 'assignedTo'))).readings).toMatchObject([{ present: false }]);
    expect((await read(executorOver(removedEndpoint), new EdgeQuestion('task', 'ada', 'assignedTo'))).readings).toMatchObject([{ present: false }]);
  });

  it('reports LifecyclePlurality when a remove of the edge raced a concurrent add', async () => {
    const feed = assigned();
    feed.append('alice', [new EdgeRemove({ from: 'task', to: 'ada', label: 'assignedTo', observedDots: ['alice:3'] })]);
    feed.append('bob', [new EdgeAdd({ from: 'task', to: 'ada', label: 'assignedTo', dot: new Dot('bob', 1) })]);

    const { readings } = await read(executorOver(feed), new EdgeQuestion('task', 'ada', 'assignedTo'));

    expect(readings).toEqual([new OpticEdgeReading({
      from: 'task', to: 'ada', label: 'assignedTo', present: true,
      plurality: [new LifecyclePlurality({ element: { kind: 'edge', from: 'task', to: 'ada', label: 'assignedTo' }, removedBy: ['alice'], editedBy: ['bob'], overflow: 0, causality: 'underdetermined' })],
    })]);
  });

  it('asks the access port about the edge triple, with no subject', async () => {
    const access = new RecordingAccess();
    await read(executorOver(assigned(), access), new EdgeQuestion('task', 'ada', 'assignedTo'));

    expect(access.asked).toHaveLength(1);
    expect(access.asked[0]).toMatchObject({ question: 'edge.presence/v1', subject: null, key: null, edge: { from: 'task', to: 'ada', label: 'assignedTo' } });
  });

  it('reads two records for a self-loop and charges them to the record budget', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('n', new Dot('alice', 1)), new EdgeAdd({ from: 'n', to: 'n', label: 'self', dot: new Dot('alice', 2) })]);

    const loop = await read(executorOver(feed), new EdgeQuestion('n', 'n', 'self'));
    const tight = await read(executorOver(assigned(), new RecordingAccess(2)), new EdgeQuestion('task', 'ada', 'assignedTo'));

    expect(loop.readings).toMatchObject([{ present: true }]);
    expect(loop.receipt).toMatchObject({ records: 2 });
    expect(tight.readings).toEqual([]);
    expect(tight.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(tight.receipt.records).toBe(0);
  });
});
