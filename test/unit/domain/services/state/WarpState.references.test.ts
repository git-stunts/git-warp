import { describe, expect, it } from 'vitest';
import ORSet from '../../../../../src/domain/crdt/ORSet.ts';
import VersionVector from '../../../../../src/domain/crdt/VersionVector.ts';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import ReferenceState from '../../../../../src/domain/graph/reference/ReferenceState.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, seeded, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

function membershipFields() {
  return { nodeAlive: ORSet.empty(), edgeAlive: ORSet.empty(), prop: new Map(), observedFrontier: VersionVector.empty() };
}

describe('WarpState graph references are required (#819, Baker Street F-2)', () => {
  it('refuses a rebuild without its graph references instead of reading them as empty', () => {
    // @ts-expect-error deliberate runtime-boundary fixture: the references field is missing
    expect(() => new WarpState(membershipFields())).toThrow(GraphReferenceError);
    // @ts-expect-error deliberate runtime-boundary fixture: the references field is not a ReferenceState
    expect(() => new WarpState({ ...membershipFields(), references: { facts: () => [] } })).toThrow(/needs its graph references/u);
  });

  it('keeps the graph references it is given', () => {
    const references = ReferenceState.empty();

    expect(new WarpState({ ...membershipFields(), references }).references).toBe(references);
  });

  it('keeps the facts of a plain state through cloneFromSnapshot', () => {
    const seed = seeded(['user:alice']);
    const state = apply(seed, written(writer('bob', seed).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))));
    const plain = {
      nodeAlive: state.nodeAlive,
      edgeAlive: state.edgeAlive,
      prop: new Map(state.allPropEntries()),
      observedFrontier: state.observedFrontier,
      references: state.references,
    };

    const cloned = WarpState.cloneFromSnapshot(plain);

    expect(cloned.references.facts().size).toBe(1);
    expect(cloned.references).not.toBe(state.references);
  });
});
