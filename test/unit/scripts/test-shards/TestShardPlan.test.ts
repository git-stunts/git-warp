import { describe, expect, it } from 'vitest';

import ShardSelection from '../../../../scripts/test-shards/ShardSelection.ts';
import TestShardPlan from '../../../../scripts/test-shards/TestShardPlan.ts';

// Oracle: git-stunts/git-warp#1327. A sharded CI lane runs every file of the lane in exactly
// one shard, and a duration-weighted plan keeps the heaviest file from dragging other files
// behind it.

const NONE: ReadonlyMap<string, number> = new Map();

function plan(paths: readonly string[], count: number, workersPerShard = 1, weights = NONE, defaultWeight = 1): TestShardPlan {
  return TestShardPlan.partition({ paths, count, workersPerShard, weights, defaultWeight });
}

describe('TestShardPlan', () => {
  it('deals equally weighted files out in path order', () => {
    const shards = plan(['e', 'a', 'd', 'b', 'c'], 2).shards;

    expect(shards).toEqual([['a', 'c', 'e'], ['b', 'd']]);
  });

  it('holds every file exactly once, whatever the input order', () => {
    const paths = Array.from({ length: 23 }, (_, index) => `test/unit/f${String(index).padStart(2, '0')}.test.ts`);
    const forward = plan(paths, 4);
    const backward = plan([...paths].reverse(), 4);

    expect(forward.shards.flat().sort()).toEqual(paths);
    expect(backward.shards).toEqual(forward.shards);
  });

  it('gives the heaviest file a worker of its own and fills the sibling worker to the average load', () => {
    const weights = new Map([['heavy', 100], ['b', 30], ['c', 30], ['d', 30], ['e', 30], ['f', 30], ['g', 30]]);
    const shards = plan(['b', 'c', 'd', 'e', 'f', 'g', 'heavy'], 2, 2, weights).shards;

    // Four workers: heavy alone on one, the six 30-second files two to each of the others.
    expect(shards).toEqual([['heavy', 'd', 'g'], ['b', 'c', 'e', 'f']]);
  });

  it('gives each shard a file before it gives a shard its second one, however many workers a shard has', () => {
    expect(plan(['a', 'b'], 2, 2).shards).toEqual([['a'], ['b']]);
    expect(plan(['a', 'b', 'c'], 2, 3).shards).toEqual([['a', 'c'], ['b']]);
  });

  // Oracle: CI run 52851464883. A new file of 97 s had no weight, started last, and ran alone in its shard.
  it('starts the files without a weight, by path, and then the others, heaviest first', () => {
    const weights = new Map([['y', 5], ['z', 9], ['gone', 50]]);
    const shards = plan(['a', 'b', 'y', 'z'], 1, 1, weights, 2).shards;

    expect(shards).toEqual([['a', 'b', 'z', 'y']]);
  });

  it('gives shard 1 the files that need its preparation, and less other work for the time that it takes', () => {
    const paths = ['a', 'b', 'c', 'd', 'e', 'y', 'z'];
    const firstShard = { paths: new Set(['y', 'z', 'not-selected']), preparation: 3 };
    const shards = TestShardPlan.partition({ paths, count: 2, workersPerShard: 1, weights: NONE, defaultWeight: 1, firstShard }).shards;

    // Each shard gets a file first. Shard 1 then starts its next file later than shard 2 does.
    expect(shards).toEqual([['b', 'y', 'z'], ['a', 'c', 'd', 'e']]);
  });

  it('leaves no shard empty, and refuses files that only shard 1 can run when there are more shards', () => {
    const options = { workersPerShard: 2, weights: NONE, defaultWeight: 1, firstShard: { paths: new Set(['y', 'z']), preparation: 25 } };

    expect(TestShardPlan.partition({ ...options, paths: ['a', 'b', 'c', 'y'], count: 2 }).shards).toEqual([['b', 'y'], ['a', 'c']]);
    // No file needs the preparation, so the plan is the plan without it.
    expect(TestShardPlan.partition({ ...options, paths: ['a', 'b', 'c'], count: 2 }).shards).toEqual([['a', 'c'], ['b']]);
    expect(() => TestShardPlan.partition({ ...options, paths: ['y', 'z'], count: 2 })).toThrow('shard 2 has no file');
  });

  it('returns the files of a selection that matches the plan', () => {
    const shards = plan(['a', 'b', 'c'], 3);

    expect(shards.filesOf(new ShardSelection(2, 3))).toEqual(['b']);
    expect(() => shards.filesOf(new ShardSelection(1, 2))).toThrow('does not match a plan of 3 shards');
  });

  it.each([
    { name: 'a duplicate path', paths: ['a', 'a'], count: 1, workers: 1, weights: NONE, message: 'more than once' },
    { name: 'fewer files than shards', paths: ['a'], count: 2, workers: 1, weights: NONE, message: 'cannot fill 2 shards' },
    { name: 'a zero weight', paths: ['a', 'b'], count: 1, workers: 1, weights: new Map([['a', 0]]), message: 'positive number' },
    { name: 'a zero shard count', paths: ['a'], count: 0, workers: 1, weights: NONE, message: 'positive integers' },
    { name: 'a fractional worker count', paths: ['a'], count: 1, workers: 1.5, weights: NONE, message: 'positive integers' },
  ])('refuses $name', ({ paths, count, workers, weights, message }) => {
    expect(() => plan(paths, count, workers, weights)).toThrow(message);
  });
});
