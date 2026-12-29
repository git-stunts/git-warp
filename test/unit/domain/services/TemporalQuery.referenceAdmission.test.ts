/**
 * #1313: the temporal query replay runs the owned-reference admission step
 * under the policy that its runtime injects. Before, the replay always used
 * the production policy, whatever policy the host had.
 *
 * Oracle: the canonical fold (`reducePatches`) under the same policy. With
 * the gate closed it refuses the history (`E_GRAPH_REFERENCE_ADMISSION_CLOSED`,
 * #819 F-8) and a starting state that holds an owned fact (#819 F-14). Under
 * an injected open policy it admits both.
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
type History = { readonly patches: Written[]; readonly withOwned: WarpState; readonly ownedLamport: number };

function history(): History {
  const seed = written(writer('seed', WarpState.empty()).addNode('user:alice'));
  const base = apply(WarpState.empty(), seed);
  const attach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
  const withOwned = apply(base, attach);
  const later = written(writer('carol', withOwned).addNode('user:dave'));
  return { patches: [seed, attach, later], withOwned, ownedLamport: attach.patch.lamport };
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

describe('temporal replay admits its checkpoint start as a saved state (#1313)', () => {
  function withCheckpoint(given: History, admission?: typeof OPEN_ADMISSION): TemporalQuery {
    return new TemporalQuery({
      loadAllPatches: () => Promise.resolve(given.patches),
      loadCheckpoint: () => Promise.resolve({ state: given.withOwned, maxLamport: given.ownedLamport }),
      ...(admission === undefined ? {} : { admission }),
    });
  }

  it('refuses a checkpoint start that holds an owned fact, although no later patch attaches one', async () => {
    const given = history();
    const temporal = withCheckpoint(given);
    await expect(temporal.always('user:alice', exists, { since: given.ownedLamport })).rejects.toMatchObject(ADMISSION_CLOSED);
    await expect(temporal.eventually('user:dave', exists, { since: given.ownedLamport })).rejects.toMatchObject(ADMISSION_CLOSED);
  });

  it('starts from the same checkpoint under an injected open policy', async () => {
    const given = history();
    const temporal = withCheckpoint(given, OPEN_ADMISSION);
    await expect(temporal.always('user:alice', exists, { since: given.ownedLamport })).resolves.toBe(true);
    await expect(temporal.eventually('user:dave', exists, { since: given.ownedLamport })).resolves.toBe(true);
  });

  it('does not admit a checkpoint that the query does not start from', async () => {
    const given = history();
    const tooNew = new TemporalQuery({
      loadAllPatches: () => Promise.resolve([given.patches[0]!]),
      loadCheckpoint: () => Promise.resolve({ state: given.withOwned, maxLamport: given.ownedLamport }),
    });
    await expect(tooNew.always('user:alice', exists, { since: 1 })).resolves.toBe(true);
  });
});
