/**
 * #1520: an obstructed Optic read records the instance detail of its obstruction,
 * the `describe()` text, through the logger port together with the structured cause.
 * The receipt keeps the cause and its read hints and never carries that detail.
 */

import { assert, describe, expect, it, vi } from 'vitest';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeCapturedBasisObstruction from '../../../../../src/domain/services/cone/ConeCapturedBasisObstruction.ts';
import ConeContendedObstruction from '../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeDirectoryCapacityObstruction from '../../../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceMark from '../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecoveryObstruction from '../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSharedDotObstruction from '../../../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeWriterDeletedObstruction from '../../../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import StoredConeBasis from '../../../../../src/domain/services/cone/StoredConeBasis.ts';
import ConeDotPageUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import HistoricalBasisResolver from '../../../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import OwnedReferencePatchObstruction from '../../../../../src/domain/services/OwnedReferencePatchObstruction.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import HistoricalConeReadExecutor from '../../../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import RetainedConeRead from '../../../../../src/domain/services/read/RetainedConeRead.ts';
import type LogFields from '../../../../../src/domain/types/log/LogFields.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import nodeCrypto from '../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import { directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('todos', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 4096, work: 1 }) });
const REQUEST = { observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('todo') };

const RECOVERY = new ConeRecoveryObstruction(new EventId(1, 'bob', SHA_A, 0), 'unavailable');
const OWNED = new ConeOwnedReferenceObstruction(new OwnedReferencePatchObstruction({
  patchSha: SHA_A, writer: 'mallory', lamport: 10, opIndex: 1, reference: owned('team/child'),
}));

// Each kind with the cause and the read hint codes its receipt carries (#1039, #819, #1052).
const KINDS: ReadonlyArray<readonly [string, ConeObstruction, string, readonly string[]]> = [
  ['a shared dot', new ConeSharedDotObstruction({ set: 'node', dot: new Dot('alice', 1), elements: ['note:keep', 'note:drop'], patchSha: SHA_A }), 'cone_shared_dot', []],
  ['contended folds', new ConeContendedObstruction('events', 4), 'cone_contended', ['retry_read']],
  ['an unrecoverable value', RECOVERY, 'cone_recovery', []],
  ['an unavailable historical patch', new HistoricalPatchUnavailableObstruction(RECOVERY), 'E_HISTORICAL_PATCH_UNAVAILABLE', []],
  ['a diverged writer chain', new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: SHA_A, tipSha: SHA_B }), 'cone_writer_diverged', []],
  ['a deleted writer ref', new ConeWriterDeletedObstruction('events', 'alice'), 'E_WRITER_REF_DELETED', []],
  ['unavailable ConeDotPage records', new ConeDotPageUnavailableObstruction({ root: ConeRoot.at(SHA_A), detail: 'missing dot page' }), 'E_CONE_DOT_PAGE_UNAVAILABLE', []],
  ['a full selection directory', new ConeDirectoryCapacityObstruction({
    patchSha: SHA_A,
    overBound: new ConeRecordOverBound({
      key: directoryRoots({ index: SelectionIndex.liveness(), set: 'node' })[0].key(),
      encodedBytes: 5_242_951,
      reason: 'encoded byte length 5242951 exceeds 5242880',
    }),
  }), 'cone_directory_capacity', []],
  ['an owned reference', OWNED, 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', ['await_owned_reference_admission']],
  ['a captured basis that cannot be reconstructed', new ConeCapturedBasisObstruction(), 'captured-traversal-unavailable', []],
];

type Entry = { readonly level: string; readonly message: string; readonly context: LogFields | undefined };

/** Keeps every entry it is given, at any level. */
class RecordingLog extends LoggerPort {
  readonly entries: Entry[] = [];

  override debug(message: string, context?: LogFields): void { this.entries.push({ level: 'debug', message, context }); }
  override info(message: string, context?: LogFields): void { this.entries.push({ level: 'info', message, context }); }
  override warn(message: string, context?: LogFields): void { this.entries.push({ level: 'warn', message, context }); }
  override error(message: string, context?: LogFields): void { this.entries.push({ level: 'error', message, context }); }
  override child(): LoggerPort { return this; }
}

function access(): { authorizeRead(): Promise<WarpReadGrant | WarpAccessDenied> } {
  return { authorizeRead: () => Promise.resolve(GRANT) };
}

function cone(): ConeLaneBasis {
  return ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed: new MemoryConeFeed('graph') });
}

function obstructionLogs(log: RecordingLog): readonly Entry[] {
  return log.entries.filter((entry) => entry.message === 'A read was obstructed');
}

