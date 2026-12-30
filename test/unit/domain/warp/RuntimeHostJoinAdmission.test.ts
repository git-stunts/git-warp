/**
 * #1651: `RuntimeHost.join` merges a state that comes from outside the host.
 * The policy of the host decides on its owned references before the merge, as
 * it does for a checkpoint or a cached snapshot.
 */
import { assert, describe, expect, it } from 'vitest';
import OwnedReferenceActivation from '../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import type RuntimeHost from '../../../../src/domain/RuntimeHost.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { apply, node, OPEN_ADMISSION, SLOT, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';
import { openHost } from './hostAdmissionHarness.ts';

const CLOSED = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: false }));
const SEEDED = apply(WarpState.empty(), written(writer('alice', WarpState.empty()).addNode('user:alice')));

function outsideState(reference: ReturnType<typeof owned> | ReturnType<typeof live>): WarpState {
  return apply(SEEDED, written(writer('bob', SEEDED).addNode('user:bob').attachReference(node('user:alice'), SLOT_NAME, reference)));
}

async function hostWithState(policy: ReferenceAdmissionPolicy): Promise<{ readonly host: RuntimeHost; readonly cached: WarpState }> {
  const host = await openHost(new InMemoryGraphAdapter(), policy);
  const cached = WarpState.empty();
  host._cachedState = cached;
  host._stateDirty = false;
  return { host, cached };
}

describe('RuntimeHost.join under the policy of its host (#1651)', () => {
  it('refuses an outside state with an owned fact under a closed policy, and keeps the cached state', async () => {
    const { host, cached } = await hostWithState(CLOSED);

    expect(() => host.join(outsideState(owned('team/child'))))
      .toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' }));

    expect(host._cachedState).toBe(cached);
    expect(cached.nodeAlive.elements()).toEqual([]);
    expect(cached.references.isEmpty).toBe(true);
    expect(host._stateDirty).toBe(false);
  });

  it('admits the same state under an open policy', async () => {
    const { host } = await hostWithState(OPEN_ADMISSION);

    const { receipt } = host.join(outsideState(owned('team/child')));

    expect(receipt.nodesAdded).toBe(2);
    expect(host._cachedState?.references.facts().size).toBe(1);
  });

  it.each([['closed', CLOSED], ['open', OPEN_ADMISSION]])('joins a state with live references only under a policy that is %s', async (_name, policy) => {
    const { host } = await hostWithState(policy);

    host.join(outsideState(live('team/child')));

    const state = host._cachedState;
    assert(state !== null);
    expect(state.references.facts().size).toBe(0);
    expect(state.references.slot(node('user:alice'), SLOT)).toMatchObject({ reference: live('team/child') });
  });
});
