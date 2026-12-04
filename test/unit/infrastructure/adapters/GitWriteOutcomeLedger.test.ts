import { describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import UnsupportedWriteAttemptLayoutError from '../../../../src/domain/errors/UnsupportedWriteAttemptLayoutError.ts';
import WriteAttemptJournalUnavailableError from '../../../../src/domain/errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../../../src/domain/errors/WriteOutcomeTooLargeError.ts';
import ObservationAttemptId from '../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationDependencyClaim from '../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../src/domain/services/custody/ObservationWritePremise.ts';
import FinalizedWriteAttempt from '../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import UnpublishedWriteOutcome from '../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteJournalUsage from '../../../../src/domain/services/write/WriteJournalUsage.ts';
import WriteOutcomeRetention from '../../../../src/domain/services/write/WriteOutcomeRetention.ts';
import { buildWriteAttemptRef, buildWriteOutcomesRef } from '../../../../src/domain/utils/WriteAttemptRefLayout.ts';
import GitWriteAttemptJournalAdapter, { WRITE_OUTCOME_RETENTION, type WriteAttemptHistory } from '../../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import ObservationCustodyCborCodec from '../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import WriteAttemptRecordCodec from '../../../../src/infrastructure/adapters/WriteAttemptRecordCodec.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const custodyCodec = new ObservationCustodyCborCodec(codec);
const LEDGER = buildWriteOutcomesRef('g');
const RETAINED = WRITE_OUTCOME_RETENTION.records;
const OUTCOME = new UnpublishedWriteOutcome('stale-predecessor');

function attemptOf(index: number): string {
  return index.toString(16).padStart(32, '0');
}

function recordOf(index: number, writer = 'alice'): WriteAttemptRecord {
  return recordAt(attemptOf(index), writer, index);
}

function recordAt(attempt: string, writer = 'alice', savedAt = 1): WriteAttemptRecord {
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(attempt), new ObservationBindings({
      basis: 'c'.repeat(40), observer: `writer:${writer}`, question: new ObservationQuestion('q', 1), purpose: 'p',
      budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [], dependencies: ObservationDependencyClaim.NONE,
      writePremise: new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: writer, predecessor: null }),
    })),
    admission: 'derived', races: [], occurrences: [], savedAt,
  });
}

function journalOver(history: InMemoryGraphAdapter, retention?: WriteOutcomeRetention): GitWriteAttemptJournalAdapter {
  return new GitWriteAttemptJournalAdapter({ graph: 'g', history, codec, custodyCodec, ...(retention === undefined ? {} : { retention }) });
}

function fixture(retention?: WriteOutcomeRetention): { readonly history: InMemoryGraphAdapter; readonly journal: GitWriteAttemptJournalAdapter } {
  const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
  return { history, journal: journalOver(history, retention) };
}

async function saveAndFinalize(journal: GitWriteAttemptJournalAdapter, record: WriteAttemptRecord): Promise<FinalizedWriteAttempt> {
  await journal.save(record);
  return await journal.finalize(record, OUTCOME);
}

/**
 * Git's object surface with counted object ids and each tree kept as its mktree text: 4,097
 * finalizations write millions of tree entries, which hashed in-memory objects cannot hold.
 */
function leanHistory(): WriteAttemptHistory {
  const objects = new Map<string, Uint8Array | string>();
  const refs = new Map<string, string>();
  const store = (object: Uint8Array | string): string => {
    const oid = objects.size.toString(16).padStart(40, '0');
    objects.set(oid, object);
    return oid;
  };
  return {
    writeBlob: (content) => Promise.resolve(store(content)),
    readBlob: (oid) => { const blob = objects.get(oid); return blob instanceof Uint8Array ? Promise.resolve(blob) : Promise.reject(new Error(`no blob ${oid}`)); },
    writeTree: (entries) => Promise.resolve(store(entries.join('\n'))),
    readTreeObjectEntries: (oid) => {
      const tree = objects.get(oid);
      return typeof tree !== 'string' ? Promise.reject(new Error(`no tree ${oid}`)) : Promise.resolve(tree === '' ? [] : tree.split('\n').map((line) => {
        const [meta = '', name = ''] = line.split('\t');
        const [mode = '', type = '', entry = ''] = meta.split(' ');
        return { mode, type, oid: entry, name };
      }));
    },
    readRef: (ref) => Promise.resolve(refs.get(ref) ?? null),
    updateRef: (ref, oid) => { refs.set(ref, oid); return Promise.resolve(); },
    deleteRef: (ref) => { refs.delete(ref); return Promise.resolve(); },
    compareAndSwapRef: (ref, next, expected) => {
      if ((refs.get(ref) ?? null) !== expected) {
        return Promise.reject(new Error(`moved ${ref}`));
      }
      refs.set(ref, next);
      return Promise.resolve();
    },
    readRefTargets: (prefix) => Promise.resolve(new Map([...refs].filter(([ref]) => ref.startsWith(prefix)))),
  };
}

