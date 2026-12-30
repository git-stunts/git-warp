/**
 * #1313: the temporal query replay runs owned-reference admission
 * under the policy that its runtime injects. Before, the replay always used
 * the production policy, whatever policy the host had.
 *
 * Oracle: the canonical fold (`reducePatches`) under the same policy. With
 * the gate closed it refuses the history (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`,
 * #819 F-8). Under an injected open policy it admits it. The query starts from
 * no saved state (#1336), so the attach is always one of the replayed patches.
 */

import { describe, expect, it } from 'vitest';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { TemporalQuery } from '../../../../src/domain/services/TemporalQuery.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };
const exists = (snapshot: { readonly exists: boolean }): boolean => snapshot.exists;
const never = (): boolean => false;

/** seed (lamport 1) adds alice; attach (2) is an owned attach on alice; later (3) adds dave. */
type History = { readonly patches: Written[]; readonly ownedLamport: number };

function history(): History {
  const seed = written(writer('seed', WarpState.empty()).addNode('user:alice'));
  const base = apply(WarpState.empty(), seed);
  const attach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
  const withOwned = apply(base, attach);
  const later = written(writer('carol', withOwned).addNode('user:dave'));
  return { patches: [seed, attach, later], ownedLamport: attach.patch.lamport };
}

describe('temporal replay admits each patch under the injected policy (#1313)', () => {
  it('control: the canonical fold refuses the history with the gate closed and admits it under the open policy', () => {
    const { patches } = history();
    expect(() => reducePatches(patches)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(reducePatches(patches, undefined, { admission: OPEN_ADMISSION }).references.facts().size).toBe(1);
  });

  it('refuses a history with an owned attach when no policy is injected', async () => {
    const { patches } = history();
    const temporal = new TemporalQuery({ loadAllPatches: () => Promise.resolve(patches) });
    await expect(temporal.always('user:alice', exists)).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(temporal.eventually('user:alice', never)).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('replays the same history under an injected open policy', async () => {
    const { patches } = history();
    const temporal = new TemporalQuery({ loadAllPatches: () => Promise.resolve(patches), admission: OPEN_ADMISSION });
    await expect(temporal.always('user:alice', exists)).resolves.toBe(true);
    await expect(temporal.eventually('user:dave', exists)).resolves.toBe(true);
  });
});

describe('temporal replay admits an owned attach that is before or at `since` (#1313, #1336)', () => {
  it.each([0, 1])('refuses the history when the attach is %i ticks before since', async (distance) => {
    const { patches, ownedLamport } = history();
    const temporal = new TemporalQuery({ loadAllPatches: () => Promise.resolve(patches) });
    const since = ownedLamport + distance;
    await expect(temporal.always('user:alice', exists, { since })).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(temporal.eventually('user:dave', exists, { since })).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it.each([0, 1])('answers under an open policy when the attach is %i ticks before since', async (distance) => {
    const { patches, ownedLamport } = history();
    const temporal = new TemporalQuery({ loadAllPatches: () => Promise.resolve(patches), admission: OPEN_ADMISSION });
    const since = ownedLamport + distance;
    await expect(temporal.always('user:alice', exists, { since })).resolves.toBe(true);
    await expect(temporal.eventually('user:dave', exists, { since })).resolves.toBe(true);
  });

  it('answers with the gate closed when the history has no owned attach', async () => {
    const { patches } = history();
    const temporal = new TemporalQuery({ loadAllPatches: () => Promise.resolve([patches[0]!]) });
    await expect(temporal.always('user:alice', exists, { since: 1 })).resolves.toBe(true);
  });
});
