/**
 * #1313: owned-reference admission runs in one step. `ReferenceAdmissionStep`
 * takes the policy that a runtime injects and admits a patch, one op or a
 * saved state before any of them becomes reducer input. It is the only place
 * that resolves an entry with no injected policy to the production policy.
 *
 * Oracle: `ReferenceAdmissionPolicy`, the decision rule that #819 (F-8, F-14)
 * tested. The step must give the same obstruction values and the same typed
 * error (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`) as the policy it runs under.
 */

import { describe, expect, it } from 'vitest';
import ReferenceState from '../../../../src/domain/graph/reference/ReferenceState.ts';
import OwnedReferenceMarkObstruction from '../../../../src/domain/services/OwnedReferenceMarkObstruction.ts';
import OwnedReferencePatchObstruction from '../../../../src/domain/services/OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../../../../src/domain/services/OwnedReferenceStateObstruction.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../../../../src/domain/services/ReferenceAdmissionStep.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const MARKED_BASIS = 'cone basis refs/warp/events/cone/head';

function ownedAttach(base: WarpState): Written {
  return written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
}

function liveAttach(base: WarpState): Written {
  return written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')));
}

/** One patch with a live attach on BOB, then an owned attach on ALICE. */
function mixedAttach(base: WarpState): Written {
  return written(writer('dave', base)
    .attachReference(node('user:bob'), SLOT_NAME, live('team/live'))
    .attachReference(ALICE, 'other', owned('team/child')));
}

describe('ReferenceAdmissionStep resolves the policy of an entry in one place (#1313)', () => {
  it('runs under the production policy when the entry injects none', () => {
    const step = ReferenceAdmissionStep.under(undefined);
    expect(step.policy).toBe(ReferenceAdmissionPolicy.CURRENT);
    expect(ReferenceAdmissionStep.under(undefined)).toBe(step);
    expect(ReferenceAdmissionStep.under(ReferenceAdmissionPolicy.CURRENT)).toBe(step);
  });

  it('runs under the injected policy, and gives one step for one policy', () => {
    const step = ReferenceAdmissionStep.under(OPEN_ADMISSION);
    expect(step.policy).toBe(OPEN_ADMISSION);
    expect(ReferenceAdmissionStep.under(OPEN_ADMISSION)).toBe(step);
    expect(step).not.toBe(ReferenceAdmissionStep.under(undefined));
    expect(Object.isFrozen(step)).toBe(true);
  });

  it('refuses a value that is not a ReferenceAdmissionPolicy', () => {
    // @ts-expect-error a look-alike object is not a ReferenceAdmissionPolicy
    expect(() => ReferenceAdmissionStep.under({ requirePatch: () => undefined, requireState: () => undefined }))
      .toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_INVALID' }));
  });
});

describe('ReferenceAdmissionStep admits a patch before any of its ops is reducer input (#1313)', () => {
  it('throws the typed error for a patch with an owned attach, and names the patch and the op', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = mixedAttach(base);
    expect(() => ReferenceAdmissionStep.under(undefined).admitPatch(entry.patch, entry.sha))
      .toThrow(expect.objectContaining({ ...ADMISSION_CLOSED, context: expect.objectContaining({ patchSha: entry.sha, opIndex: 1 }) }));
  });

  it('admits the same patch under an injected open policy, and a live-only patch with the gate closed', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = mixedAttach(base);
    expect(() => ReferenceAdmissionStep.under(OPEN_ADMISSION).admitPatch(entry.patch, entry.sha)).not.toThrow();
    const liveOnly = liveAttach(base);
    expect(() => ReferenceAdmissionStep.under(undefined).admitPatch(liveOnly.patch, liveOnly.sha)).not.toThrow();
  });

  it('returns the patch obstruction of its policy as a value', () => {
    const base = seeded(['user:alice', 'user:bob']);
    const entry = mixedAttach(base);
    const refused = ReferenceAdmissionStep.under(undefined).refusedPatch(entry.patch, entry.sha);
    expect(refused).toBeInstanceOf(OwnedReferencePatchObstruction);
    expect(refused).toEqual(ReferenceAdmissionPolicy.CURRENT.patchObstruction(entry.patch, entry.sha));
    expect(ReferenceAdmissionStep.under(OPEN_ADMISSION).refusedPatch(entry.patch, entry.sha)).toBeNull();
  });

  it('admits one op at its event: an owned attach is refused, other ops pass', () => {
    const base = seeded(['user:alice']);
    const entry = ownedAttach(base);
    const event = new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, 0);
    expect(() => ReferenceAdmissionStep.under(undefined).admitOp(entry.patch.ops[0], event))
      .toThrow(expect.objectContaining({ ...ADMISSION_CLOSED, context: expect.objectContaining({ patchSha: entry.sha, opIndex: 0 }) }));
    expect(() => ReferenceAdmissionStep.under(OPEN_ADMISSION).admitOp(entry.patch.ops[0], event)).not.toThrow();
    const add = written(writer('carol', base).addNode('user:dave'));
    expect(() => ReferenceAdmissionStep.under(undefined).admitOp(add.patch.ops[0], event)).not.toThrow();
  });
});

describe('ReferenceAdmissionStep admits a saved state before it is a starting state (#1313)', () => {
  it('throws the typed error for references that hold an owned fact', () => {
    const base = seeded(['user:alice']);
    const withOwned = apply(base, ownedAttach(base));
    expect(() => ReferenceAdmissionStep.under(undefined).admitState(withOwned.references)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(() => ReferenceAdmissionStep.under(OPEN_ADMISSION).admitState(withOwned.references)).not.toThrow();
  });

  it('admits live-only and empty references with the gate closed', () => {
    const base = seeded(['user:alice']);
    const withLive = apply(base, liveAttach(base));
    expect(() => ReferenceAdmissionStep.under(undefined).admitState(withLive.references)).not.toThrow();
    expect(() => ReferenceAdmissionStep.under(undefined).admitState(ReferenceState.empty())).not.toThrow();
  });

  it('returns the state obstruction of its policy as a value', () => {
    const base = seeded(['user:alice']);
    const withOwned = apply(base, ownedAttach(base));
    const refused = ReferenceAdmissionStep.under(undefined).refusedState(withOwned.references);
    expect(refused).toBeInstanceOf(OwnedReferenceStateObstruction);
    expect(refused?.toError()).toMatchObject(ADMISSION_CLOSED);
    expect(ReferenceAdmissionStep.under(OPEN_ADMISSION).refusedState(withOwned.references)).toBeNull();
  });

  it('returns the mark obstruction for a saved basis that carries the owned-fact mark', () => {
    const refused = ReferenceAdmissionStep.under(undefined).refusedMark(MARKED_BASIS);
    expect(refused).toBeInstanceOf(OwnedReferenceMarkObstruction);
    expect(refused).toMatchObject({ basis: MARKED_BASIS });
    expect(ReferenceAdmissionStep.under(OPEN_ADMISSION).refusedMark(MARKED_BASIS)).toBeNull();
  });
});
