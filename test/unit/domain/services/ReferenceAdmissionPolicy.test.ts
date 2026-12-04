/**
 * #819, Baker Street F-8: ruling M6 of #1200 holds on every production
 * admission path. While `OWNED_REFERENCE_ADMISSION_OPEN` is false, a patch
 * that carries an owned `ReferenceAttach` is refused as a whole before any of
 * its ops is applied, with the same typed obstruction on every path. A test
 * opens the gate only by injecting an open policy.
 */

import { describe, expect, it } from 'vitest';
import OwnedReferenceActivation from '../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceState from '../../../../src/domain/graph/reference/ReferenceState.ts';
import { applyFast, applyWithDiff, applyWithReceipt, reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import OwnedReferencePatchObstruction from '../../../../src/domain/services/OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../../../../src/domain/services/OwnedReferenceStateObstruction.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, summary, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');
const CLOSED = ReferenceAdmissionPolicy.CURRENT;
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

function ownedAttach(base: WarpState): Written {
  return written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
}

/** One patch with a live attach on BOB, then an owned attach on ALICE. */
function mixedAttach(base: WarpState): Written {
  return written(writer('carol', base)
    .attachReference(node('user:bob'), SLOT_NAME, live('team/live'))
    .attachReference(ALICE, 'other', owned('team/child')));
}

describe('ReferenceAdmissionPolicy (#819, F-8)', () => {
  it('is closed in production, because OWNED_REFERENCE_ADMISSION_OPEN is false', () => {
    expect(CLOSED.isOpen).toBe(false);
    expect(ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true })).isOpen).toBe(true);
  });

  it('returns a typed obstruction value for a patch with an owned attach, and names the patch and op', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = mixedAttach(base);
    const obstruction = CLOSED.patchObstruction(entry.patch, entry.sha);
    expect(obstruction).toBeInstanceOf(OwnedReferencePatchObstruction);
    expect(obstruction).toMatchObject({ patchSha: entry.sha, writer: 'carol', opIndex: 1 });
    expect(obstruction?.toError()).toMatchObject({ ...ADMISSION_CLOSED, context: { patchSha: entry.sha, writer: 'carol', opIndex: 1, graph: 'team/child' } });
    expect(OPEN_ADMISSION.patchObstruction(entry.patch, entry.sha)).toBeNull();
  });

  it('admits a patch whose attaches are all live', () => {
    const base = seeded(['user:alice']);
    const entry = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, live('team/live')));
    expect(CLOSED.patchObstruction(entry.patch, entry.sha)).toBeNull();
  });

  it('returns a state obstruction for references that hold an owned fact, and none for live-only references', () => {
    const base = seeded(['user:alice']);
    const withOwned = apply(base, ownedAttach(base));
    expect(CLOSED.stateObstruction(withOwned.references)).toBeInstanceOf(OwnedReferenceStateObstruction);
    expect(CLOSED.stateObstruction(withOwned.references)?.toError()).toMatchObject(ADMISSION_CLOSED);
    expect(OPEN_ADMISSION.stateObstruction(withOwned.references)).toBeNull();
    const withLive = apply(base, written(writer('bob', base).attachReference(ALICE, SLOT_NAME, live('team/live'))));
    expect(CLOSED.stateObstruction(withLive.references)).toBeNull();
    expect(CLOSED.stateObstruction(ReferenceState.empty())).toBeNull();
  });
});

describe('the in-memory reducer refuses owned admission while the gate is closed (local execution, imported history)', () => {
  it('refuses on every apply mode and leaves the state as it was', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = ownedAttach(base);
    const before = summary(base, [ALICE]);
    for (const run of [
      (state: WarpState) => applyFast(state, entry.patch, entry.sha),
      (state: WarpState) => applyWithDiff(state, entry.patch, entry.sha),
      (state: WarpState) => applyWithReceipt(state, entry.patch, entry.sha),
    ]) {
      const state = base.clone();
      expect(() => run(state)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
      expect(summary(state, [ALICE])).toEqual(before);
      expect(state.observedFrontier.get('bob')).toBeUndefined();
    }
    expect(() => reducePatches([entry], base)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
  });

  it('admits neither attach of a patch that holds a live and an owned attach (atomicity)', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = mixedAttach(base);
    const state = base.clone();
    expect(() => applyFast(state, entry.patch, entry.sha)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(summary(state, [ALICE, node('user:bob')])).toEqual(summary(base, [ALICE, node('user:bob')]));
    expect(state.references.isEmpty).toBe(true);
  });

  it('admits the owned attach when an open policy is injected (#821 path)', () => {
    const base = seeded(['user:alice']);
    const entry = ownedAttach(base);
    const state = reducePatches([entry], base, { admission: OPEN_ADMISSION });
    expect(state.references.facts().facts()).toHaveLength(1);
    expect(applyFast(base.clone(), entry.patch, entry.sha, OPEN_ADMISSION).references.facts().facts()).toHaveLength(1);
  });

  it('keeps live references working with the gate closed', () => {
    const base = seeded(['user:alice']);
    const entry = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, live('team/live')));
    expect(summary(reducePatches([entry], base), [ALICE])).toContain('slot live team/live');
  });
});