describe('the write outcome ledger retains finalized outcomes by finalization order (#1074 decision A)', () => {
  it('evicts the earliest-finalized outcome at 4,097 and keeps a slow attempt created first but finalized last', async () => {
    const journal = new GitWriteAttemptJournalAdapter({ graph: 'g', history: leanHistory(), codec, custodyCodec });
    const slow = recordOf(0);
    await journal.save(slow);
    for (let index = 1; index <= RETAINED; index += 1) {
      await saveAndFinalize(journal, recordOf(index));
    }

    const last = await journal.finalize(slow, OUTCOME);

    expect(last.sequence).toBe(RETAINED + 1);
    expect(await journal.readOutcome(new ObservationAttemptId(attemptOf(1)))).toBeNull();
    expect((await journal.readOutcome(new ObservationAttemptId(attemptOf(2))))?.sequence).toBe(2);
    expect((await journal.readOutcome(slow.attemptId))?.sequence).toBe(RETAINED + 1);
    expect(await journal.usage()).toMatchObject({ pending: 0, finalized: RETAINED, evicted: 1, lastSequence: RETAINED + 1 });
  });

  it('never counts or evicts pending attempts', async () => {
    const { journal } = fixture(new WriteOutcomeRetention({ records: 4, recordBytes: WRITE_OUTCOME_RETENTION.recordBytes, bytes: WRITE_OUTCOME_RETENTION.bytes }));
    const pending = [recordOf(100), recordOf(101), recordOf(102)];
    for (const record of pending) {
      await journal.save(record);
    }
    for (let index = 1; index <= 6; index += 1) {
      await saveAndFinalize(journal, recordOf(index));
    }

    for (const record of pending) {
      expect(await journal.read(record.attemptId)).toEqual(record);
    }
    expect(await journal.usage()).toMatchObject({ pending: 3, finalized: 4, evicted: 2, lastSequence: 6 });
  });

  it('keeps the first outcome and sequence when an attempt is finalized again', async () => {
    const { journal } = fixture();
    const first = await saveAndFinalize(journal, recordOf(1));

    const again = await journal.finalize(recordOf(1), new UnpublishedWriteOutcome('attempt-cancelled'));

    expect(again).toEqual(first);
    expect((await journal.usage()).lastSequence).toBe(1);
  });

  it('accounts retained bytes, within the budget of 4,096 records at the per-record limit', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    await saveAndFinalize(journal, recordOf(2));

    const usage = await journal.usage();
    const sizes = await Promise.all([1, 2].map(async (index) => (await history.readBlob(await blobOf(history, index))).length));
    expect(usage.finalizedBytes).toBe(sizes.reduce((sum, size) => sum + size, 0));
    expect(WRITE_OUTCOME_RETENTION.bytes).toBe(256 * 1024 * 1024);
  });
});

/** The record blob the ledger holds for one attempt, found by its entry in a by-sequence bucket. */
async function blobOf(history: InMemoryGraphAdapter, index: number): Promise<string> {
  for (const bucket of await history.readTreeObjectEntries((await history.readRef(LEDGER)) ?? '')) {
    const entry = bucket.type === 'tree' ? (await history.readTreeObjectEntries(bucket.oid)).find(({ name }) => name.split('.')[1] === attemptOf(index)) : undefined;
    if (entry !== undefined) {
      return entry.oid;
    }
  }
  return '';
}

