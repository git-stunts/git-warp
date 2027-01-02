import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeDotSet } from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ContentAttachmentProjection from '../../../../../src/domain/services/ContentAttachmentProjection.ts';
import { applyFast } from '../../../../../src/domain/services/JoinReducer.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { createRng } from '../../../../helpers/seededRng.ts';
import selectedIds from '../../../../helpers/selectedIds.ts';

/** The fixed CI seed. A second pass runs when WARP_SELECTION_FUZZ_SEED names another seed. */
const FIXED_SEED = 1293;
const EXTRA_SEED = process.env['WARP_SELECTION_FUZZ_SEED'];
const HISTORIES = 12;
const ORDERS = 3;
const SETS: readonly ConeDotSet[] = ['node', 'edge'];
const SELECTORS = [
  ...['title', 'score', 'kind', '_content', 'never-written'].map((key) => ({ index: SelectionIndex.property(key), criteria: { properties: [key] } })),
  { index: SelectionIndex.content(), criteria: { content: true } },
];
const codec = new ConeRecordCborCodec(new CborCodec());

const SHAPES: ReadonlyArray<{ readonly name: string; readonly shape: ConeHistoryShape }> = [
  { name: 'small dense', shape: { writers: 3, patches: 30, nodes: 3, maxOps: 3, syncChance: 0.5, presence: true } },
  { name: 'wide concurrent', shape: { writers: 5, patches: 40, nodes: 6, maxOps: 4, syncChance: 0.2, presence: true } },
  { name: 'across a block bound', shape: { writers: 3, patches: 30, nodes: 3, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 1_024 - 6 } },
  { name: 'across a chunk bound', shape: { writers: 3, patches: 30, nodes: 3, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 65_536 - 6 } },
];

/** The owners of a full reduction that show each selector, as `<set> <index>`: the reference, independent of the retained records. */
function reduced(state: WarpState): Map<string, string[]> {
  const owners = new Map<string, Set<string>>();
  const show = (index: SelectionIndex, owner: NodeRecord | EdgeRecord): void => {
    const [set, id] = owner instanceof NodeRecord
      ? ['node', owner.id.toString()]
      : ['edge', encodeEdgeKey(owner.from.toString(), owner.to.toString(), owner.typeId.toString())];
    const name = `${set} ${index.toString()}`;
    owners.set(name, (owners.get(name) ?? new Set()).add(id));
  };
  for (const record of state.attachmentRecords()) {
    show(SelectionIndex.property(record.key.toString()), record.owner);
  }
  for (const record of ContentAttachmentProjection.fromState(state)) {
    show(SelectionIndex.content(), record.owner);
  }
  return new Map([...owners].map(([name, ids]) => [name, [...ids].sort()]));
}

/** Every record under a root, as key and encoded bytes. */
function bytesOf(store: InMemoryConeRecordStore, root: ConeRoot): Map<string, string> {
  return new Map(store.allRecords(root).map((record) => [record.key().toString(), Buffer.from(codec.encode(record)).toString('hex')] as const)
    .sort(([left], [right]) => (left < right ? -1 : 1)));
}

type Totals = { selections: number; members: number; emptyBlocks: number };

async function checkRoot(store: InMemoryConeRecordStore, root: ConeRoot, state: WarpState, totals: Totals): Promise<void> {
  const expected = reduced(state);
  for (const set of SETS) {
    for (const { index, criteria } of SELECTORS) {
      const name = `${set} ${index.toString()}`;
      const owners = await selectedIds({ store, root }, set, criteria);
      expect(owners, name).toEqual(expected.get(name) ?? []);
      totals.selections += 1;
      totals.members += owners.length;
    }
  }
}

/** Folds an order one patch at a time, against a full reduction of the same prefix. */
async function foldChecked(order: readonly PatchEntry[], checkEach: boolean, totals: Totals): Promise<Map<string, string>> {
  const store = new InMemoryConeRecordStore();
  const state = WarpState.empty();
  let root = ConeRoot.empty();
  for (const entry of order) {
    const session = new ConeFoldSession({ store, root, flushRecords: 3 });
    expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
    applyFast(state, entry.patch, entry.sha);
    if (checkEach) {
      await checkRoot(store, root, state, totals);
    }
  }
  await checkRoot(store, root, state, totals);
  totals.emptyBlocks += store.allRecords(root).filter((record) =>
    record instanceof OrdinalBitmapBlock && record.index.isPresence() && record.cardinality === 0).length;
  return bytesOf(store, root);
}

const seeds = [FIXED_SEED, ...(EXTRA_SEED === undefined ? [] : [Number.parseInt(EXTRA_SEED, 10)])];

describe('presence oracle (#816 S3, #1293): the property and content indexes equal a full reduction, and every fold order writes the same records', () => {
  for (const seed of seeds) {
    for (const { name, shape } of SHAPES) {
      it(`equals the reduction at every root, and the bytes at an equal frontier: ${name}, seed ${String(seed)}`, async () => {
        const totals: Totals = { selections: 0, members: 0, emptyBlocks: 0 };
        for (let run = 0; run < HISTORIES; run += 1) {
          const history = new ConeHistoryGenerator(seed + run, shape).generate();
          const rng = createRng((seed + run) ^ 0x1293);
          const first = await foldChecked(interleave(rng, history.chains), true, totals);
          for (let order = 1; order < ORDERS; order += 1) {
            expect(await foldChecked(interleave(rng, history.chains), false, totals), `records across fold orders, seed ${String(seed + run)}`).toEqual(first);
          }
        }
        expect(totals.members).toBeGreaterThan(0);
        expect(totals.emptyBlocks).toBeGreaterThan(0);
      }, 120_000);
    }
  }
});
