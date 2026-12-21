import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisWitness from '../../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import FoldedConeDelta from '../../../../../../src/domain/services/cone/recovery/FoldedConeDelta.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const ROOT = ConeRoot.at(SHA_A);
const FRONTIER = ConeFrontier.empty().advanced('w1', new ConeWriterPosition(SHA_B, 1));
const ENTRY = new PatchEntry({
  patch: new Patch({ writer: 'w1', lamport: 1, context: {}, ops: [new NodeAdd('n', new Dot('w1', 1))] }), sha: SHA_B,
});

describe('FoldedConeDelta', () => {
  it('holds what a delta fold produced, and is not a basis', () => {
    const entries = [ENTRY];
    const folded = new FoldedConeDelta({ root: ROOT, frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.HELD, entries });
    expect(folded).not.toBeInstanceOf(ConeBasis);
    expect('witness' in folded).toBe(false);
    expect(folded.root).toBe(ROOT);
    expect(folded.frontier).toBe(FRONTIER);
    expect(folded.ownedReferences).toBe(ConeOwnedReferenceMark.HELD);
    expect(folded.entries).toEqual([ENTRY]);
    expect(Object.isFrozen(folded)).toBe(true);
    expect(Object.isFrozen(folded.entries)).toBe(true);
    entries.push(ENTRY);
    expect(folded.entries).toHaveLength(1);
  });

  it('makes the basis only when it is given the extended witness', () => {
    const folded = new FoldedConeDelta({ root: ROOT, frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.HELD, entries: [ENTRY] });
    const witness = new ConeBasisWitness({
      witnessedClockCounters: new Map([['w1', 1]]), mintedMaxDots: new Map([['w1', 1]]),
      unresolvedDotClaims: [], unsatisfiedDotRequirements: [], unsatisfiedLamportRequirements: [],
    });
    const basis = folded.witnessed(witness);
    expect(basis).toBeInstanceOf(ConeBasis);
    expect(basis.equals(new ConeBasis({ root: ROOT, frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.HELD, witness }))).toBe(true);
    expect(basis.witness).toBe(witness);
    // @ts-expect-error A folded delta cannot make a basis without a witness.
    expect(() => folded.witnessed(null)).toThrow('Cone basis needs a ConeBasisWitness');
  });

  it('validates its fields', () => {
    const valid = { root: ROOT, frontier: FRONTIER, ownedReferences: ConeOwnedReferenceMark.NONE, entries: [ENTRY] };
    // @ts-expect-error Exercise a structural impostor in place of a root.
    expect(() => new FoldedConeDelta({ ...valid, root: {} })).toThrow(ConeRecordError);
    // @ts-expect-error Exercise a structural impostor in place of a frontier.
    expect(() => new FoldedConeDelta({ ...valid, frontier: {} })).toThrow('Folded cone delta needs a root and a frontier');
    // @ts-expect-error Exercise a structural impostor in place of an owned-reference mark.
    expect(() => new FoldedConeDelta({ ...valid, ownedReferences: {} })).toThrow('Folded cone delta needs an owned-reference mark');
    // @ts-expect-error Exercise a value that is not an array of entries.
    expect(() => new FoldedConeDelta({ ...valid, entries: null })).toThrow('Folded cone delta needs its folded patch entries');
    // @ts-expect-error Exercise a structural impostor in place of a patch entry.
    expect(() => new FoldedConeDelta({ ...valid, entries: [{}] })).toThrow('Folded cone delta needs its folded patch entries');
  });
});