describe('reads of the write outcome ledger change nothing (#1074 decision A)', () => {
  it('leaves the ledger, its order and its counts as they were after outcome reads, listings and usage', async () => {
    const { history, journal } = fixture();
    await journal.save(recordOf(9));
    for (const index of [3, 1, 2]) {
      await saveAndFinalize(journal, recordOf(index));
    }
    const before = await history.readRef(LEDGER);
    const usage = await journal.usage();

    for (let read = 0; read < 3; read += 1) {
      await journal.readOutcome(new ObservationAttemptId(attemptOf(1)));
      await journal.attemptsOf('alice');
      await journal.list(64);
    }

    expect(await history.readRef(LEDGER)).toBe(before);
    expect(await journal.usage()).toEqual(usage);
    expect(await journal.attemptsOf('alice')).toEqual([attemptOf(9), attemptOf(3), attemptOf(1), attemptOf(2)]);
  });

  it('lists only the named writer, pending first in attempt order, then finalized in finalization order', async () => {
    const { journal } = fixture();
    await journal.save(recordOf(7, 'bob'));
    await journal.save(recordOf(8));
    await saveAndFinalize(journal, recordOf(5, 'bob'));
    await saveAndFinalize(journal, recordOf(4));

    expect(await journal.attemptsOf('bob')).toEqual([attemptOf(7), attemptOf(5)]);
    expect(await journal.attemptsOf('alice')).toEqual([attemptOf(8), attemptOf(4)]);
    expect(await journal.attemptsOf('carol')).toEqual([]);
  });
});

describe('finalization and eviction are one atomic ledger update (#1074 decision A)', () => {
  it('leaves the old ledger and the pending record when the swap is interrupted', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    const before = await history.readRef(LEDGER);
    await journal.save(recordOf(2));
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(new Error('the process died'));

    await expect(journal.finalize(recordOf(2), OUTCOME)).rejects.toThrow('the process died');

    expect(await history.readRef(LEDGER)).toBe(before);
    expect(await journal.readOutcome(recordOf(2).attemptId)).toBeNull();
    expect(await journal.read(recordOf(2).attemptId)).toEqual(recordOf(2));
  });

  it('leaves the old ledger when an interruption falls between the new outcome and its eviction', async () => {
    const { history, journal } = fixture(new WriteOutcomeRetention({ records: 2, recordBytes: WRITE_OUTCOME_RETENTION.recordBytes, bytes: WRITE_OUTCOME_RETENTION.bytes }));
    await saveAndFinalize(journal, recordOf(1));
    await saveAndFinalize(journal, recordOf(2));
    const before = await history.readRef(LEDGER);
    await journal.save(recordOf(3));
    const writeTree = history.writeTree.bind(history);
    let trees = 0;
    vi.spyOn(history, 'writeTree').mockImplementation(async (entries) => {
      trees += 1;
      if (trees === 2) {
        throw new Error('the process died');
      }
      return await writeTree(entries);
    });

    await expect(journal.finalize(recordOf(3), OUTCOME)).rejects.toThrow('the process died');

    expect(await history.readRef(LEDGER)).toBe(before);
    expect((await journal.readOutcome(recordOf(1).attemptId))?.sequence).toBe(1);
    expect(await journal.usage()).toMatchObject({ pending: 1, finalized: 2, evicted: 0, lastSequence: 2 });
  });

  it('keeps the outcome with its sequence when the pending record cannot be removed after the swap', async () => {
    const { history, journal } = fixture();
    await journal.save(recordOf(1));
    vi.spyOn(history, 'deleteRef').mockRejectedValueOnce(new Error('the process died'));

    const finalized = await journal.finalize(recordOf(1), OUTCOME);

    expect(finalized.sequence).toBe(1);
    expect((await journal.readOutcome(recordOf(1).attemptId))?.sequence).toBe(1);
    expect(await history.readRef(buildWriteAttemptRef('g', attemptOf(1)))).not.toBeNull();
  });

  it('retries a swap another process won, giving the next sequence', async () => {
    const { history, journal } = fixture();
    const other = journalOver(history);
    await journal.save(recordOf(1));
    await other.save(recordOf(2));
    const swap = history.compareAndSwapRef.bind(history);
    vi.spyOn(history, 'compareAndSwapRef').mockImplementationOnce(async (ref, next, expected) => {
      await other.finalize(recordOf(2), OUTCOME);
      await swap(ref, next, expected);
    });

    const finalized = await journal.finalize(recordOf(1), OUTCOME);

    expect(finalized.sequence).toBe(2);
    expect((await journal.readOutcome(recordOf(2).attemptId))?.sequence).toBe(1);
  });
});

