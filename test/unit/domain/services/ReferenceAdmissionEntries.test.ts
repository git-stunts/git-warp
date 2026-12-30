/**
 * #1313: every reduction entry of the reducer modules asks the owned-reference
 * policy, and an absent policy is a closed one. The inventory below names each
 * exported function of `JoinReducer.ts` and `JoinReducerSession.ts` as a reduction entry or as not a reduction.
 * An export that the inventory does not name fails the test, so a new
 * reduction entry cannot be added without a driver. Each driver gives the
 * entry a patch with an owned attach and no injected policy; the entry must
 * refuse it with `E_GRAPH_REFERENCE_ADMISSION_CLOSED`. The production gate is
 * open here, as it will be after #821, so an entry that falls back to the production
 * policy fails this suite.
 *
 * Oracle: ruling M6 of #1200 and F-8 of #819. While owned admission is
 * closed, no production path admits an owned attach.
 */

import { describe, expect, it, vi } from 'vitest';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import StateSession from '../../../../src/domain/orset/session/StateSession.ts';
import TrieGeometry from '../../../../src/domain/orset/trie/TrieGeometry.ts';
import * as JoinReducer from '../../../../src/domain/services/JoinReducer.ts';
import * as JoinReducerSession from '../../../../src/domain/services/JoinReducerSession.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import cborCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import { InMemoryTrieStore } from '../../../helpers/trieHelpers.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

vi.mock('../../../../src/domain/graph/reference/OwnedReferenceActivation.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/domain/graph/reference/OwnedReferenceActivation.ts')>();
  // #821 sets the constant; the production gate is built from it when the module loads.
  Object.defineProperty(actual.default, 'CURRENT', { value: actual.default.forState({ open: true }) });
  return { ...actual, OWNED_REFERENCE_ADMISSION_OPEN: true };
});

const ALICE = node('user:alice');
const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

type AttachOp = Written['patch']['ops'][number];

/** A history whose second patch attaches an owned reference; `op` is that attach and `event` its event. */
type History = {
  readonly seed: Written; readonly base: WarpState; readonly attach: Written; readonly op: AttachOp; readonly event: EventId;
};

function history(): History {
  const seed = written(writer('seed', WarpState.empty()).addNode('user:alice'));
  const base = apply(WarpState.empty(), seed);
  const attach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
  const [op] = attach.patch.ops;
  if (op === undefined) {
    throw new TypeError('The attach patch holds no op');
  }
  return { seed, base, attach, op, event: new EventId(attach.patch.lamport, attach.patch.writer, attach.sha, 0) };
}

async function session(): Promise<StateSession> {
  return await StateSession.open({
    nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(), codec: cborCodec, geometry: TrieGeometry.default16way(),
  });
}

/** A session frame that already holds the seed patch. */
async function seededFrame(seed: Written): Promise<JoinReducerSession.ReducerSessionFrame> {
  const frame = new JoinReducerSession.ReducerSessionFrame({
    session: await session(), prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map(),
  });
  await JoinReducerSession.applyFastInSession(frame, seed.patch, seed.sha);
  return frame;
}

/** Runs one entry over the owned attach: `closed` injects no policy, `open` injects the open policy. */
type EntryDriver = {
  readonly closed: (given: History) => unknown;
  readonly open: (given: History) => unknown;
};

const IN_MEMORY_ENTRIES: Readonly<Record<string, EntryDriver>> = {
  applyPatchOp: {
    closed: ({ base, op, event }) => { JoinReducer.applyPatchOp(base.clone(), op, event); },
    open: ({ base, op, event }) => { JoinReducer.applyPatchOp(base.clone(), op, event, OPEN_ADMISSION); },
  },
  applyFast: {
    closed: ({ base, attach }) => JoinReducer.applyFast(base.clone(), attach.patch, attach.sha),
    open: ({ base, attach }) => JoinReducer.applyFast(base.clone(), attach.patch, attach.sha, OPEN_ADMISSION),
  },
  applyWithDiff: {
    closed: ({ base, attach }) => JoinReducer.applyWithDiff(base.clone(), attach.patch, attach.sha),
    open: ({ base, attach }) => JoinReducer.applyWithDiff(base.clone(), attach.patch, attach.sha, OPEN_ADMISSION),
  },
  applyWithReceipt: {
    closed: ({ base, attach }) => JoinReducer.applyWithReceipt(base.clone(), attach.patch, attach.sha),
    open: ({ base, attach }) => JoinReducer.applyWithReceipt(base.clone(), attach.patch, attach.sha, OPEN_ADMISSION),
  },
  join: {
    closed: ({ base, attach }) => JoinReducer.join(base.clone(), attach.patch, attach.sha),
    open: ({ base, attach }) => JoinReducer.join(base.clone(), attach.patch, attach.sha, false, OPEN_ADMISSION),
  },
  reducePatches: {
    closed: ({ base, attach }) => JoinReducer.reducePatches([attach], base),
    open: ({ base, attach }) => JoinReducer.reducePatches([attach], base, { admission: OPEN_ADMISSION }),
  },
};

