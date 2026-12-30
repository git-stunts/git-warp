import { afterEach, describe, expect, it, vi } from 'vitest';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import QueryError from '../../../../src/domain/errors/QueryError.ts';
import executeGC from '../../../../src/domain/services/executeGC.ts';
import { createFrontier, updateFrontier } from '../../../../src/domain/services/Frontier.ts';
import GCPolicy from '../../../../src/domain/services/GCPolicy.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import type { RuntimeHostProduct } from '../../../../src/domain/warp/RuntimeHostProduct.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryRuntimeHostProduct } from '../../../helpers/MemoryRuntimeHost.ts';

/**
 * A compaction that the frontier overtakes is discarded (#1405). The state it started from
 * must keep its nested content, not only its identity: a clone that shares a container would
 * lose the reclaimed properties from the live state, while the caller hears that the
 * compaction did not happen.
 */

afterEach(() => vi.restoreAllMocks());

/** Compacts whenever it is asked. */
const EAGER = new GCPolicy({
  ...GCPolicy.DEFAULT, enabled: true, tombstoneRatioThreshold: 0, entryCountThreshold: 0, minPatchesSinceCompaction: 0, maxTicksSinceCompaction: 0,
});

/** A host whose state holds one live property and two that a removal dominates. */
async function hostWithDeadProperties(): Promise<{ readonly host: RuntimeHostProduct; readonly state: WarpState }> {
  const host = await openMemoryRuntimeHostProduct({
    persistence: new InMemoryGraphAdapter(), graphName: 'events', writerId: 'w1', gcPolicy: EAGER,
  });
  vi.spyOn(host, '_maybeRunGC').mockImplementation(() => undefined);
  await host.patch((patch) => {
    patch.addNode('kept').setProperty('kept', 'title', 'stays');
    patch.addNode('gone').setProperty('gone', 'title', 'dead').setProperty('gone', 'owner', 'dead');
  });
  await host.materialize();
  await host.patch((patch) => { patch.removeNode('gone'); });
  await host.materialize();
  vi.restoreAllMocks();
  const state = host._cachedState;
  if (state === null) { throw new Error('The host has no state'); }
  return { host, state };
}

function membershipOf({ entries, tombstones }: WarpState['nodeAlive']): object {
  return { entries: [...entries].map(([element, dots]) => [element, [...dots]]), tombstones: [...tombstones] };
}

/** Every nested container of the state, copied by value. */
function contentOf(state: WarpState): object {
  return {
    nodes: membershipOf(state.nodeAlive),
    edges: membershipOf(state.edgeAlive),
    properties: [...state.nodeProperties()].map(({ encodedKey, register }) => [encodedKey, { ...register.eventId }, register.value]),
    observed: [...state.observedFrontier],
    lifecycle: [state.nodeBirthEvent, state.nodeClearEvent, state.nodePendingRemoveEvents, state.edgeBirthEvent, state.edgeRemoveEvent]
      .map((events) => [...events.keys()]),
  };
}

/** Advances the frontier between the two fingerprints that a compaction compares. */
function advanceFrontierDuringCompaction(host: RuntimeHostProduct): void {
  const before = Reflect.get(host, '_lastFrontier') as Map<string, string> | null;
  const after = createFrontier();
  updateFrontier(after, 'w1', 'b'.repeat(40));
  let compacted = false;
  const compact = WarpState.prototype.compactDeadProperties;
  vi.spyOn(WarpState.prototype, 'compactDeadProperties').mockImplementation(function (this: WarpState) {
    const pruned = compact.call(this);
    expect(pruned).toBe(2);
    compacted = true;
    return pruned;
  });
  Object.defineProperty(host, '_lastFrontier', { configurable: true, get: () => (compacted ? after : before) });
}

describe('a compaction that the frontier overtakes', () => {
  it('leaves the nested state content intact on the manual path', async () => {
    const { host, state } = await hostWithDeadProperties();
    const content = contentOf(state);
    advanceFrontierDuringCompaction(host);

    expect(() => host.runGC()).toThrow(expect.objectContaining({ code: QueryError.E_GC_STALE }));

    expect(host._cachedState).toBe(state);
    expect(contentOf(state)).toEqual(content);
  });

  it('leaves the nested state content intact on the automatic path', async () => {
    const { host, state } = await hostWithDeadProperties();
    const content = contentOf(state);
    advanceFrontierDuringCompaction(host);

    host._maybeRunGC(state);

    expect(WarpState.prototype.compactDeadProperties).toHaveBeenCalledOnce();
    expect(host._cachedState).toBe(state);
    expect(contentOf(state)).toEqual(content);
  });

  it('reclaims the dead properties when the frontier stands still', async () => {
    const { host, state } = await hostWithDeadProperties();
    const content = contentOf(state);

    expect(host.runGC()).toMatchObject({ propertiesPruned: 2 });

    expect(host._cachedState).not.toBe(state);
    expect([...(host._cachedState?.nodeProperties() ?? [])].map(({ nodeId }) => nodeId)).toEqual(['kept']);
    expect(contentOf(state)).toEqual(content);
  });

  it('would show a clone that shares its containers', async () => {
    const { state } = await hostWithDeadProperties();
    const content = contentOf(state);

    const shallow = Object.assign(Object.create(WarpState.prototype) as WarpState, state);
    executeGC(shallow, VersionVector.empty());

    expect(contentOf(state)).not.toEqual(content);
  });
});