describe('the write outcome ledger refuses a record over the per-record limit (#1074 decision A)', () => {
  it('throws a typed error at finalization too, keeping the record pending and the ledger unchanged, should a record saved under a larger limit reach it', async () => {
    const { history } = fixture();
    await journalOver(history).save(recordOf(1));
    const journal = journalOver(history, new WriteOutcomeRetention({ records: 4, recordBytes: 64, bytes: 256 }));

    const refused = await journal.finalize(recordOf(1), OUTCOME).then(() => null, (error: unknown) => error);

    expect(refused).toBeInstanceOf(WriteOutcomeTooLargeError);
    expect(refused).toMatchObject({ code: 'E_WRITE_OUTCOME_TOO_LARGE', attempt: attemptOf(1), limit: 64 });
    expect(await history.readRef(LEDGER)).toBeNull();
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(1));
  });

  it('refuses a ledger whose layout this build does not read, never rewriting it', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    const top = await history.readTreeObjectEntries((await history.readRef(LEDGER)) ?? '');
    const rewritten = await history.writeTree(top.map(({ mode, type, oid, name }) => `${mode} ${type} ${oid}\t${name === 'layout.1' ? 'layout.2' : name}`));
    await history.updateRef(LEDGER, rewritten);

    await expect(journal.readOutcome(recordOf(1).attemptId)).rejects.toBeInstanceOf(UnsupportedWriteAttemptLayoutError);
    await journal.save(recordOf(2));
    await expect(journal.finalize(recordOf(2), OUTCOME)).rejects.toBeInstanceOf(UnsupportedWriteAttemptLayoutError);
    expect(await history.readRef(LEDGER)).toBe(rewritten);
  });
});

describe('the reported mark is saved only while the pending record is (#1074 review of #1274)', () => {
  it('does not save a record that another process finalized meanwhile', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));

    expect(await journal.markReported(recordOf(1).attemptId, 'c'.repeat(40))).toBe(false);
    expect(await history.readRef(buildWriteAttemptRef('g', attemptOf(1)))).toBeNull();
  });

  it('does not overwrite a record another process changed between the read and the swap', async () => {
    const { history, journal } = fixture();
    await journal.save(recordOf(1));
    const swap = history.compareAndSwapRef.bind(history);
    vi.spyOn(history, 'compareAndSwapRef').mockImplementationOnce(async (ref, next, expected) => {
      await history.deleteRef(ref);
      await swap(ref, next, expected);
    });

    expect(await journal.markReported(recordOf(1).attemptId, 'c'.repeat(40))).toBe(false);
    expect(await history.readRef(buildWriteAttemptRef('g', attemptOf(1)))).toBeNull();
  });

  it('marks a record still saved, keeping its commit', async () => {
    const { journal } = fixture();
    await journal.save(recordOf(1));

    expect(await journal.markReported(recordOf(1).attemptId, 'c'.repeat(40))).toBe(true);
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(1).asReported('c'.repeat(40)));
    expect(await journal.markReported(recordOf(1).attemptId, 'c'.repeat(40))).toBe(true);
  });
});

describe('write journal usage', () => {
  it('reports an empty journal', async () => {
    expect(await fixture().journal.usage()).toEqual(new WriteJournalUsage({ pending: 0, finalized: 0, finalizedBytes: 0, evicted: 0, lastSequence: 0 }));
  });
});

type TreeLine = { readonly mode: string; readonly type: string; readonly oid: string; readonly name: string };
type TreeEdit = (entries: readonly TreeLine[]) => readonly TreeLine[] | Promise<readonly TreeLine[]>;

/** Writes `tree` again with `edit` applied to its entries, as a corrupting process or another build could. */
async function rewrittenTree(history: InMemoryGraphAdapter, tree: string, edit: TreeEdit): Promise<string> {
  const entries = await edit(await history.readTreeObjectEntries(tree));
  return await history.writeTree(entries.map(({ mode, type, oid, name }) => `${mode} ${type} ${oid}\t${name}`));
}

