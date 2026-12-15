import { describe, expect, it } from 'vitest';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import ConeFrontierCborCodec from '../../../../src/infrastructure/adapters/ConeFrontierCborCodec.ts';
import ConeWitnessCborCodec from '../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import {
  buildBasisTreeScript,
  checkBasisLayoutMarker,
  CONE_TRIE_GEOMETRY,
  CONE_TRIE_LAYOUT,
  frontierBlobOid,
  layoutUnsupported,
  ownedReferenceMark,
  recordsRoot,
  resolveBasisLayouts,
  witnessBlobOid,
} from '../../../../src/infrastructure/adapters/GitConeBasisTreeEntries.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { textDecode } from '../../../../src/domain/utils/bytes.ts';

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

    expect(frontierBlobOid({ mode: '100644', type: 'blob', oid: OID, name: 'frontier' }, AT)).toBe(OID);
    expect(() => frontierBlobOid(undefined, AT)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    expect(() => frontierBlobOid({ mode: '040000', type: 'tree', oid: OID, name: 'frontier' }, AT))
      .toThrow(/frontier entry of type tree/u);

    expect(witnessBlobOid({ mode: '100644', type: 'blob', oid: OID, name: 'witness' }, AT)).toBe(OID);
    expect(() => witnessBlobOid(undefined, AT)).toThrow(expect.objectContaining({ code: 'E_DERIVED_BASIS_REBUILD_REQUIRED' }));
    expect(() => witnessBlobOid({ mode: '040000', type: 'tree', oid: OID, name: 'witness' }, AT))
      .toThrow(/witness entry of type tree/u);

    const codec = new CborCodec();
    const codecs = { layout: CONE_TRIE_LAYOUT, frontiers: new ConeFrontierCborCodec(codec), witnesses: new ConeWitnessCborCodec(codec) };
    expect(() => buildBasisTreeScript(new ConeBasis(ConeRoot.empty(), ConeFrontier.empty()), codecs))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_INVALID' }));
    const minimalScript = buildBasisTreeScript(ConeBasis.empty(), codecs);
    expect(minimalScript.operations).toBe(3);
    const minimalText = textDecode(minimalScript.encode(new Uint8Array([1])));
    expect(minimalText).toContain('M 100644 inline frontier\n');
    expect(minimalText).toContain('M 100644 inline layout\n');
    expect(minimalText).toContain('M 100644 inline witness\n');
    const fullScript = buildBasisTreeScript(
      new ConeBasis(ConeRoot.at(OID), ConeFrontier.empty(), ConeOwnedReferenceMark.HELD, ConeBasisWitness.empty()),
      codecs,
    );
    expect(fullScript.operations).toBe(5);
    const fullText = textDecode(fullScript.encode(new Uint8Array([1])));
    expect(fullText).toContain('M 100644 inline owned-references\n');
    expect(fullText).toContain(`M 040000 ${OID} records\n`);
    expect(fullText).toContain('M 100644 inline witness\n');
  });
});
