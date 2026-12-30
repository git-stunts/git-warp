/**
 * #1324, F-38 (#1272 round 7): while the gate is closed, the cone fold
 * refuses stored records that already hold an owned fact (#819, F-8), also
 * for a patch that admission admits by itself. The refusal reads only the
 * records of the patch's footprint, returns a typed obstruction and stages
 * nothing. An open policy folds the same patch over the same records.
 */

import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import OwnedReferenceStateObstruction from '../../../../../src/domain/services/OwnedReferenceStateObstruction.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../../graph/reference/referenceAttachHarness.ts';

const LANE = 'events';
const ALICE = 'user:alice';

let shas = 0;
function entry(writerId: string, lamport: number, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer: writerId, lamport, context: {}, ops }), sha: shas.toString(16).padStart(40, 'f') });
}

/** A patch with one live attach on ALICE: admission admits it by itself, with the gate closed. */
function liveAttachEntry(): PatchEntry {
  const base = apply(WarpState.empty(), written(writer('seed', WarpState.empty()).addNode(ALICE)));
  return entry('w9', 5, [...writer('w9', base).attachReference(node(ALICE), SLOT_NAME, live('team/live')).build().ops]);
}

/** A store whose records hold an owned fact on ALICE, folded with admission open. */
async function storeHoldingOwnedFact(): Promise<{ readonly store: InMemoryConeRecordStore; readonly root: ConeRoot }> {
  const feed = new MemoryConeFeed(LANE);
  const seed = writer('seed', WarpState.empty()).addNode(ALICE);
  feed.append('seed', [...seed.build().ops]);
  const base = apply(WarpState.empty(), written(seed));
  feed.append('carol', [...writer('carol', base).attachReference(node(ALICE), SLOT_NAME, owned('team/child')).build().ops]);
  const store = new InMemoryConeRecordStore();
  const basis = await ConeLaneBasis.ofLane({ store, feed, lane: LANE, admission: OPEN_ADMISSION }).advance();
  if (!(basis instanceof ConeBasis)) {
    throw new Error('expected a cone basis');
  }
  return { store, root: basis.root };
}

describe('ConeFold over stored records that hold an owned fact (#1324, F-38)', () => {
  it('stops the fold of an admitted patch with a typed obstruction and stages nothing while the gate is closed', async () => {
    const { store, root } = await storeHoldingOwnedFact();
    const session = new ConeFoldSession({ store, root });
    const patchEntry = liveAttachEntry();
    expect(ReferenceAdmissionPolicy.CURRENT.patchObstruction(patchEntry.patch, patchEntry.sha)).toBeNull();
    const writesBefore = store.recordWrites;

    const outcome = await ConeFold.fold(session, patchEntry);

    expect(outcome).toBeInstanceOf(ConeOwnedReferenceObstruction);
    expect(outcome).toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
    expect(outcome instanceof ConeOwnedReferenceObstruction ? outcome.refusal : null).toBeInstanceOf(OwnedReferenceStateObstruction);
    expect((await session.commit()).equals(root)).toBe(true);
    expect(store.recordWrites).toBe(writesBefore);
  });

  it('folds the same patch over the same records under an open policy', async () => {
    const { store, root } = await storeHoldingOwnedFact();
    const session = new ConeFoldSession({ store, root, admission: OPEN_ADMISSION });

    expect(await ConeFold.fold(session, liveAttachEntry())).toBeInstanceOf(ConeFolded);
    expect((await session.commit()).equals(root)).toBe(false);
  });

  it('folds a patch whose footprint holds no owned fact over the same store while the gate is closed', async () => {
    const { store, root } = await storeHoldingOwnedFact();
    const session = new ConeFoldSession({ store, root });

    expect(await ConeFold.fold(session, entry('w9', 5, [new NodeAdd('user:bob', new Dot('w9', 1))]))).toBeInstanceOf(ConeFolded);
  });
});