/** Points the ledger ref at its top tree with `edit` applied. */
async function rewriteLedger(history: InMemoryGraphAdapter, edit: TreeEdit): Promise<void> {
  await history.updateRef(LEDGER, await rewrittenTree(history, (await history.readRef(LEDGER)) ?? '', edit));
}

/** Applies `edit` to the entries of every by-sequence bucket. */
async function rewriteBuckets(history: InMemoryGraphAdapter, edit: TreeEdit): Promise<void> {
  await rewriteLedger(history, async (top) => await Promise.all(top.map(async (entry) => (entry.type !== 'tree' ? entry : {
    ...entry, oid: await rewrittenTree(history, entry.oid, edit),
  }))));
}

/** An entry name with its sequence, attempt, size or writer replaced. */
function renamed(name: string, part: 0 | 1 | 2 | 3, value: string): string {
  return name.split('.').map((field, index) => (index === part ? value : field)).join('.');
}

describe('a ledger update that keeps losing to other processes (#1074 decision A)', () => {
  it('gives up after eight tries with a typed unavailable error and keeps the attempt pending', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    const first = (await history.readRef(LEDGER)) ?? '';
    await saveAndFinalize(journal, recordOf(2));
    const second = (await history.readRef(LEDGER)) ?? '';
    await journal.save(recordOf(3));
    const swaps = vi.spyOn(history, 'compareAndSwapRef').mockImplementation(async (ref) => {
      await history.updateRef(ref, (await history.readRef(ref)) === first ? second : first);
      throw new Error('another process moved the ledger');
    });

    const refused = await journal.finalize(recordOf(3), OUTCOME).then(() => null, (error: unknown) => error);

    expect(refused).toBeInstanceOf(WriteAttemptJournalUnavailableError);
    expect(refused).toMatchObject({ cause: { code: 'E_WRITE_OUTCOME_LEDGER_CONTENDED' } });
    expect(swaps).toHaveBeenCalledTimes(8);
    expect(await journal.read(recordOf(3).attemptId)).toEqual(recordOf(3));
  });
});

describe('the write outcome ledger refuses a ledger it cannot read (#1074 decision A)', () => {
  it('refuses an outcome entry whose blob holds a pending record, another attempt\'s outcome, or another sequence', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    await saveAndFinalize(journal, recordOf(2));
    const pending = await history.writeBlob(new WriteAttemptRecordCodec({ codec, custodyCodec }).encodePending(recordOf(1)));
    const other = await blobOf(history, 2);
    const own = await blobOf(history, 1);
    const pointAt = async (oid: string, sequence = '0000000000000001'): Promise<void> => {
      await rewriteBuckets(history, (names) => names.map((name) => (name.name.split('.')[1] === attemptOf(1) ? { ...name, oid, name: renamed(name.name, 0, sequence) } : name)));
    };

    for (const [oid, sequence] of [[pending, undefined], [other, undefined], [own, '0000000000000003']] as const) {
      await pointAt(oid, sequence);
      await expect(journal.readOutcome(recordOf(1).attemptId)).rejects.toThrow(`holds an unreadable outcome for attempt ${attemptOf(1)}`);
    }
  });

  it.each([
    ['no layout', (top: readonly TreeLine[]): readonly TreeLine[] => top.filter(({ name }) => name !== 'layout.1'), 'names no single layout'],
    ['two layouts', (top: readonly TreeLine[]): readonly TreeLine[] => [...top, ...top.filter(({ name }) => name === 'layout.1').map((entry) => ({ ...entry, name: 'layout.3' }))], 'names no single layout'],
    ['an unknown entry', (top: readonly TreeLine[]): readonly TreeLine[] => [...top, ...top.filter(({ name }) => name === 'layout.1').map((entry) => ({ ...entry, name: 'meta' }))], 'holds an unknown entry meta'],
    ['a blob named as a bucket', (top: readonly TreeLine[]): readonly TreeLine[] => top.map((entry) => (entry.type === 'tree' ? { ...entry, mode: '100644', type: 'blob', oid: top.find(({ type }) => type === 'blob')?.oid ?? '' } : entry)), 'holds an unknown entry 000000000000'],
  ])('refuses a root with %s', async (_case, edit, message) => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    await rewriteLedger(history, edit);

    await expect(journal.readOutcome(recordOf(1).attemptId)).rejects.toThrow(message);
  });

  it('refuses a bucket entry whose name it does not know, or whose sequence lies outside its bucket', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    await rewriteBuckets(history, (names) => names.map((name) => ({ ...name, name: 'not-an-entry' })));
    await expect(journal.attemptsOf('alice')).rejects.toThrow('holds an unknown entry not-an-entry');

    const moved = fixture();
    await saveAndFinalize(moved.journal, recordOf(1));
    await rewriteBuckets(moved.history, (names) => names.map((name) => ({ ...name, name: renamed(name.name, 0, '0000000000000041') })));
    await expect(moved.journal.attemptsOf('alice')).rejects.toThrow('holds a sequence outside it');
  });

  it('refuses a ledger that holds one attempt twice', async () => {
    const { history, journal } = fixture();
    await saveAndFinalize(journal, recordOf(1));
    await rewriteBuckets(history, (names) => [...names, ...names.map((name) => ({ ...name, name: renamed(name.name, 0, '0000000000000002') }))]);

    await expect(journal.usage()).rejects.toBeInstanceOf(AdapterValidationError);
  });

  it('evicts by the sizes its entry names state, so a name that overstates one empties the ledger and stops there', async () => {
    const { history, journal } = fixture(new WriteOutcomeRetention({ records: 4, recordBytes: 4096, bytes: 4 * 4096 }));
    await saveAndFinalize(journal, recordOf(1));
    await rewriteBuckets(history, (names) => names.map((name) => ({ ...name, name: renamed(name.name, 2, (1024 * 1024).toString(16)) })));

    const finalized = await saveAndFinalize(journal, recordOf(2));

    expect(finalized.sequence).toBe(2);
    expect(await journal.readOutcome(recordOf(1).attemptId)).toBeNull();
    expect(await journal.readOutcome(recordOf(2).attemptId)).not.toBeNull();
    expect(await journal.usage()).toMatchObject({ finalized: 1, evicted: 1, lastSequence: 2 });
  });
});

