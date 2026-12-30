/**
 * The work of a bounded neighborhood read over a tail that removes a node
 * (#1663). Each endpoint of each page needs a liveness decision, and the tail
 * can hold many patches, so a pass over the tail for each endpoint costs their
 * product. The read decodes the node operations of the tail a fixed number of
 * times, however many endpoints and pages it has.
 *
 * Oracle: the count of `normalizeRawOp` calls, which each pass makes once for
 * each tail operation. No clock is read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import { replay, stepsOf, tailNeighborhood, tailWalk, type HarnessPatch } from '../../../../helpers/CheckpointTailLifecycleHarness.ts';

const calls = vi.hoisted(() => ({ count: 0 }));

vi.mock('../../../../../src/domain/services/OpNormalizer.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../../src/domain/services/OpNormalizer.ts')>();
  return {
    ...original,
    normalizeRawOp: (...args: Parameters<typeof original.normalizeRawOp>) => {
      calls.count += 1;
      return original.normalizeRawOp(...args);
    },
  };
});

const patch = (lamport: number, ...ops: HarnessPatch['ops']): HarnessPatch =>
  ({ writer: 'A', lamport, sha: `aaaa${String(lamport).padStart(4, '0')}`, ops });
const dot = (counter: number): Dot => Dot.create('A', counter);
const name = (index: number): string => (index === 0 ? 'n' : `m${String(index)}`);
/** The remove of an unrelated node, and adds of others. */
const TAIL = [
  patch(10, new NodeRemove('lone', [encodeDot(dot(900))])),
  ...Array.from({ length: 20 }, (_, index) => patch(11 + index, new NodeAdd(`new${String(index)}`, dot(1000 + index)))),
];

/** `n` joined to `count` nodes as a star, or as a chain that a walk reads page by page. */
function graph(count: number, shape: 'star' | 'chain'): readonly HarnessPatch[] {
  const nodes = Array.from({ length: count + 1 }, (_, index) => new NodeAdd(name(index), dot(index + 1)));
  const edges = Array.from({ length: count }, (_, index) =>
    new EdgeAdd({ from: name(shape === 'star' ? 0 : index), to: name(index + 1), label: 'rel', dot: dot(500 + index) }));
  return [patch(1, ...nodes, new NodeAdd('lone', dot(900))), patch(2, ...edges)];
}

/** The calls that the read makes, without the replay that builds the checkpoint. */
async function work<T>(checkpoint: readonly HarnessPatch[], read: (options: Readonly<{ checkpointState: ReturnType<typeof replay> }>) => Promise<T>): Promise<Readonly<{ answer: T; count: number }>> {
  const checkpointState = replay(stepsOf(checkpoint));
  calls.count = 0;
  return { answer: await read({ checkpointState }), count: calls.count };
}

afterEach(() => { calls.count = 0; });

describe('the passes over the tail that a neighborhood read makes (#1663)', () => {
  it('do not grow with the endpoints of a page', async () => {
    const page = async (count: number) => {
      const checkpoint = graph(count, 'star');
      return await work(checkpoint, async (options) => await tailNeighborhood({ checkpoint, tail: TAIL }, 'out', options));
    };
    const [few, many] = [await page(2), await page(40)];

    expect([few.answer, many.answer]).toMatchObject([{ edges: { length: 2 } }, { edges: { length: 40 } }]);
    expect(few.count).toBeGreaterThan(0);
    expect(many.count).toBe(few.count);
  });

  it('do not grow with the pages of a walk', async () => {
    const walk = async (count: number) => {
      const checkpoint = graph(count, 'chain');
      return await work(checkpoint, async (options) => await tailWalk({ checkpoint, tail: TAIL }, options));
    };
    const [few, many] = [await walk(1), await walk(5)];

    expect([few.answer, many.answer]).toMatchObject([{ nodes: { length: 2 } }, { nodes: { length: 6 } }]);
    expect(many.count).toBe(few.count);
  });
});
