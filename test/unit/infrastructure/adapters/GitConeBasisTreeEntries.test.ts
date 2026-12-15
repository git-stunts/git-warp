import { describe, expect, it } from 'vitest';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeOwnedReferenceMark from '../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import {
  checkBasisLayoutMarker,
  CONE_TRIE_GEOMETRY,
  CONE_TRIE_LAYOUT,
  layoutUnsupported,
  ownedReferenceMark,
  recordsRoot,
  resolveBasisLayouts,
} from '../../../../src/infrastructure/adapters/GitConeBasisTreeEntries.ts';

const OID = 'a'.repeat(40);
const AT = { lane: 'events', ref: 'refs/warp/events/cone/head' };

describe('GitConeBasisTreeEntries', () => {
  it('resolves empty, valid, and corrupt records and owned-reference entries', () => {
    expect(CONE_TRIE_LAYOUT.startsWith(CONE_TRIE_GEOMETRY)).toBe(true);
    expect(recordsRoot(undefined, AT).isEmpty()).toBe(true);
    expect(recordsRoot({ mode: '040000', type: 'tree', oid: OID, name: 'records' }, AT).equals(ConeRoot.at(OID))).toBe(true);
    expect(() => recordsRoot({ mode: '100644', type: 'blob', oid: OID, name: 'records' }, AT))
      .toThrow(/records entry of type blob/u);

    expect(ownedReferenceMark(undefined, AT)).toBe(ConeOwnedReferenceMark.NONE);
    expect(ownedReferenceMark({ mode: '100644', type: 'blob', oid: OID, name: 'owned-references' }, AT))
      .toBe(ConeOwnedReferenceMark.HELD);
    expect(() => ownedReferenceMark({ mode: '040000', type: 'tree', oid: OID, name: 'owned-references' }, AT))
      .toThrow(/owned-references entry of type tree/u);

    expect(layoutUnsupported(AT, null)).toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { layout: '(unmarked)' } });
    expect(layoutUnsupported(AT, 'other')).toMatchObject({ code: 'E_CONE_LAYOUT_UNSUPPORTED', context: { layout: 'other' } });

    const current = resolveBasisLayouts();
    expect(current).toEqual({ geometry: CONE_TRIE_GEOMETRY, layout: CONE_TRIE_LAYOUT });
    expect(resolveBasisLayouts(SelectionDirectoryLayout.CURRENT)).toEqual(current);
    const narrow = resolveBasisLayouts(new SelectionDirectoryLayout(2));
    expect(narrow.geometry).toBe(`${CONE_TRIE_GEOMETRY}fixture capacity 2\n`);
    expect(narrow.layout.startsWith(narrow.geometry)).toBe(true);

    expect(() => checkBasisLayoutMarker(AT, current.layout, current)).not.toThrow();
    expect(() => checkBasisLayoutMarker(AT, current.geometry, current)).toThrow(expect.objectContaining({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' }));
    expect(() => checkBasisLayoutMarker(AT, narrow.layout, current)).toThrow(expect.objectContaining({ code: 'E_CONE_LAYOUT_UNSUPPORTED' }));
  });
});
