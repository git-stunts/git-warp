/**
 * PR #1443, Baker Street F-14: a read that a cone obstruction ends keeps the
 * obstruction's structured cause on its failed receipt. Guidance a reader can
 * act on stays a repair hint; storage repair steps are internal diagnostics,
 * so they are not read hints, and the write hint table still holds them.
 */

import { describe, expect, it } from 'vitest';
import { coneObstructionFailure } from '../../../../../src/domain/api/ConeObstructionFailure.ts';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import OwnedReferenceMarkObstruction from '../../../../../src/domain/services/OwnedReferenceMarkObstruction.ts';
import OwnedReferencePatchObstruction from '../../../../../src/domain/services/OwnedReferencePatchObstruction.ts';
import OwnedReferenceStateObstruction from '../../../../../src/domain/services/OwnedReferenceStateObstruction.ts';
import ConeContendedObstruction from '../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeDirectoryCapacityObstruction from '../../../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import type ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecoveryObstruction from '../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSharedDotObstruction from '../../../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeWriterDeletedObstruction from '../../../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeDotPageUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import ObservationReceipts from '../../../../../src/domain/services/read/ObservationReceipts.ts';
import { AWAIT_OWNED_REFERENCE_ADMISSION, RETRY_READ, readObstructionHints } from '../../../../../src/domain/services/read/ReadOperationalFailure.ts';
import { coneObstructionReceipt } from '../../../../../src/domain/services/read/TraversalCaptureOutcome.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import { fact, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const RECEIPTS = new ObservationReceipts(new WarpReadRequest({
  graph: 'events', observer: ObserverIdentity.of('person', 'reader'), purpose: Purpose.of('tasks', 'display', 1),
  question: 'node.presence/v1', subject: 'todo', key: null, budget: null,
}));
const UNRECOVERED = new ConeRecoveryObstruction(new EventId(1, 'bob', SHA_A, 0), 'unavailable');
const DIRECTORY_FULL = new ConeDirectoryCapacityObstruction({
  patchSha: SHA_A,
  overBound: new ConeRecordOverBound({
    key: directoryRoots({ index: SelectionIndex.liveness(), set: 'node' })[0].key(),
    encodedBytes: 5_242_951,
    reason: 'encoded byte length 5242951 exceeds 5242880',
  }),
});
const OWNED_HINT = { code: 'await_owned_reference_admission', message: 'This version cannot read owned graph references.' };
const RETRY_HINT = { code: 'retry_read', message: 'Concurrent changes interrupted the read. Retry the read.' };
type Hints = FailedObservationReceipt['repairHints'];

// Oracle: the causes are the receipt reasons of #1039 and the admission code of #819;
// the read hints are the #1052 rule that no read failure shows basis mechanics.
const CASES: ReadonlyArray<readonly [string, ConeObstruction, string, Hints]> = [
  ['a shared dot', new ConeSharedDotObstruction({ set: 'node', dot: new Dot('alice', 1), elements: ['note:keep', 'note:drop'], patchSha: SHA_A }), 'cone_shared_dot', []],
  ['contended folds', new ConeContendedObstruction('events', 4), 'cone_contended', [RETRY_HINT]],
  ['an unrecoverable value', UNRECOVERED, 'cone_recovery', []],
  ['an unavailable historical patch', new HistoricalPatchUnavailableObstruction(UNRECOVERED), 'E_HISTORICAL_PATCH_UNAVAILABLE', []],
  ['a diverged writer chain', new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: SHA_A, tipSha: SHA_B }), 'cone_writer_diverged', []],
  ['a deleted writer ref', new ConeWriterDeletedObstruction('events', 'alice'), 'E_WRITER_REF_DELETED', []],
  ['unavailable ConeDotPage records', new ConeDotPageUnavailableObstruction({ root: ConeRoot.at(SHA_A), detail: 'missing dot page' }), 'E_CONE_DOT_PAGE_UNAVAILABLE', []],
  ['a full selection directory', DIRECTORY_FULL, 'cone_directory_capacity', []],
  ['an owned attach in a patch', new ConeOwnedReferenceObstruction(new OwnedReferencePatchObstruction({ patchSha: SHA_A, writer: 'mallory', lamport: 10, opIndex: 1, reference: owned('team/child') })), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', [OWNED_HINT]],
  ['an owned fact in cone records', new ConeOwnedReferenceObstruction(new OwnedReferenceStateObstruction({ fact: fact(owned('team/child')), factCount: 1 })), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', [OWNED_HINT]],
  ['an owned-reference mark on a basis', new ConeOwnedReferenceObstruction(new OwnedReferenceMarkObstruction({ basis: 'historical cone basis' })), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', [OWNED_HINT]],
];

describe('coneObstructionReceipt', () => {
  it.each(CASES)('keeps the structured cause of %s on the failed read receipt', (_label, obstruction, cause, hints) => {
    const receipt = coneObstructionReceipt(obstruction, RECEIPTS);

    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(receipt).toMatchObject({ status: 'failed', cause, records: 0, repairHints: hints });
    expect(cause).toBe(coneObstructionFailure(obstruction).reason);
  });

  it.each(CASES)('keeps the storage diagnostic for %s in the write hint table, not in a read hint', (_label, obstruction, _cause, hints) => {
    const diagnostic = coneObstructionFailure(obstruction).repairHints;

    expect(diagnostic).toHaveLength(1);
    expect(hints.map((hint) => hint.message)).not.toContain(diagnostic[0]?.message);
  });
});

describe('readObstructionHints', () => {
  it('names each read hint code as a constant and returns frozen hints', () => {
    expect(AWAIT_OWNED_REFERENCE_ADMISSION).toBe(OWNED_HINT.code);
    expect(RETRY_READ).toBe(RETRY_HINT.code);
    for (const [, obstruction] of CASES) {
      const hints = readObstructionHints(obstruction);
      expect(Object.isFrozen(hints)).toBe(true);
      expect(hints.every((hint) => Object.isFrozen(hint))).toBe(true);
    }
  });
});
