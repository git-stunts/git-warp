import { describe, expect, it, vi } from 'vitest';
import type LogFields from '../../../../../src/domain/types/log/LogFields.ts';
import LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import { GitStorage } from '../../../../../index.ts';
import { bindWarpStorage, resolveConeWrites } from '../../../../../src/application/WarpStorageRegistry.ts';
import MessageCodecError from '../../../../../src/domain/errors/MessageCodecError.ts';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import type ObservationAttempt from '../../../../../src/domain/services/custody/ObservationAttempt.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../src/domain/services/custody/ObservationBudget.ts';
import type ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationCustodyService from '../../../../../src/domain/services/custody/ObservationCustodyService.ts';
import ObservationDependencyClaim from '../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationRefused from '../../../../../src/domain/services/custody/ObservationRefused.ts';
import ObservationUnretained from '../../../../../src/domain/services/custody/ObservationUnretained.ts';
import ObservationWritePremise from '../../../../../src/domain/services/custody/ObservationWritePremise.ts';
import ObservationAdmitted from '../../../../../src/domain/services/custody/ObservationAdmitted.ts';
import RetainedObservation from '../../../../../src/domain/services/custody/RetainedObservation.ts';
import IndeterminateWriteReceipt from '../../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import ConeWriteRecovery from '../../../../../src/domain/services/write/ConeWriteRecovery.ts';
import ConeWriteSettlement from '../../../../../src/domain/services/write/ConeWriteSettlement.ts';
import WriteAttemptListing from '../../../../../src/domain/services/write/WriteAttemptListing.ts';
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WritePublicationProbe from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import ConcurrentValue from '../../../../../src/domain/api/ConcurrentValue.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import RegisterPlurality from '../../../../../src/domain/api/RegisterPlurality.ts';
import UnretainedWriteReceipt from '../../../../../src/domain/api/UnretainedWriteReceipt.ts';
import type WriteRace from '../../../../../src/domain/api/WriteRace.ts';
import { writeRaceOf } from '../../../../../src/domain/services/write/writeRaceOf.ts';
import { buildWriteAttemptRef } from '../../../../../src/domain/utils/WriteAttemptRefLayout.ts';
import { buildWriterRef } from '../../../../../src/domain/utils/RefLayout.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { createGitCasPatchStorage } from '../../../../../src/ports/CommitMessageCodecPort.ts';
import type CommitMessageCodecPort from '../../../../../src/ports/CommitMessageCodecPort.ts';
import type CodecPort from '../../../../../src/ports/CodecPort.ts';
import type ObservationCustodyCodecPort from '../../../../../src/ports/ObservationCustodyCodecPort.ts';
import GitWriteAttemptJournalAdapter, { type WriteAttemptHistory } from '../../../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import CustodyAcknowledged from '../../../../../src/domain/services/custody/CustodyAcknowledged.ts';
import CustodyEvidence from '../../../../../src/domain/services/custody/CustodyEvidence.ts';
import CustodyIndeterminate from '../../../../../src/domain/services/custody/CustodyIndeterminate.ts';
import CustodyRefused from '../../../../../src/domain/services/custody/CustodyRefused.ts';
import ObservationCustodyPage from '../../../../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationPrepared from '../../../../../src/domain/services/custody/ObservationPrepared.ts';
import ObservationRecord from '../../../../../src/domain/services/custody/ObservationRecord.ts';
import ObservationSettlementPage from '../../../../../src/domain/services/custody/ObservationSettlementPage.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { narrowed, sources } from '../../../../helpers/ObservationCustodyFixture.ts';
import { ScriptedCustody, ScriptedSupport, inspectionAt } from '../../../../helpers/ScriptedObservationPorts.ts';
import WriteRecoveryFixture from '../../../../helpers/WriteRecoveryFixture.ts';
import WriteRecoveryCustody from '../../../../helpers/WriteRecoveryCustody.ts';
import InMemoryGraphAdapter from '../../../../helpers/InMemoryGraphAdapter.ts';
import StubbedWriteAttemptJournal, { type WriteAttemptJournalStubs } from '../../../../helpers/StubbedWriteAttemptJournal.ts';
import type CodecValue from '../../../../../src/domain/types/codec/CodecValue.ts';

