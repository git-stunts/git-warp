/**
 * #819 (Baker Street F-2): a reducer session that starts from a full state
 * keeps the state's graph references. The base comes from a full-v8
 * checkpoint, a retained replay basis or a cached state. A session that
 * dropped them would give a patch builder a state with no ownership facts,
 * and the builder would then admit removal of an owner.
 *
 * Oracle: the base state itself. It holds the fact, and a builder over it
 * refuses the owner removal (#1200 amendments 4 and 5, M7 durability row).
 *
 * An owned fact in a base is admitted only under the open policy that #821
 * injects; those cases inject it. With the gate closed (the production
 * default) the session refuses such a base with the typed state obstruction
 * (Baker Street F-14, ruling F-8 of PR #1272).
 */

import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import ReferenceOwnershipError from '../../../../../src/domain/errors/ReferenceOwnershipError.ts';
import { OWNERSHIP_CHANGE_REFUSALS } from '../../../../../src/domain/graph/reference/OwnershipChangeRefusal.ts';
import MaterializationCoordinate from '../../../../../src/domain/materialization/MaterializationCoordinate.ts';
import StateSession from '../../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../../src/domain/orset/trie/TrieGeometry.ts';
import {
  materializationSessionOpen,
  reduceSessionBackedState,
  type MaterializeSessionOpen,
} from '../../../../../src/domain/services/controllers/MaterializeSessionBridge.ts';
import type WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import type MaterializationWorkspacePort from '../../../../../src/ports/MaterializationWorkspacePort.ts';
import cborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryMaterializationStore from '../../../../helpers/InMemoryMaterializationStore.ts';
import { InMemoryTrieStore } from '../../../../helpers/trieHelpers.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import type ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, summary, writer, written, type Written } from '../../graph/reference/referenceAttachHarness.ts';

const GEOMETRY = TrieGeometry.default16way();
const ALICE = node('user:alice');

type SessionRun = {
  readonly store: InMemoryTrieStore;
  readonly base: WarpState;
  readonly roots?: MaterializeSessionOpen;
  readonly patches?: readonly Written[];
  readonly admission?: ReferenceAdmissionPolicy;
  readonly materializations?: InMemoryMaterializationStore;
};

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

async function reduceInSession(run: SessionRun) {
  return await reduceSessionBackedState({
    openStateSession: async (roots: MaterializeSessionOpen, options: { readonly workspace: MaterializationWorkspacePort }) =>
      await StateSession.open({ ...roots, store: run.store, codec: cborCodec, geometry: GEOMETRY, workspace: options.workspace }),
    materializations: run.materializations ?? new InMemoryMaterializationStore(),
    coordinate: new MaterializationCoordinate({ frontier: new Map([['seed', 'f'.repeat(40)]]), ceiling: null }),
    patches: (run.patches ?? []).map((entry) => new PatchEntry(entry)),
    baseState: run.base,
    ...(run.roots === undefined ? {} : { roots: run.roots }),
    receipts: false,
    wantDiff: false,
    ...(run.admission === undefined ? {} : { admission: run.admission }),
  });
}

function ownedBase(): WarpState {
  const seed = seeded(['user:alice', 'user:bob']);
  return apply(seed, written(writer('bob', seed).attachReference(ALICE, SLOT_NAME, owned('team/child'))));
}

function removalRefusal(state: WarpState): string | null {
  try {
    writer('mallory', state).removeNode('user:alice');
  } catch (error) {
    return error instanceof ReferenceOwnershipError ? error.refusal.reason : 'other';
  }
  return null;
}

describe('a reducer session that starts from a state with graph references (#819)', () => {
  it('refuses a base that holds an owned fact while the gate is closed, and opens no workspace for it (F-14)', async () => {
    const materializations = new InMemoryMaterializationStore();
    const openWorkspace = vi.spyOn(materializations, 'openWorkspace');

    await expect(reduceInSession({ store: new InMemoryTrieStore(), base: ownedBase(), materializations }))
      .rejects.toMatchObject(ADMISSION_CLOSED);
    expect(openWorkspace).not.toHaveBeenCalled();
  });

  it('keeps an owned fact of the base under the open policy, and a builder over the result still refuses the owner removal', async () => {
    const base = ownedBase();
    expect(removalRefusal(base)).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);

    const reduced = await reduceInSession({ store: new InMemoryTrieStore(), base, admission: OPEN_ADMISSION });

    expect(summary(reduced.state, [ALICE])).toEqual(summary(base, [ALICE]));
    expect(reduced.state.references.facts().size).toBe(1);
    expect(removalRefusal(reduced.state)).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
  });

  it('keeps a live value of the base', async () => {
    const seed = seeded(['user:alice']);
    const base = apply(seed, written(writer('bob', seed).attachReference(ALICE, SLOT_NAME, live('team/live'))));

    const reduced = await reduceInSession({ store: new InMemoryTrieStore(), base });

    expect(summary(reduced.state, [ALICE])).toEqual(summary(base, [ALICE]));
    expect(summary(reduced.state, [ALICE])).toContain('slot live team/live');
  });

  it('keeps the owned fact under the open policy when the session reduces later patches over the base', async () => {
    const base = ownedBase();
    const later = written(writer('carol', base).addNode('user:carol'));

    const reduced = await reduceInSession({ store: new InMemoryTrieStore(), base, patches: [later], admission: OPEN_ADMISSION });

    expect(summary(reduced.state, [ALICE])).toEqual(summary(apply(base, later), [ALICE]));
    expect(removalRefusal(reduced.state)).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
  });

  it('keeps the owned fact under the open policy through a resume from the retained roots of a seeded session', async () => {
    const store = new InMemoryTrieStore();
    const seededRun = await reduceInSession({ store, base: ownedBase(), admission: OPEN_ADMISSION });
    const roots = materializationSessionOpen(seededRun.roots);
    if (roots === null) { throw new Error('the session left no reopenable roots'); }

    const resumed = await reduceInSession({ store, base: seededRun.state, roots, admission: OPEN_ADMISSION });

    expect(resumed.state.references.facts().size).toBe(1);
    expect(removalRefusal(resumed.state)).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
  });

  it('gives the result its own references: a later change to the result does not reach the base', async () => {
    const base = ownedBase();
    const reduced = await reduceInSession({ store: new InMemoryTrieStore(), base, admission: OPEN_ADMISSION });

    reduced.state.references.writeLive(apply(base, written(writer('dave', base).attachReference(node('user:bob'), SLOT_NAME, live('team/other'))))
      .references.liveRegisters()[0]!);

    expect(base.references.liveRegisters()).toHaveLength(0);
    expect(reduced.state.references.liveRegisters()).toHaveLength(1);
  });
});