const SESSION_ENTRIES: Readonly<Record<string, EntryDriver>> = {
  applyFastInSession: {
    closed: async ({ seed, attach }) => { await JoinReducerSession.applyFastInSession(await seededFrame(seed), attach.patch, attach.sha); },
    open: async ({ seed, attach }) => { await JoinReducerSession.applyFastInSession(await seededFrame(seed), attach.patch, attach.sha, OPEN_ADMISSION); },
  },
  applyWithDiffInSession: {
    closed: async ({ seed, attach }) => await JoinReducerSession.applyWithDiffInSession(await seededFrame(seed), attach.patch, attach.sha),
    open: async ({ seed, attach }) => await JoinReducerSession.applyWithDiffInSession(await seededFrame(seed), attach.patch, attach.sha, OPEN_ADMISSION),
  },
  applyWithReceiptInSession: {
    closed: async ({ seed, attach }) => await JoinReducerSession.applyWithReceiptInSession(await seededFrame(seed), attach.patch, attach.sha),
    open: async ({ seed, attach }) => await JoinReducerSession.applyWithReceiptInSession(await seededFrame(seed), attach.patch, attach.sha, OPEN_ADMISSION),
  },
  applyLivenessInSession: {
    closed: async ({ attach }) => { await JoinReducerSession.applyLivenessInSession(await session(), attach.patch, { sha: attach.sha }); },
    open: async ({ attach }) => { await JoinReducerSession.applyLivenessInSession(await session(), attach.patch, { sha: attach.sha, admission: OPEN_ADMISSION }); },
  },
  reducePatchesInSession: {
    closed: async ({ seed, attach }) => await JoinReducerSession.reducePatchesInSession([attach], await seededFrame(seed)),
    open: async ({ seed, attach }) => await JoinReducerSession.reducePatchesInSession([attach], await seededFrame(seed), { admission: OPEN_ADMISSION }),
  },
};

/** Exported functions of `JoinReducer.ts` that take no patch: state helpers, key codecs, op validators and op classes. */
const IN_MEMORY_NOT_A_REDUCTION: ReadonlySet<string> = new Set([
  'WarpState', 'OpOutcomeResult', 'OpApplied', 'OpSuperseded', 'OpRedundant',
  'encodeEdgeKey', 'decodeEdgeKey', 'encodePropKey', 'encodeEdgePropKey', 'isEdgePropKey',
  'normalizeRawOp', 'lowerCanonicalOp', 'isKnownRawOp', 'isKnownCanonicalOp',
  'createEmptyState', 'cloneState', 'joinStates',
]);

/** Exported functions of `JoinReducerSession.ts` that take no patch: the frame class and the join of two frames. */
const SESSION_NOT_A_REDUCTION: ReadonlySet<string> = new Set(['ReducerSessionFrame', 'joinFrames']);

function exportedFunctions(module: object): string[] {
  return Object.entries(module).filter(([, value]) => typeof value === 'function').map(([name]) => name).sort();
}

/** The exported functions that the inventory does not name. */
function unclassified(module: object, entries: Readonly<Record<string, EntryDriver>>, others: ReadonlySet<string>): string[] {
  return exportedFunctions(module).filter((name) => !(name in entries) && !others.has(name));
}

/** The inventory names that the module no longer exports. */
function stale(module: object, entries: Readonly<Record<string, EntryDriver>>, others: ReadonlySet<string>): string[] {
  const exported = new Set(exportedFunctions(module));
  return [...Object.keys(entries), ...others].filter((name) => !exported.has(name)).sort();
}

describe('the reduction entry inventory names every export of the reducer modules (#1313)', () => {
  it('classifies each exported function of JoinReducer.ts', () => {
    expect(unclassified(JoinReducer, IN_MEMORY_ENTRIES, IN_MEMORY_NOT_A_REDUCTION)).toEqual([]);
    expect(stale(JoinReducer, IN_MEMORY_ENTRIES, IN_MEMORY_NOT_A_REDUCTION)).toEqual([]);
  });

  it('classifies each exported function of JoinReducerSession.ts', () => {
    expect(unclassified(JoinReducerSession, SESSION_ENTRIES, SESSION_NOT_A_REDUCTION)).toEqual([]);
    expect(stale(JoinReducerSession, SESSION_ENTRIES, SESSION_NOT_A_REDUCTION)).toEqual([]);
  });

  it('reports a new export that has no driver', () => {
    const withNewEntry = { ...JoinReducer, applyUnchecked: (): void => undefined };
    expect(unclassified(withNewEntry, IN_MEMORY_ENTRIES, IN_MEMORY_NOT_A_REDUCTION)).toEqual(['applyUnchecked']);
  });
});

describe('every reduction entry refuses an owned attach when no policy is injected (#1313)', () => {
  for (const [name, driver] of Object.entries({ ...IN_MEMORY_ENTRIES, ...SESSION_ENTRIES })) {
    it(`${name} refuses before it applies an op`, async () => {
      await expect((async () => await driver.closed(history()))()).rejects.toMatchObject(ADMISSION_CLOSED);
    });
  }

  for (const [name, driver] of Object.entries({ ...IN_MEMORY_ENTRIES, ...SESSION_ENTRIES })) {
    it(`${name} admits the same patch under an injected open policy`, async () => {
      await expect((async () => { await driver.open(history()); return 'admitted'; })()).resolves.toBe('admitted');
    });
  }

  it('join refuses in receipt mode too', () => {
    const { base, attach } = history();
    expect(() => JoinReducer.join(base.clone(), attach.patch, attach.sha, true)).toThrow(expect.objectContaining(ADMISSION_CLOSED));
    expect(() => JoinReducer.join(base.clone(), attach.patch, attach.sha, true, OPEN_ADMISSION)).not.toThrow();
  });
});