const ATTEMPT = new ObservationAttemptId('a'.repeat(32));
const DIGEST = new ObservationDigest('b'.repeat(64));
const OID = 'c'.repeat(40);
const PARENT = 'd'.repeat(40);

function bindings(writePremise: ObservationWritePremise | null): ObservationBindings {
  return new ObservationBindings({
    basis: OID, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
    budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [],
    dependencies: ObservationDependencyClaim.NONE, writePremise,
  });
}

/** Alice's patch for the attempt right after `PARENT`, at the tip of her chain in the fixture's history. */
async function ownPatchIn(fixture: WriteRecoveryFixture): Promise<string> {
  const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
    kind: 'patch', graph: 'g', writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle('asset:own-patch'),
    storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: ATTEMPT.value,
  });
  const own = await fixture.history.commitNode({ message, parents: [PARENT] });
  await fixture.history.updateRef(buildWriterRef('g', 'alice'), own);
  return own;
}

function recordOf(predecessor: string | null = PARENT): WriteAttemptRecord {
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(ATTEMPT, bindings(new ObservationWritePremise({ intents: DIGEST, writerId: 'alice', predecessor }))),
    admission: 'derived', races: [], occurrences: [], savedAt: 1,
  });
}

function probe(fields: {
  readonly tip?: string | null;
  readonly parents?: readonly string[];
  readonly decode?: () => object;
}): WritePublicationProbe {
  const decodePatch = fields.decode ?? (() => ({ graph: 'g', writer: 'alice', publicationAttempt: ATTEMPT.value }));
  return new WritePublicationProbe({
    graph: 'g',
    messages: { decodePatch } as unknown as CommitMessageCodecPort,
    history: {
      readRef: () => Promise.resolve(fields.tip === undefined ? OID : fields.tip),
      getNodeInfo: (sha) => Promise.resolve({ sha, message: 'm', author: 'a', date: 'd', parents: [...(fields.parents ?? [PARENT])] }),
      firstParentsSince: () => Promise.resolve([OID]),
      isAncestor: () => Promise.resolve(true),
    },
  });
}

describe('writeRaceOf', () => {
  it('names who raced on a register, without what they wrote', () => {
    const race = writeRaceOf(new RegisterPlurality({
      subject: 'doc', key: 'title', overflow: 1, causality: 'observed',
      winner: new ConcurrentValue({ writer: 'alice', value: 'mine' }),
      siblings: [new ConcurrentValue({ writer: 'bob', value: 'a' }), new ConcurrentValue({ writer: 'bob', value: 'b' })],
    }));

    expect(race).toMatchObject({ kind: 'register', subject: 'doc', key: 'title', writers: ['bob'], overflow: 1 });
    expect(JSON.stringify(race)).not.toContain('mine');
  });

  it('names who removed a raced node or edge', () => {
    const lifecycle = (element: ConstructorParameters<typeof LifecyclePlurality>[0]['element']): WriteRace => writeRaceOf(new LifecyclePlurality({
      element, removedBy: ['bob'], editedBy: ['alice'], overflow: 0, causality: 'observed',
    }));

    expect(lifecycle({ kind: 'node', subject: 'doc' })).toMatchObject({ kind: 'lifecycle', subject: 'doc', key: null, writers: ['bob'] });
    expect(lifecycle({ kind: 'edge', from: 'a', to: 'b', label: 'l' }).subject).toBe('a>b:l');
  });
});

describe('WriteAttemptRecord', () => {
  it('refuses a preparation that is not a write', () => {
    expect(() => new WriteAttemptRecord({
      preparation: new ObservationPreparation(ATTEMPT, bindings(null)), admission: 'derived', races: [], occurrences: [], savedAt: 1,
    })).toThrow('write premise');
  });
});

