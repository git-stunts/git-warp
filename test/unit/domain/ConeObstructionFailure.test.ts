import { describe, expect, it } from 'vitest';

import { coneObstructionFailure } from '../../../src/domain/api/ConeObstructionFailure.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeContendedObstruction from '../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeDirectoryCapacityObstruction from '../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordOverBound from '../../../src/domain/services/cone/ConeRecordOverBound.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import type ConeObstruction from '../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import OwnedReferencePatchObstruction from '../../../src/domain/services/OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../../../src/domain/services/OwnedReferenceStateObstruction.ts';
import { fact, owned } from '../../helpers/graphReferenceFixtures.ts';
import ConeRecoveryObstruction from '../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeSharedDotObstruction from '../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeWriterDeletedObstruction, {
  E_WRITER_REF_DELETED,
} from '../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import ConeWriterDivergedObstruction from '../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import HistoricalPatchUnavailableObstruction, {
  E_HISTORICAL_PATCH_UNAVAILABLE,
} from '../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

const OWNED_PATCH = new OwnedReferencePatchObstruction({ patchSha: SHA_A, writer: 'mallory', lamport: 10, opIndex: 1, reference: owned('team/child') });
const OWNED_STATE = new OwnedReferenceStateObstruction({ fact: fact(owned('team/child')), factCount: 1 });
const SHARED_DOT = new ConeSharedDotObstruction({ set: 'node', dot: new Dot('alice', 1), elements: ['note:keep', 'note:drop'], patchSha: SHA_A });

const DIRECTORY_FULL = new ConeDirectoryCapacityObstruction({
  patchSha: SHA_A,
  overBound: new ConeRecordOverBound({
    key: ConeRecordKey.forSelectionDirectoryRoot({ index: SelectionIndex.liveness(), set: 'node' }),
    encodedBytes: 5_242_951,
    reason: 'encoded byte length 5242951 exceeds 5242880',
  }),
});

// Oracle: the receipt reasons and hint codes are the public receipt contract since #1039.
const CASES: ReadonlyArray<readonly [string, ConeObstruction, string, string, string]> = [
  ['a shared dot', SHARED_DOT, 'obstructed', 'cone_shared_dot', 'repair_duplicate_dot'],
  ['an unrecoverable value', new ConeRecoveryObstruction(new EventId(1, 'bob', SHA_A, 0), 'unavailable'), 'obstructed', 'cone_recovery', 'restore_patch_history'],
  ['an unavailable historical patch', new HistoricalPatchUnavailableObstruction(new ConeRecoveryObstruction(new EventId(1, 'bob', SHA_A, 0), 'unavailable')), 'obstructed', E_HISTORICAL_PATCH_UNAVAILABLE, 'restore_patch_history'],
  ['unavailable ConeDotPage records', new ConeDotPageUnavailableObstruction({ root: ConeRoot.at(SHA_A), detail: 'missing dot page' }), 'obstructed', E_CONE_DOT_PAGE_UNAVAILABLE, 'restore_cone_dot_pages'],
  ['a deleted writer ref', new ConeWriterDeletedObstruction('events', 'alice'), 'obstructed', E_WRITER_REF_DELETED, 'restore_deleted_writer_ref'],
  ['contended folds', new ConeContendedObstruction('events', 4), 'underdetermined', 'cone_contended', 'retry_cone_advance'],
  ['a diverged writer chain', new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: SHA_A, tipSha: SHA_B }), 'obstructed', 'cone_writer_diverged', 'rebuild_cone_basis'],
  // Oracle: the #1292 F-1 ruling; a full directory refuses at write time, and a rebuild folds the same history to the same record.
  ['a full selection directory', DIRECTORY_FULL, 'obstructed', 'cone_directory_capacity', 'await_multilevel_directory'],
];

describe('coneObstructionFailure', () => {
  it.each(CASES)('reports %s with its receipt reason and hint code', (_label, obstruction, outcome, reason, hint) => {
    const failure = coneObstructionFailure(obstruction);

    expect({ outcome: failure.outcome, reason: failure.reason, hints: failure.repairHints.map((entry) => entry.code) })
      .toEqual({ outcome, reason, hints: [hint] });
  });

  // Oracle: ruling RQ-1 of PR #1272; every owned-reference refusal surfaces E_GRAPH_REFERENCE_ADMISSION_CLOSED (#819, F-24).
  it.each([
    ['an owned attach in a patch', new ConeOwnedReferenceObstruction(OWNED_PATCH)],
    ['an owned fact in cone records', new ConeOwnedReferenceObstruction(OWNED_STATE)],
  ])('reports %s with the admission code as its cause, and no rebuild hint', (_label, obstruction) => {
    const failure = coneObstructionFailure(obstruction);

    expect({ outcome: failure.outcome, reason: failure.reason, hints: failure.repairHints.map((entry) => entry.code) })
      .toEqual({ outcome: 'obstructed', reason: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', hints: ['await_owned_reference_admission'] });
    expect(failure.repairHints[0]?.message).toContain('Retrying, or rebuilding the cone basis, gives the same result.');
  });

  it('says that a full directory refuses until a directory of more than one level exists, and that a rebuild does not help', () => {
    const [hint] = coneObstructionFailure(DIRECTORY_FULL).repairHints;

    expect(hint?.message).toContain('Retrying, or rebuilding the cone basis, gives the same result.');
    expect(hint?.message).toContain('#1344');
    expect(DIRECTORY_FULL.describe()).toContain('5242951 encoded bytes');
  });

  // Oracle: the #1154 decision; v21 has no public route to a duplicate-dot repair.
  it('says that no supported duplicate-dot repair exists, so a retry does not help', () => {
    const [hint] = coneObstructionFailure(SHARED_DOT).repairHints;

    expect(hint?.message).toContain('No supported duplicate-dot repair exists; a retry gives the same result.');
  });
});
