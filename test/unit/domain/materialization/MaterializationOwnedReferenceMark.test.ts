import { describe, expect, it } from 'vitest';
import MaterializationOwnedReferenceMark from '../../../../src/domain/materialization/MaterializationOwnedReferenceMark.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';

const { HELD, NONE } = MaterializationOwnedReferenceMark;

describe('MaterializationOwnedReferenceMark (#1657)', () => {
  it('takes the mark of a whole state from its ownership facts, not from its visible values', () => {
    const seeded = apply(WarpState.empty(), written(writer('alice', WarpState.empty()).addNode('user:alice')));
    const withLive = apply(seeded, written(writer('bob', seeded).attachReference(node('user:alice'), SLOT_NAME, live('team/child'))));
    const withOwned = apply(seeded, written(writer('bob', seeded).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))));

    expect(MaterializationOwnedReferenceMark.forRetention({ replayBasis: withLive })).toBe(NONE);
    expect(MaterializationOwnedReferenceMark.forRetention({ replayBasis: withOwned })).toBe(HELD);
  });

  it('lets no declared mark hide the facts of a whole state', () => {
    const seeded = apply(WarpState.empty(), written(writer('alice', WarpState.empty()).addNode('user:alice')));
    const withOwned = apply(seeded, written(writer('bob', seeded).attachReference(node('user:alice'), SLOT_NAME, owned('team/child'))));

    expect(MaterializationOwnedReferenceMark.forRetention({ replayBasis: withOwned, ownedReferences: NONE })).toBe(HELD);
  });

  it('takes the declared mark of a materialization without a whole state, and refuses an absent one', () => {
    expect(MaterializationOwnedReferenceMark.forRetention({ ownedReferences: HELD })).toBe(HELD);
    expect(MaterializationOwnedReferenceMark.forRetention({ ownedReferences: NONE })).toBe(NONE);
    expect(() => MaterializationOwnedReferenceMark.forRetention({}))
      .toThrow(expect.objectContaining({ code: 'E_MATERIALIZATION_STORAGE' }));
  });
});