describe('ConeReadExecutor records the instance detail of an obstruction (#1520)', () => {
  it.each(KINDS)('records the detail of %s with its cause, and keeps the detail out of the receipt', async (_label, obstruction, cause, hintCodes) => {
    using acquire = vi.spyOn(ConeLaneBasis.prototype, 'acquireCurrentObservation').mockResolvedValueOnce(obstruction);
    const log = new RecordingLog();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(), cone: () => Promise.resolve(cone()), logger: log });

    const observation = await executor.read(REQUEST);
    const receipt = await observation.receipt;

    expect(acquire).toHaveBeenCalledOnce();
    assert(receipt instanceof FailedObservationReceipt, 'expected a failed receipt');
    expect(receipt.cause).toBe(cause);
    expect(obstructionLogs(log)).toEqual([{
      level: 'warn', message: 'A read was obstructed',
      context: {
        detail: obstruction.describe(), cause, graph: 'graph', observer: 'person:reader', purpose: 'todos:display/v1', question: 'node.presence/v1',
      },
    }]);
    // The receipt keeps its read hints; no hint, cause or other field carries the instance detail.
    expect(receipt.repairHints.map((hint) => hint.code)).toEqual(hintCodes);
    const text = [receipt.cause, ...receipt.repairHints.flatMap((hint) => [hint.code, hint.message])].join('\n');
    expect(text).not.toContain(obstruction.describe());
    expect(JSON.stringify(receipt)).not.toContain(SHA_A);
  });

  it('records the detail of an obstruction of a retained read', async () => {
    const diverged = new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: SHA_A, tipSha: SHA_B });
    using retained = vi.spyOn(ConeLaneBasis.prototype, 'acquireRetainedCurrentObservation').mockResolvedValueOnce(diverged);
    const retention = new RetainedConeRead({
      open: vi.fn<ConstructorParameters<typeof RetainedConeRead>[0]['open']>(), crypto: nodeCrypto,
      record: { encode: vi.fn<() => Uint8Array>(), dependencies: vi.fn<() => []>() },
    });
    const log = new RecordingLog();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(), cone: () => Promise.resolve(cone()), retention, logger: log });

    const receipt = await (await executor.read({ ...REQUEST, retention: 'coordinate' })).receipt;

    expect(retained).toHaveBeenCalledOnce();
    expect(receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged' });
    expect(obstructionLogs(log).map((entry) => entry.context)).toEqual([expect.objectContaining({ detail: diverged.describe(), cause: 'cone_writer_diverged' })]);
  });

  it('still returns its receipt when no logger is configured', async () => {
    using acquire = vi.spyOn(ConeLaneBasis.prototype, 'acquireCurrentObservation').mockResolvedValueOnce(KINDS[0]?.[1] ?? OWNED);
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(), cone: () => Promise.resolve(cone()) });

    const receipt = await (await executor.read(REQUEST)).receipt;

    expect(acquire).toHaveBeenCalledOnce();
    expect(receipt).toMatchObject({ status: 'failed', cause: 'cone_shared_dot' });
  });
});

describe('HistoricalConeReadExecutor records the instance detail of an owned-reference obstruction (#1520)', () => {
  it('records the detail of a held historical basis with its cause', async () => {
    const store = new InMemoryConeRecordStore();
    const resolver = new HistoricalBasisResolver({ lane: 'events', store, verifyLaneRevision: () => Promise.resolve(true) });
    const held = new StoredConeBasis(new ConeBasis({ ...ConeBasis.empty(), ownedReferences: ConeOwnedReferenceMark.HELD }), SHA_B);
    using resolve = vi.spyOn(HistoricalBasisResolver.prototype, 'fromRevision').mockResolvedValueOnce(held);
    const log = new RecordingLog();
    const executor = new HistoricalConeReadExecutor({ graph: 'events', store, access: access(), resolver, logger: log });

    const receipt = await (await executor.read({ ...REQUEST, target: { kind: 'revision', revision: SHA_B } })).receipt;

    expect(resolve).toHaveBeenCalledOnce();
    expect(receipt).toMatchObject({ status: 'failed', cause: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
    const [entry] = obstructionLogs(log);
    expect(obstructionLogs(log)).toHaveLength(1);
    expect(entry?.level).toBe('warn');
    expect(entry?.context).toMatchObject({ cause: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', graph: 'events' });
    expect(entry?.context?.['detail']).toContain(`historical cone basis ${SHA_B}`);
    assert(receipt instanceof FailedObservationReceipt, 'expected a failed receipt');
    expect(receipt.repairHints.map((hint) => hint.code)).toEqual(['await_owned_reference_admission']);
    expect(JSON.stringify(receipt)).not.toContain(SHA_B);
  });

  it('still returns its receipt when no logger is configured', async () => {
    const store = new InMemoryConeRecordStore();
    const resolver = new HistoricalBasisResolver({ lane: 'events', store, verifyLaneRevision: () => Promise.resolve(true) });
    const held = new StoredConeBasis(new ConeBasis({ ...ConeBasis.empty(), ownedReferences: ConeOwnedReferenceMark.HELD }), SHA_B);
    using resolve = vi.spyOn(HistoricalBasisResolver.prototype, 'fromRevision').mockResolvedValueOnce(held);
    const executor = new HistoricalConeReadExecutor({ graph: 'events', store, access: access(), resolver });

    const receipt = await (await executor.read({ ...REQUEST, target: { kind: 'revision', revision: SHA_B } })).receipt;

    expect(resolve).toHaveBeenCalledOnce();
    expect(receipt).toMatchObject({ status: 'failed', cause: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
  });
});
