import { describe, expect, it } from 'vitest';

import ShardSelection from '../../../../scripts/test-shards/ShardSelection.ts';

describe('ShardSelection', () => {
  it('parses <index>/<count>', () => {
    const selection = ShardSelection.parse('3/4');

    expect([selection.index, selection.count, selection.toString()]).toEqual([3, 4, '3/4']);
    expect(Object.isFrozen(selection)).toBe(true);
  });

  it.each([undefined, '', '0/4', '5/4', '1/0', '1', '1/2/3', '01/2', ' 1/2', '-1/2', '1.5/2'])('refuses %j', (text) => {
    expect(() => ShardSelection.parse(text)).toThrow('shard-selection:');
  });

  it('refuses an index outside the count from the constructor too', () => {
    expect(() => new ShardSelection(2, 1)).toThrow('invalid shard 2/1');
  });
});
