/**
 * #1310: the in-memory checkpoint store has no commit message, so its basis
 * derives the owned-references mark from the ownership facts of the saved
 * state, the same facts that the Git adapter marks at creation.
 */

import { describe, expect, it } from 'vitest';
import SavedOwnedReferenceMark from '../../../src/domain/services/SavedOwnedReferenceMark.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { owned } from '../../helpers/graphReferenceFixtures.ts';
import InMemoryCheckpointStore from '../../helpers/InMemoryCheckpointStore.ts';
import { apply, node, SLOT_NAME, writer, written } from '../domain/graph/reference/referenceAttachHarness.ts';

async function basisMarkOf(state: WarpState): Promise<SavedOwnedReferenceMark> {
  const store = new InMemoryCheckpointStore();
  const published = await store.publishCheckpoint({
    graphName: 'events', state, frontier: new Map(), appliedVV: state.observedFrontier, stateHash: 'state', parents: [],
    indexShards: { 'meta_00.cbor': new Uint8Array() },
  });
  return (await store.loadBasis(published.checkpointSha, 'events')).ownedReferences;
}

describe('InMemoryCheckpointStore owned-references mark (#1310)', () => {
  it('marks a basis whose state holds an owned fact', async () => {
    const base = apply(WarpState.empty(), written(writer('seed', WarpState.empty()).addNode('item')));
    const attached = apply(base, written(writer('mallory', base).attachReference(node('item'), SLOT_NAME, owned('team/child'))));

    expect(await basisMarkOf(attached)).toBe(SavedOwnedReferenceMark.HELD);
  });

  it('leaves a basis unmarked when its state holds no ownership fact', async () => {
    expect(await basisMarkOf(WarpState.empty())).toBe(SavedOwnedReferenceMark.NONE);
  });
});
