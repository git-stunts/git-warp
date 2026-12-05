import { describe, expect, it } from 'vitest';
import { LIVENESS_INDEX } from '../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBucket from '../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionDirectoryRoute from '../../../../src/domain/retained/SelectionDirectoryRoute.ts';
import { chunkOf, entryOfChunk } from '../../../helpers/selectionDirectoryFixtures.ts';

const layout = new SelectionDirectoryLayout(2);
const hash = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'node' }, layout, 'hash');
const ordered = SelectionDirectoryAddress.root({ index: LIVENESS_INDEX, set: 'node' }, layout, 'ordinal');
const a = entryOfChunk(chunkOf('alice'));
const b = entryOfChunk(chunkOf('bob'));
const bad = { code: 'E_CONE_RECORD_CORRUPT' };

describe('SelectionDirectoryBucket', () => {
  it.each([0, 1.5, 33])('refuses unsupported directory capacity %s', (capacity) => {
    expect(() => new SelectionDirectoryLayout(capacity)).toThrow(expect.objectContaining({
      code: 'E_CONE_RECORD_CORRUPT', context: { bucketCapacity: capacity, maximum: 32 },
    }));
  });

  it('keeps an immutable bounded ordered set under the address', () => {
    const entries = [a, b];
    const bucket = new SelectionDirectoryBucket(hash, entries);
    entries.reverse();
    expect(bucket.entries).toEqual([a, b]);
    expect(bucket.key().equals(hash.key())).toBe(true);
    expect(Object.isFrozen(bucket)).toBe(true);
    expect(Object.isFrozen(bucket.entries)).toBe(true);
    expect(bucket.equals(new SelectionDirectoryBucket(hash, [a, b]))).toBe(true);
    expect(bucket.equals(new SelectionDirectoryBucket(hash, [a]))).toBe(false);
    expect(bucket.equals(new SelectionDirectoryBucket(hash, [a, entryOfChunk(b.chunk, 0n)]))).toBe(false);
  });

  it('rejects invalid size, order, repetition and OR-Set', () => {
    const wrongSet = entryOfChunk(chunkOf('carol', 1, 'edge'));
    for (const entries of [[], [b, a], [a, a], [wrongSet], [a, b, entryOfChunk(chunkOf('carol'))]]) {
      expect(() => new SelectionDirectoryBucket(hash, entries)).toThrow(expect.objectContaining(bad));
    }
  });

  it('checks the actual route prefix and keeps a mask only in the hash view', () => {
    const route = SelectionDirectoryRoute.of(a.chunk, 'hash');
    const first = Number(route[0]);
    expect(new SelectionDirectoryBucket(hash.child(first), [a]).entries).toEqual([a]);
    expect(() => new SelectionDirectoryBucket(hash.child((first + 1) % 4), [a])).toThrow(expect.objectContaining(bad));
    expect(() => new SelectionDirectoryBucket(ordered, [a])).toThrow(expect.objectContaining(bad));
    const bare = entryOfChunk(a.chunk, 0n);
    expect(new SelectionDirectoryBucket(ordered, [bare]).entries).toEqual([bare]);
  });
});
