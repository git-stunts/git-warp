/**
 * #819, Baker Street F-14: a saved state that holds an owned fact is refused
 * where it becomes a starting state. The sources are a checkpoint, a
 * retained replay basis and a state-cache snapshot. Each reduction entry that
 * takes a base state, and the state-cache exact hit (which does not reduce),
 * runs the same admission as a patch: with the gate closed it throws the
 * typed state obstruction (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`) and builds
 * no state. An injected open policy admits the same base.
 *
 * Oracle: `ReferenceAdmissionPolicy.CURRENT.requireState` refuses the base,
 * as `loadCheckpoint` already does for a checkpoint (ruling F-8 of PR #1272:
 * "a capability is not disabled if another ingress path can activate it").
 */

import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { describe, expect, it } from 'vitest';
import MaterializePatchStreamReducer from '../../../../src/domain/services/controllers/MaterializePatchStreamReducer.ts';
import { snapshotToMaterializeResult, type UsableSnapshotRecord } from '../../../../src/domain/services/controllers/MaterializeSnapshotCacheResult.ts';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const ALICE = node('user:alice');

function ownedBase(): WarpState {
  const seed = seeded(['user:alice', 'user:carol']);
  return apply(seed, written(writer('bob', seed).attachReference(ALICE, SLOT_NAME, owned('team/child'))));
}

function liveBase(): WarpState {
  const seed = seeded(['user:alice', 'user:carol']);
  return apply(seed, written(writer('bob', seed).attachReference(ALICE, SLOT_NAME, live('team/live'))));
}

function snapshot(state: WarpState): UsableSnapshotRecord {
  return {
    snapshotId: 'snapshot:owned', coordinate: { frontier: new Map([['bob', 'b'.repeat(40)]]), ceiling: null },
    basisAdmissionEpoch: DERIVED_BASIS_ADMISSION_EPOCH,
    retention: 'evictable', provenancePosture: 'degraded', stateHash: 'owned-hash', payloadRef: 'snapshot:owned',
    createdAt: 'test', state,
  };
}

describe('a saved base state with an owned fact is refused while the gate is closed (#819, F-14)', () => {
  it('control: the production policy refuses the base, as checkpoint load does', () => {
    expect(() => ReferenceAdmissionPolicy.CURRENT.requireState(ownedBase().references)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
  });

  it('refuses the base of the in-memory canonical fold, and admits it under an injected open policy', () => {
    const base = ownedBase();
    const later = written(writer('carol', base).addNode('user:dave'));
    expect(() => reducePatches([later], base)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(() => reducePatches([], base)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(reducePatches([later], base, { admission: OPEN_ADMISSION }).references.facts().size).toBe(1);
    expect(reducePatches([later], liveBase()).references.liveRegisters()).toHaveLength(1);
  });

  it('refuses the base of the in-memory patch-stream reducer before it reads the stream', async () => {
    const base = ownedBase();
    const later = written(writer('carol', base).addNode('user:dave'));
    let pulled = 0;
    const source = (async function* () { pulled += 1; yield await Promise.resolve(later); })();
    await expect(MaterializePatchStreamReducer.reduce({ source, base, options: { receipts: false, wantDiff: false } }))
      .rejects.toMatchObject(ADMISSION_CLOSED);
    expect(pulled).toBe(0);

    const opened = await MaterializePatchStreamReducer.reduce({
      source: WarpStream.from([later]), base, options: { receipts: false, wantDiff: false }, admission: OPEN_ADMISSION,
    });
    expect(opened.reduced.state.references.facts().size).toBe(1);
  });

  it('refuses a state-cache exact hit that does not reduce, and admits it under an injected open policy', () => {
    expect(() => snapshotToMaterializeResult(snapshot(ownedBase()), ReferenceAdmissionPolicy.CURRENT)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(snapshotToMaterializeResult(snapshot(ownedBase()), OPEN_ADMISSION).state.references.facts().size).toBe(1);
    expect(snapshotToMaterializeResult(snapshot(liveBase()), ReferenceAdmissionPolicy.CURRENT).state.references.liveRegisters()).toHaveLength(1);
  });
});
