import { describe, expect, it, vi } from 'vitest';

import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';

const VALID_OID = 'a'.repeat(40);
const TREE_OID = 'b'.repeat(40);

const REJECTED_ENTRIES: readonly (readonly [string, string])[] = [
  ['a missing object ID', '100644 blob\tfile'],
  ['an empty object ID', '100644 blob \tfile'],
  ['a short object ID', `100644 blob ${'a'.repeat(39)}\tfile`],
  ['a long object ID', `100644 blob ${'a'.repeat(41)}\tfile`],
  ['a SHA-256 width object ID', `100644 blob ${'a'.repeat(64)}\tfile`],
  ['a non-hex object ID', `100644 blob ${'g'.repeat(40)}\tfile`],
];

describe('InMemoryGraphAdapter tree entry object IDs', () => {
  it.each(REJECTED_ENTRIES)('rejects %s before it hashes or stores a tree', async (_label, entry) => {
    const hash = vi.fn(() => TREE_OID);
    const adapter = new InMemoryGraphAdapter({ hash });

    await expect(adapter.writeTree([`100644 blob ${VALID_OID}\tfirst`, entry]))
      .rejects.toBeInstanceOf(AdapterValidationError);

    expect(hash).not.toHaveBeenCalled();
    await expect(adapter.readTreeOids(TREE_OID)).rejects.toMatchObject({ code: 'E_MISSING_OBJECT' });
  });

  it('stores a tree with valid entries and accepts an empty tree', async () => {
    const adapter = new InMemoryGraphAdapter();
    const upperOid = 'ABCDEF'.padEnd(40, '0');

    const tree = await adapter.writeTree([
      `100644 blob ${VALID_OID}\tfile`,
      `040000 tree ${upperOid}\tdir`,
    ]);

    expect(await adapter.readTreeOids(tree)).toEqual({ file: VALID_OID, dir: upperOid });
    expect(await adapter.writeTree([])).toBe(adapter.emptyTree);
  });
});
