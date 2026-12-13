import { expect, it, vi } from 'vitest';
import { ObserverIdentity, OpticContentReading, Purpose, ReadBudget, WarpReadGrant } from '../../../../../index.ts';
import ContentQuestion from '../../../../../src/domain/api/ContentQuestion.ts';
import EdgeQuestion from '../../../../../src/domain/api/EdgeQuestion.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { CONTENT_PROPERTY_KEY } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const edge = { from: 'a', to: 'a', label: 'self' };
const observer = ObserverIdentity.of('person', 'reader');
const purpose = Purpose.of('attachments', 'display', 1);

function fixture(records = 8, bytes = 4096) {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [
    new NodeAdd('a', new Dot('alice', 1)), new EdgeAdd({ ...edge, dot: new Dot('alice', 2) }),
    new NodePropSet('a', CONTENT_PROPERTY_KEY, 'asset-node'),
    new EdgePropSet({ ...edge, key: CONTENT_PROPERTY_KEY, value: 'asset-edge' }),
  ]);
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const budget = ReadBudget.of({ records, bytes, work: 10 });
  const access = { authorizeRead: vi.fn(async () => new WarpReadGrant({ authority: 'metadata', budget })) };
  const executor = new ConeReadExecutor({ graph: 'graph', access, cone: async () => basis });
  async function read(owner: NodeQuestion | EdgeQuestion) {
    const observation = await executor.read({ observer, purpose, budget, question: new ContentQuestion(owner) });
    const readings: OpticContentReading[] = [];
    for await (const reading of observation) {
      if (!(reading instanceof OpticContentReading)) { throw new Error('expected a content reading'); }
      readings.push(reading);
    }
    return { readings, receipt: await observation.receipt };
  }
  return { read, feed };
}

it('projects legacy content without optional metadata and charges its bytes', async () => {
  const { read } = fixture();
  const result = await read(new NodeQuestion('a'));
  expect(result.readings).toMatchObject([{ attachment: { id: 'asset-node', mime: null, size: null } }]);
  expect(result.receipt).toMatchObject({ status: 'completed', records: 1, bytes: JSON.stringify({ id: 'asset-node', mime: null, size: null }).length });
  expect(() => result.readings[0]?.attachment?.open()).toThrow('Content streams are unavailable');
  expect((await read(new NodeQuestion('missing'))).readings).toMatchObject([{ attachment: null }]);
});

it('charges a self-loop once per distinct endpoint and reports concurrent attachments', async () => {
  const { read, feed } = fixture();
  feed.append('bob', [new EdgePropSet({ ...edge, key: CONTENT_PROPERTY_KEY, value: 'asset-bob' })]);
  const result = await read(new EdgeQuestion('a', 'a', 'self'));
  expect(result.receipt).toMatchObject({ status: 'completed', records: 2 });
  expect(result.readings[0]?.plurality).toMatchObject([{ kind: 'register', key: CONTENT_PROPERTY_KEY, siblings: [expect.anything()] }]);
});

it('emits no metadata when the record or value budget is too small', async () => {
  const withOneRecord = await fixture(1).read(new EdgeQuestion('a', 'a', 'self'));
  expect(withOneRecord).toMatchObject({ readings: [], receipt: { status: 'budget-exhausted', records: 0 } });
  const withOneByte = await fixture(8, 1).read(new NodeQuestion('a'));
  expect(withOneByte).toMatchObject({ readings: [], receipt: { status: 'budget-exhausted', records: 1 } });
});

it('charges both distinct endpoints and withholds content for a missing endpoint', async () => {
  const { read, feed } = fixture();
  const hidden = { from: 'a', to: 'missing', label: 'link' };
  feed.append('bob', [
    new EdgeAdd({ ...hidden, dot: new Dot('bob', 1) }),
    new EdgePropSet({ ...hidden, key: CONTENT_PROPERTY_KEY, value: 'asset-hidden' }),
  ]);
  const result = await read(new EdgeQuestion(hidden.from, hidden.to, hidden.label));
  expect(result.receipt).toMatchObject({ status: 'completed', records: 3 });
  expect(result.readings).toMatchObject([{ attachment: null }]);
});
