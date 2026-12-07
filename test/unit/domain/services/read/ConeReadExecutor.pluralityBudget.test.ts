import { describe, expect, it } from 'vitest';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RegisterPlurality from '../../../../../src/domain/api/RegisterPlurality.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1052, PR #1273 review (Baker Street F-1, F-2): a reading's plurality counts against the
 * granted bytes, and a register plurality never names a winner that the node's latest clear
 * made stale.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('todos', 'display', 1);
const QUESTION = new NodePropertyQuestion('todo', 'title');

class Access extends WarpAccessPort {
  readonly #bytes: number;

  constructor(bytes: number) {
    super();
    this.#bytes = bytes;
  }

  override authorizeRead(): Promise<WarpReadGrant> {
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: this.#bytes, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

async function read(feed: MemoryConeFeed, bytes: number): Promise<{ readonly readings: OpticReading[]; readonly receipt: OpticReceipt }> {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  await basis.advance();
  const executor = new ConeReadExecutor({ graph: 'graph', access: new Access(bytes), cone: async () => await Promise.resolve(basis) });
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: QUESTION });
  const readings: OpticReading[] = [];
  for await (const reading of observation) {
    readings.push(nodeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

/** Alice writes a 5,000-character title; Bob writes a one-character title without seeing it. */
function racedLargeSibling(): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1)), new NodePropSet('todo', 'title', 'x'.repeat(5000))]);
  feed.append('bob', [new NodePropSet('todo', 'title', 'b')]);
  return feed;
}

/** Seventeen writers race the title, one more than the retained set holds. */
function racedPastTheCap(): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1))]);
  for (let i = 10; i < 27; i += 1) {
    feed.append(`w${i}`, [new NodePropSet('todo', 'title', `from w${i}`)]);
  }
  return feed;
}

describe('ConeReadExecutor counts plurality against the byte budget', () => {
  it('ends budget-exhausted, emitting nothing, when a raced sibling passes the granted bytes', async () => {
    const { readings, receipt } = await read(racedLargeSibling(), 64);

    expect(readings).toEqual([]);
    expect(receipt).toMatchObject({ status: 'budget-exhausted', cause: 'budget-exhausted' });
  });

  // The value "b" is 3 canonical bytes, the winner "b" 3 more, and the sibling "x" * 5000 is 5002.
  it('completes when the grant equals the value, the winner and the sibling together', async () => {
    const { readings, receipt } = await read(racedLargeSibling(), 3 + 3 + 5002);

    expect(receipt.status).toBe('completed');
    expect(readings).toHaveLength(1);
  });

  it('ends budget-exhausted one byte short, so the winner\'s bytes count as well as the sibling\'s', async () => {
    const { readings, receipt } = await read(racedLargeSibling(), 3 + 3 + 5002 - 1);

    expect(readings).toEqual([]);
    expect(receipt.status).toBe('budget-exhausted');
  });

  it('counts a raced byte-array sibling by its length', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1)), new NodePropSet('todo', 'title', new Uint8Array(5000))]);
    feed.append('bob', [new NodePropSet('todo', 'title', 'b')]);

    expect((await read(feed, 3 + 3 + 5000)).receipt.status).toBe('completed');
    expect((await read(feed, 3 + 3 + 5000 - 1)).receipt.status).toBe('budget-exhausted');
  });

  it('still emits the reading and its plurality when they fit the granted bytes', async () => {
    const { readings, receipt } = await read(racedLargeSibling(), 8192);

    expect(receipt.status).toBe('completed');
    expect(readings[0]?.plurality.some((plurality) => plurality instanceof RegisterPlurality)).toBe(true);
  });
});

describe('ConePluralityReader skips a stale register winner', () => {
  it('reports no register plurality after a remove and re-add clears the raced title', async () => {
    const feed = racedPastTheCap();
    feed.append('alice', [new NodeRemove('todo', ['alice:1'])]);
    feed.append('alice', [new NodeAdd('todo', new Dot('alice', 3))]);

    const { readings } = await read(feed, 4096);

    expect(readings[0]).toMatchObject({ present: false, value: null });
    expect(readings[0]?.plurality.filter((plurality) => plurality instanceof RegisterPlurality)).toEqual([]);
  });

  it('still reports the register plurality, with the reading\'s value as its winner, when nothing cleared it', async () => {
    const { readings } = await read(racedPastTheCap(), 4096);
    const registers = readings[0]?.plurality.filter((plurality) => plurality instanceof RegisterPlurality) ?? [];

    expect(readings[0]?.present).toBe(true);
    expect(registers).toHaveLength(1);
    expect(registers[0]?.winner.value).toBe(readings[0]?.value);
    expect(registers[0]?.overflow).toBe(1);
  });
});
