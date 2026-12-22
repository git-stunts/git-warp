import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import EdgePostingAddress from '../../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBucket from '../../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingList from '../../../../../src/domain/retained/EdgePostingList.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import { readPostingNode, requirePostingNode } from '../../../../../src/domain/services/cone/ConeEdgePostingNodes.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import { compareStrings } from '../../../../../src/domain/utils/StringComparison.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/** Fixed fast-check seed: every run checks the same histories; a failure prints its history seed. */
const ORACLE_SEED = 1437;
const INTERLEAVINGS = 3;
/** Buckets of two edges: the generated lists fork, and a fork moves when a fold order reaches it early. */
const NARROW = new SelectionDirectoryLayout(2);
const SHAPES: ReadonlyArray<{ readonly name: string; readonly runs: number; readonly shape: ConeHistoryShape }> = [
  { name: 'small dense', runs: 60, shape: { writers: 3, patches: 30, nodes: 4, maxOps: 3, syncChance: 0.5 } },
  { name: 'wide concurrent', runs: 30, shape: { writers: 5, patches: 60, nodes: 8, maxOps: 4, syncChance: 0.2 } },
];
const codec = new ConeRecordCborCodec(new CborCodec());

type Totals = { histories: number; lists: number; listed: number; live: number; forks: number };

/** Folds `order` into a fresh trie, committing every `chunk` patches, and returns the final root. */
async function foldAll(store: InMemoryConeRecordStore, order: readonly PatchEntry[], chunk: number): Promise<ConeRoot> {
  let root = ConeRoot.empty();
  for (let start = 0; start < order.length; start += chunk) {
    const session = new ConeFoldSession({ store, root, flushRecords: 7, directory: NARROW });
    for (const entry of order.slice(start, start + chunk)) {
      expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    }
    root = await session.commit();
  }
  return root;
}

/** The entries of one list as `edgeKey` and liveness, in walk order; every child is checked against the counts of its fork. */
async function walk(store: InMemoryConeRecordStore, root: ConeRoot, list: EdgePostingList, totals: Totals): Promise<[string, boolean][]> {
  const entries: [string, boolean][] = [];
  const open = async (address: EdgePostingAddress, expected: { entries: number; live: number } | null): Promise<void> => {
    const snapshot = await store.readRecords(root, [address.key()]);
    const node = expected === null ? readPostingNode(snapshot, address) : requirePostingNode(snapshot, address, expected);
    if (node === null) {
      return;
    }
    if (node instanceof EdgePostingBucket) {
      entries.push(...node.entries.map((listed): [string, boolean] => [listed.edgeKey, listed.live]));
      return;
    }
    totals.forks += 1;
    for (const digit of node.digits()) {
      await open(node.fork.child(digit), { entries: node.entriesAt(digit), live: node.liveAt(digit) });
    }
  };
  await open(EdgePostingAddress.root(list, NARROW), null);
  return entries;
}

const postingBytes = (store: InMemoryConeRecordStore, root: ConeRoot): [string, string][] => store.allRecords(root)
  .filter((record) => record.key().family === 'posting')
  .map((record): [string, string] => [record.key().toString(), codec.encode(record).join(',')])
  .sort(([left], [right]) => compareStrings(left, right));

/**
 * Oracle: a full JoinReducer reduction. A list names exactly the edges of
 * its direction, subject and label that have an add dot, in edge key order,
 * and marks as live exactly the edges that the reduction holds alive.
 */
async function checkHistory(seed: number, shape: ConeHistoryShape, totals: Totals): Promise<void> {
  const history = new ConeHistoryGenerator(seed, shape).generate();
  const chainOrder = [...history.chains.values()].flat();
  const full = reducePatches(chainOrder.map((entry) => ({ patch: entry.patch, sha: entry.sha })));
  const added = [...full.edgeAlive.entries.keys()].sort(compareStrings);
  const lists = new Map(added.flatMap((edgeKey) => EdgePostingList.holding(edgeKey)).map((list) => [list.identity(), list]));
  const rng = createRng(seed ^ 0x1437);
  const stored: [string, string][][] = [];
  for (let run = 0; run < INTERLEAVINGS; run += 1) {
    const store = new InMemoryConeRecordStore();
    const order = interleave(rng, history.chains);
    const root = await foldAll(store, order, rng.nextInt(1, order.length + 1));
    for (const list of lists.values()) {
      const expected = added.filter((edgeKey) => list.holds(edgeKey)).map((edgeKey): [string, boolean] => [edgeKey, full.edgeAlive.contains(edgeKey)]);
      expect(await walk(store, root, list, totals), `list ${list.identity()}, seed ${String(seed)}`).toEqual(expected);
      totals.listed += expected.length;
      totals.live += expected.filter(([, live]) => live).length;
    }
    stored.push(postingBytes(store, root));
    totals.lists += lists.size;
  }
  // The fold order and the commit points do not reach the stored bytes.
  for (const records of stored) {
    expect(records, `stored posting records, seed ${String(seed)}`).toEqual(stored[0]);
  }
  totals.histories += 1;
}

describe('edge posting oracle (#1437): lists against a full reduction', () => {
  for (const { name, runs, shape } of SHAPES) {
    it(`lists every added edge once per list, in order, with its liveness, in every fold order: ${name}`, async () => {
      const totals: Totals = { histories: 0, lists: 0, listed: 0, live: 0, forks: 0 };
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 0x7fffffff }), async (seed) => { await checkHistory(seed, shape, totals); }),
        { seed: ORACLE_SEED, numRuns: runs },
      );
      console.log('EDGE_POSTING_ORACLE', JSON.stringify({ name, shape, ...totals }));
      expect(totals.histories).toBe(runs);
      // The histories must exercise dead entries and forks, or the oracle proves little.
      expect(totals.live).toBeLessThan(totals.listed);
      expect(totals.live).toBeGreaterThan(0);
      expect(totals.forks).toBeGreaterThan(0);
    }, 300_000);
  }
});