describe('WritePublicationProbe', () => {
  it('proves only the attempt that names itself on its predecessor', async () => {
    await expect(probe({}).proves(OID, recordOf())).resolves.toBe(true);
    await expect(probe({ parents: [] }).proves(OID, recordOf())).resolves.toBe(false);
    await expect(probe({ parents: [PARENT, OID] }).proves(OID, recordOf())).resolves.toBe(false);
    await expect(probe({ decode: () => ({ graph: 'g', writer: 'bob', publicationAttempt: ATTEMPT.value }) }).proves(OID, recordOf())).resolves.toBe(false);
    await expect(probe({ decode: () => ({ graph: 'other', writer: 'alice', publicationAttempt: ATTEMPT.value }) }).proves(OID, recordOf())).resolves.toBe(false);
    await expect(probe({ decode: () => ({ graph: 'g', writer: 'alice' }) }).proves(OID, recordOf())).resolves.toBe(false);
  });

  it('calls an undecodable commit not its own, and does not hide any other failure', async () => {
    const undecodable = probe({ decode: () => { throw new MessageCodecError('bad'); } });
    await expect(undecodable.proves(OID, recordOf())).resolves.toBe(false);
    const broken = probe({ decode: () => { throw new Error('boom'); } });
    await expect(broken.proves(OID, recordOf())).rejects.toThrow('boom');
  });

  it('finds nothing without a tip, at its predecessor, or past a chain that never reaches it', async () => {
    await expect(probe({ tip: null }).locate(recordOf())).resolves.toEqual({ kind: 'none' });
    await expect(probe({ tip: PARENT }).locate(recordOf())).resolves.toEqual({ kind: 'none' });
    await expect(probe({ parents: [] }).locate(recordOf())).resolves.toEqual({ kind: 'none' });
    const endless = probe({ parents: [OID] });
    await expect(endless.locate(recordOf())).resolves.toEqual({ kind: 'none' });
  });

  it('tells its own commit from another that took its place', async () => {
    await expect(probe({}).locate(recordOf())).resolves.toEqual({ kind: 'own', commit: OID });
    await expect(probe({ decode: () => ({ graph: 'g', writer: 'alice', publicationAttempt: 'f'.repeat(32) }) }).locate(recordOf())).resolves.toEqual({ kind: 'other', commit: OID });
  });
});

