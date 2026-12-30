/**
 * #1336: a temporal query takes no checkpoint. These cases once started from a
 * checkpoint; the replay of every patch is now their one answer. The host test
 * `warp/RuntimeHostTemporal.test.ts` covers a graph that has a checkpoint.
 */
import { describe, expect, it } from 'vitest';
import { type NodeSnapshot, TemporalQuery } from '../../../../src/domain/services/TemporalQuery.ts';
import {
  createInlineValue, createNodeAddV2, createPatch, createPropSetV2, Dot,
} from '../../../helpers/warpGraphTestUtils.ts';

type Write = readonly [writer: string, lamport: number, status: string];

/** One patch per write, in causal order. The first write also adds node X. */
function temporalOver(writes: readonly Write[]): TemporalQuery {
  const patches = writes.map(([writer, lamport, status], index) => ({
    sha: String(index + 1).repeat(40),
    patch: createPatch({
      writer,
      lamport,
      ops: [
        ...(index === 0 ? [createNodeAddV2('X', Dot.create(writer, lamport))] : []),
        createPropSetV2('X', 'status', createInlineValue(status)),
      ],
    }),
  }));
  return new TemporalQuery({ loadAllPatches: () => Promise.resolve(patches) });
}

const is = (status: string) => (snapshot: NodeSnapshot): boolean => snapshot.props['status'] === status;

describe('TemporalQuery replays every patch and tests from since', () => {
  it.each([
    [0, false], [1, false], [2, true], [3, true], [4, false],
  ])('always(active) over draft, active, active, since %i, is %s', async (since, expected) => {
    const temporal = temporalOver([['W', 1, 'draft'], ['W', 2, 'active'], ['W', 3, 'active']]);
    expect(await temporal.always('X', is('active'), { since })).toBe(expected);
  });

  it.each([
    [0, true], [1, true], [2, false], [3, false], [4, false],
  ])('eventually(draft) over draft, review, merged, since %i, is %s', async (since, expected) => {
    const temporal = temporalOver([['W', 1, 'draft'], ['W', 2, 'review'], ['W', 3, 'merged']]);
    expect(await temporal.eventually('X', is('draft'), { since })).toBe(expected);
  });

  it('gives the same answer again: a query keeps no state for the next one', async () => {
    const temporal = temporalOver([['W', 1, 'draft'], ['W', 2, 'active']]);
    for (let run = 0; run < 2; run += 1) {
      expect(await temporal.eventually('X', is('active'), { since: 2 })).toBe(true);
      expect(await temporal.eventually('X', is('draft'), { since: 1 })).toBe(true);
      expect(await temporal.eventually('X', is('draft'), { since: 2 })).toBe(false);
    }
  });

  it('tests each patch of one Lamport timestamp, not only the last one', async () => {
    const temporal = temporalOver([['a', 1, 'active'], ['a', 2, 'draft'], ['b', 2, 'active'], ['a', 3, 'active']]);
    expect(await temporal.always('X', is('active'), { since: 2 })).toBe(false);
    expect(await temporal.eventually('X', is('draft'), { since: 2 })).toBe(true);
  });

  it('answers false for both operators when there is no patch', async () => {
    const temporal = temporalOver([]);
    expect(await temporal.always('X', () => true, { since: 1 })).toBe(false);
    expect(await temporal.eventually('X', () => true, { since: 1 })).toBe(false);
  });
});