describe('eviction removes a bucket it empties (#1074 decision A)', () => {
  it('keeps no bucket once every sequence in it is evicted', async () => {
    const { history, journal } = fixture(new WriteOutcomeRetention({ records: 1, recordBytes: WRITE_OUTCOME_RETENTION.recordBytes, bytes: WRITE_OUTCOME_RETENTION.bytes }));
    for (let index = 1; index <= 65; index += 1) {
      await saveAndFinalize(journal, recordOf(index));
    }

    const top = await history.readTreeObjectEntries((await history.readRef(LEDGER)) ?? '');
    expect(top.map(({ name }) => name).sort()).toEqual(['000000000001', 'layout.1']);
    expect(await journal.readOutcome(recordOf(64).attemptId)).toBeNull();
    expect(await journal.attemptsOf('alice')).toEqual([attemptOf(65)]);
  });
});

describe('the journal answers past a pending ref it cannot use (#1074 decision A)', () => {
  it('does not mark a pending ref whose blob is no pending record', async () => {
    const { history, journal } = fixture();
    const ref = buildWriteAttemptRef('g', attemptOf(1));
    const garbage = await history.writeBlob(Uint8Array.of(0xff, 0xff));
    await history.updateRef(ref, garbage);

    expect(await journal.markReported(recordOf(1).attemptId, null)).toBe(false);
    expect(await history.readRef(ref)).toBe(garbage);
  });

  it('passes a swap failure through when the pending ref did not move', async () => {
    const { history, journal } = fixture();
    await journal.save(recordOf(1));
    vi.spyOn(history, 'compareAndSwapRef').mockRejectedValueOnce(new Error('disk full'));

    await expect(journal.markReported(recordOf(1).attemptId, null)).rejects.toThrow('disk full');
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(1));
  });

  it('lists no record for a finalized blob found at a pending ref', async () => {
    const { history, journal } = fixture();
    const finalized = await saveAndFinalize(journal, recordOf(1));
    const blob = await history.writeBlob(new WriteAttemptRecordCodec({ codec, custodyCodec }).encodeFinalized(finalized));
    await history.updateRef(buildWriteAttemptRef('g', attemptOf(2)), blob);

    expect((await journal.list(8)).records).toEqual([]);
    expect(await journal.attemptsOf('alice')).toEqual([attemptOf(1)]);
  });
});
