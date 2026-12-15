import { describe, expect, it } from 'vitest';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionDirectoryRoute from '../../../../src/domain/retained/SelectionDirectoryRoute.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import { directoryRoots } from '../../../helpers/selectionDirectoryFixtures.ts';

const [hash, ordered] = directoryRoots({ index: LIVENESS_INDEX, set: 'node' });
const bad = { code: 'E_CONE_RECORD_CORRUPT' };

describe('SelectionDirectoryBranch', () => {
  it('names exactly its occupied slots after a compressed fork', () => {
    const node = new SelectionDirectoryBranch(hash, '201', [0, 2, 0, 3]);
    expect(node.key().equals(hash.key())).toBe(true);
    expect(node.children().map((child) => child.path)).toEqual(['2011', '2013']);
    expect(node.children().map((child) => child.key().toString())).toEqual(
      ['2011', '2013'].map((path) => hash.at(path).key().toString()),
    );
    expect(node.chunkCount).toBe(5);
    expect(node.countAt(-1)).toBe(0);
    expect(node.countAt(node.counts.length)).toBe(0);
    expect(Object.isFrozen(node.counts)).toBe(true);
    expect(Object.isFrozen(node)).toBe(true);
  });

  it('rejects a empty, unary, fractional or out-of-range child counts', () => {
    for (const counts of [[0, 0, 0, 0], [1, 0, 0, 0], [2.5, 1, 0, 0], [-2, 2, 1, 0], [1, 1, 1, 1, 1], [Number.MAX_SAFE_INTEGER, 1, 0, 0]]) {
      expect(() => new SelectionDirectoryBranch(hash, '', counts)).toThrow(expect.objectContaining(bad));
    }
  });

  it('rejects a fork above its address, a digit outside the radix and a fork at exhausted depth', () => {
    expect(() => new SelectionDirectoryBranch(hash.child(1), '201', [1, 1, 0, 0])).toThrow(expect.objectContaining(bad));
    expect(() => new SelectionDirectoryBranch(hash, '4', [1, 1, 0, 0])).toThrow(expect.objectContaining(bad));
    const terminal = SelectionDirectoryRoute.maxDepth('ordinal');
    const fork = '0'.repeat(terminal);
    expect(() => new SelectionDirectoryBranch(ordered, fork, [1, 1, 0, 0])).toThrow(expect.objectContaining(bad));
  });

  it('binds address keys to subject, view, branch prefix and layout', () => {
    const node = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'node' }, new SelectionDirectoryLayout(4), 'hash');
    const [out] = directoryRoots({ index: SelectionIndex.adjacency('out', 'n'), set: 'edge' });
    const [other] = directoryRoots({ index: SelectionIndex.adjacency('out', 'm'), set: 'edge' });
    const keys = [hash, ordered, node, hash.child(0), out, other].map((address) => address.key().toString());
    expect(new Set(keys).size).toBe(keys.length);
  });
});