describe('ConeWriteSettlement', () => {
  const attempt = {} as ObservationAttempt;

  function settlement(
    settled: () => Promise<object>,
    options: { readonly logger?: LoggerPort; readonly failure?: Error; readonly unmarkable?: boolean } = {},
  ): { readonly settling: ConeWriteSettlement; readonly finalize: ReturnType<typeof vi.fn>; readonly markReported: ReturnType<typeof vi.fn> } {
    const finalize = vi.fn(() => Promise.reject(options.failure ?? new Error('journal went away')));
    const markReported = vi.fn(() => (options.unmarkable === true ? Promise.reject(new Error('journal went away')) : Promise.resolve(true)));
    return {
      finalize,
      markReported,
      settling: new ConeWriteSettlement({
        graph: 'g',
        ...(options.logger === undefined ? {} : { logger: options.logger }),
        custody: { settle: settled } as unknown as ObservationCustodyService,
        journal: new StubbedWriteAttemptJournal({ finalize, markReported }),
      }),
    };
  }

  it('reports an unretained write however custody fails, keeping a record worth repeating', async () => {
    const { settling, finalize } = settlement(() => Promise.reject(new Error('boom')));
    const receipt = await settling.settle({ attempt, record: recordOf(), commit: OID });

    expect(receipt).toBeInstanceOf(UnretainedWriteReceipt);
    expect(receipt instanceof UnretainedWriteReceipt ? receipt.retention : '').toBe('settlement-unacknowledged');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('finalizes the outcome when custody can never hold this core, even if finalizing fails', async () => {
    const { settling, finalize } = settlement(() => Promise.resolve(new ObservationUnretained(attempt, 'evidence-too-large')));
    const receipt = await settling.settle({ attempt, record: recordOf(), commit: OID });

    expect(receipt instanceof UnretainedWriteReceipt ? receipt.retention : '').toBe('evidence-too-large');
    expect(finalize).toHaveBeenCalledOnce();
  });

  it.each([
    ['keeps the commit on the record', false],
    ['answers the same when the commit cannot be kept on the record', true],
  ] as const)('answers a settlement conflict as indeterminate with the verified commit, finalizes nothing, and %s (#1074 review F-27(1))', async (_case, unmarkable) => {
    // Finalization would fail here too: an honest conflict must not depend on whether it could be kept.
    const { settling, finalize, markReported } = settlement(() => Promise.resolve(new ObservationUnretained(attempt, 'settlement-conflict')), { unmarkable });
    const receipt = await settling.settle({ attempt, record: recordOf(), commit: OID });

    expect(receipt).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(receipt instanceof IndeterminateWriteReceipt ? [receipt.requirement, receipt.publication?.toString() ?? null, 'outcome' in receipt] : null)
      .toEqual(['retention-unavailable', OID, false]);
    expect(finalize).not.toHaveBeenCalled();
    expect(markReported).toHaveBeenCalledWith(recordOf().attemptId, OID);
  });

  it.each([
    ['a typed failure, as a warning with its code', new WarpError('ledger contended', 'E_WRITE_OUTCOME_LEDGER_CONTENDED'), 'warn'],
    ['a defect, as an error', new TypeError('broken'), 'error'],
  ] as const)('does not hide a finalization that fails after publication: the logger hears %s (#1074 review F-3)', async (_case, failure, level) => {
    const logger = new RecordingLogger();
    const { settling } = settlement(() => Promise.resolve(new ObservationUnretained(attempt, 'evidence-too-large')), { logger, failure });

    const receipt = await settling.settle({ attempt, record: recordOf(), commit: OID });

    expect(receipt instanceof UnretainedWriteReceipt ? receipt.retention : '').toBe('evidence-too-large');
    expect(logger.heard).toEqual([[level, expect.objectContaining({ graph: 'g', attempt: recordOf().attemptId.value })]]);
  });

  it('calls any other settlement answer unacknowledged', async () => {
    const { settling } = settlement(() => Promise.resolve(new ObservationRefused('contention')));
    const receipt = await settling.settle({ attempt, record: recordOf(), commit: OID });

    expect(receipt instanceof UnretainedWriteReceipt ? receipt.retention : '').toBe('settlement-unacknowledged');
  });

  it('refuses a Coordinate whose text custody cannot have issued', () => {
    const { settling } = settlement(() => Promise.resolve({}));
    const coordinate = { toString: () => 'nope' } as ObservationCoordinate;
    expect(() => settling.retained({ record: recordOf(), commit: OID }, coordinate)).toThrow(WarpError);
  });
});

describe('write attempt storage', () => {
  it('reserves its ref segment so no graph can collide with it', () => {
    expect(buildWriteAttemptRef('g', ATTEMPT.value)).toBe(`refs/warp-local/g/write-attempts/${ATTEMPT.value}`);
    expect(() => buildWriteAttemptRef('write-attempts', ATTEMPT.value)).toThrow('reserved');
  });

  it('refuses a storage bound without cone write capabilities', () => {
    const storage = GitStorage.at('.');
    bindWarpStorage(storage, { history: {} as never, runtimeStorage: {} as never });
    expect(() => resolveConeWrites(storage)).toThrow('cone write capabilities');
  });
});

describe('GitWriteAttemptJournalAdapter', () => {
  it('refuses to read a blob that does not decode as though nothing were saved', async () => {
    const journal = new GitWriteAttemptJournalAdapter({
      graph: 'g',
      codec: { decode: () => { throw new Error('not cbor'); } } as unknown as CodecPort,
      custodyCodec: {} as ObservationCustodyCodecPort,
      history: { readRef: () => Promise.resolve(OID), readBlob: () => Promise.resolve(new Uint8Array()) } as unknown as WriteAttemptHistory,
    });

    await expect(journal.read(ATTEMPT)).rejects.toThrow('could not be decoded');
  });
});

describe('ConeWriteRecovery', () => {
  function recovery(fields: {
    readonly custody?: object;
    readonly journal: WriteAttemptJournalStubs;
    readonly probe?: WritePublicationProbe;
    readonly clock?: number;
  }): ConeWriteRecovery {
    const custody = fields.custody as ObservationCustodyService;
    const journal = new StubbedWriteAttemptJournal(fields.journal);
    return new ConeWriteRecovery({
      graph: 'g', clock: () => fields.clock ?? 1, custody, journal,
      probe: fields.probe ?? probe({}),
      settlement: new ConeWriteSettlement({ graph: 'g', custody, journal }),
    });
  }

  it('survives a listing that fails, and one record that throws', async () => {
    await expect(recovery({ journal: { list: () => Promise.reject(new Error('no refs')) } }).sweep()).resolves.toBeUndefined();
    const resume = vi.fn(() => Promise.reject(new Error('bad')));
    await expect(recovery({ custody: { resume }, journal: { list: () => Promise.resolve(new WriteAttemptListing({ records: [recordOf(), recordOf()], unsupportedRefs: [] })) } }).sweep()).resolves.toBeUndefined();
    expect(resume).toHaveBeenCalledTimes(2);
  });

  it('finishes an attempt that never held a slot, or was cancelled', async () => {
    for (const [reason, cause] of [['capacity-full', 'retention-capacity-exhausted'], ['cancelled', 'attempt-cancelled']] as const) {
      const answer = await recovery({
        custody: { resume: () => Promise.resolve(new ObservationRefused(reason)) },
        journal: { read: () => Promise.resolve(recordOf()), remove: () => Promise.resolve() },
      }).reconcile('alice', ATTEMPT.value);
      expect(answer).toMatchObject({ cause });
    }
  });

  it('never calls an unarmed attempt unpublished when a record or the chain names its commit', async () => {
    const attempt = { identity: {} } as ObservationAttempt;
    const remove = vi.fn();
    const abandon = vi.fn();
    const run = async (record: WriteAttemptRecord, kind: 'own' | 'none'): Promise<object | null> => await recovery({
      clock: 1e12,
      custody: { resume: () => Promise.resolve(new ObservationAdmitted(attempt, 'reserved')), abandon } as unknown as ObservationCustodyService,
      journal: { read: () => Promise.resolve(record), remove },
      probe: { locate: () => Promise.resolve({ kind, commit: OID }) } as unknown as WritePublicationProbe,
    }).reconcile('alice', ATTEMPT.value);

    expect(await run(recordOf().asReported(OID), 'none')).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(await run(recordOf(), 'own')).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(abandon).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('keeps a record when custody refuses for a reason that may clear', async () => {
    const remove = vi.fn();
    const answer = await recovery({
      custody: { resume: () => Promise.resolve(new ObservationRefused('contention')) },
      journal: { read: () => Promise.resolve(recordOf()), remove },
    }).reconcile('alice', ATTEMPT.value);

    expect(answer).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([
    new CustodyRefused('cancelled'), new CustodyRefused('not-reserved'), new CustodyRefused('contention'),
    new CustodyRefused('not-prepared'), new CustodyIndeterminate(new Error('gone')),
  ])('answers indeterminate and keeps the record when custody answers %o, not not-settled', async (answer) => {
    const port = new ScriptedCustody();
    port.reserved = new CustodyAcknowledged('recovered', 'armed');
    const custody = new ObservationCustodyService({
      custody: new WriteRecoveryCustody(port, { settlement: () => answer }), support: new ScriptedSupport(), codec: new ObservationCustodyCborCodec(codec),
      crypto: new NodeCryptoAdapter(), attempts: { next: () => ATTEMPT },
    });
    const fixture = new WriteRecoveryFixture(custody);
    const saved = recordOf().asReported(OID);
    await fixture.journal.save(saved);

    const settled = await fixture.recovery.reconcile('alice', ATTEMPT.value);

    expect(settled).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(await fixture.journal.read(ATTEMPT)).toEqual(saved);
    expect(port.pages).toEqual([]);
  });

  it('settles from the commit a receipt reported once the chain shows it is the attempt\'s own (#1074 review F-25)', async () => {
    const port = new ScriptedCustody();
    const custodyCodec = new ObservationCustodyCborCodec(codec);
    const custody = new ObservationCustodyService({
      custody: new WriteRecoveryCustody(port, {}), support: new ScriptedSupport(), codec: custodyCodec, crypto: new NodeCryptoAdapter(), attempts: { next: () => ATTEMPT },
    });
    const fixture = new WriteRecoveryFixture(custody);
    const own = await ownPatchIn(fixture);
    const saved = recordOf(PARENT).asReported(own);
    const attempt = narrowed(await custody.resume(ATTEMPT, saved.bindings), ObservationAdmitted).attempt;
    narrowed(await custody.prepare(attempt, sources()), ObservationPrepared);
    expect(port.pages).toHaveLength(1);
    port.evidence.preparation = new CustodyEvidence('prepared', narrowed(port.pages[0] ?? null, ObservationCustodyPage));
    port.reserved = new CustodyAcknowledged('recovered', 'armed');
    port.inspected = inspectionAt('armed');
    port.evidence.settlement = new CustodyRefused('not-settled');
    port.settled = new CustodyRefused('contention');
    await fixture.journal.save(saved);

    const receipt = narrowed(await fixture.recovery.reconcile('alice', ATTEMPT.value), UnretainedWriteReceipt);

    expect(receipt.publication.toString()).toBe(own);
    expect(port.pages).toHaveLength(2);
    const page = narrowed(port.pages[1] ?? null, ObservationCustodyPage);
    const settlement = narrowed(custodyCodec.decodeSettlementPage(page.record()), ObservationSettlementPage);
    const retainedRecord = narrowed(custodyCodec.decodeRecord(settlement.record()), ObservationRecord);
    expect(retainedRecord.publication?.commit).toBe(own);
    expect(await fixture.journal.read(ATTEMPT)).toEqual(saved);
  });

  it('leaves a reported attempt for its caller', async () => {
    const resume = vi.fn();
    await recovery({ custody: { resume }, journal: { list: () => Promise.resolve(new WriteAttemptListing({ records: [recordOf().asReported(null)], unsupportedRefs: [] })) } }).sweep();
    expect(resume).not.toHaveBeenCalled();
  });

  it('stays indeterminate when a settled publication cannot be resolved', async () => {
    const attempt = { identity: {} } as ObservationAttempt;
    const remove = vi.fn();
    const answer = await recovery({
      custody: {
        resume: () => Promise.resolve(new ObservationAdmitted(attempt, 'settled')),
        recoverCoordinate: () => Promise.resolve(new RetainedObservation({} as ObservationCoordinate, new Uint8Array())),
        resolve: () => Promise.resolve({}),
      },
      journal: { read: () => Promise.resolve(recordOf()), remove },
    }).reconcile('alice', ATTEMPT.value);

    expect(answer).toBeInstanceOf(IndeterminateWriteReceipt);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('a saved record that is not a write', () => {
  async function rawJournal(fields: CodecValue): Promise<GitWriteAttemptJournalAdapter> {
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
    await history.updateRef(buildWriteAttemptRef('g', ATTEMPT.value), await history.writeBlob(codec.encode(fields)));
    return new GitWriteAttemptJournalAdapter({ graph: 'g', history, codec, custodyCodec: new ObservationCustodyCborCodec(codec) });
  }

  it('skips a blob it cannot open in a listing, and rejects on a direct read', async () => {
    const journal = new GitWriteAttemptJournalAdapter({
      graph: 'g',
      codec: {} as CodecPort,
      custodyCodec: {} as ObservationCustodyCodecPort,
      history: {
        readRef: () => Promise.resolve(OID),
        readRefTargets: () => Promise.resolve(new Map([['r', OID]])),
        readBlob: () => Promise.reject(new Error('missing object')),
      } as unknown as WriteAttemptHistory,
    });

    expect(await journal.list(4)).toEqual(new WriteAttemptListing({ records: [], unsupportedRefs: [] }));
    await expect(journal.read(ATTEMPT)).rejects.toThrow('missing object');
  });

  it('refuses to read a blob of the wrong shape', async () => {
    const journal = await rawJournal({ shape: 'wrong' });

    await expect(journal.read(ATTEMPT)).rejects.toThrow('could not be decoded');
  });

  it('refuses to read an undecodable preparation', async () => {
    const journal = await rawJournal({
      version: 2, preparation: new Uint8Array(), admission: 'derived', races: [], occurrences: [], savedAt: 1, reported: false, commit: null,
    });

    await expect(journal.read(ATTEMPT)).rejects.toThrow('could not be decoded');
  });

  it('refuses to read it', async () => {
    const journal = await rawJournal({
      version: 2, preparation: new ObservationCustodyCborCodec(codec).encodePreparation(new ObservationPreparation(ATTEMPT, bindings(null))),
      admission: 'derived', races: [], occurrences: [], savedAt: 1, reported: false, commit: null,
    });

    await expect(journal.read(ATTEMPT)).rejects.toThrow('could not be decoded');
  });
});

/** A logger that keeps what it hears, by level. */
class RecordingLogger extends LoggerPort {
  readonly heard: Array<readonly [string, LogFields | undefined]> = [];

  override debug(_message: string, context?: LogFields): void { this.heard.push(['debug', context]); }
  override info(_message: string, context?: LogFields): void { this.heard.push(['info', context]); }
  override warn(_message: string, context?: LogFields): void { this.heard.push(['warn', context]); }
  override error(_message: string, context?: LogFields): void { this.heard.push(['error', context]); }
  override child(): LoggerPort { return this; }
}
