import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import EdgePostingAddress from '../../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingList from '../../../../../src/domain/retained/EdgePostingList.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeEdgePostingWalk from '../../../../../src/domain/services/cone/ConeEdgePostingWalk.ts';
import { readPostingNode } from '../../../../../src/domain/services/cone/ConeEdgePostingNodes.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import { compareStrings } from '../../../../../src/domain/utils/StringComparison.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1437: a walk of one edge posting list gives the live edges of the list after a position, in
 * edge key order. Oracle: the edges the test wrote and did not remove, filtered and sorted with
 * `compareStrings`. The lists hold more than one bucket of 32, so the walks cross forks.
 */
const GRAPH = 'graph';
const LABELS = ['links', 'cites'] as const;
type Edge = { readonly from: string; readonly to: string; readonly label: string };

/** 150 targets with names of several lengths, so that routes share prefixes of several lengths. */
const TARGETS = Array.from({ length: 150 }, (_unused, index) => `${'t'.repeat(1 + (index % 3))}${String(index).padStart(3, '0')}`);
const EDGES: readonly Edge[] = TARGETS.map((to, index) => ({ from: 'hub', to, label: LABELS[index % 2] ?? 'links' }));
/** Every fourth edge is removed, and so is every late edge to a target that starts with `ttt`: a run of the list. */
const removed = (edge: Edge, index: number): boolean => index % 4 === 0 || (index > 120 && edge.to.startsWith('ttt'));
const LIVE = EDGES.filter((edge, index) => !removed(edge, index));
const keyOf = (edge: Edge): string => encodeEdgeKey(edge.from, edge.to, edge.label);

type Fixture = {
  readonly walk: ConeEdgePostingWalk;
  readonly root: (list: EdgePostingList) => EdgePostingAddress;
  readonly opened: () => number;
  readonly source: (keys: readonly ConeRecordKey[]) => ReturnType<ConeLaneBasis['reader']['records']>;
};

async function fixture(): Promise<Fixture> {
  const feed = new MemoryConeFeed(GRAPH);
  let counter = 0;
  const ops: PatchOp[] = ['hub', ...TARGETS].map((node) => new NodeAdd(node, new Dot('alice', ++counter)));
  const dots = new Map<string, Dot>();
  for (const edge of EDGES) {
    const dot = new Dot('alice', ++counter);
    dots.set(keyOf(edge), dot);
    ops.push(new EdgeAdd({ ...edge, dot }));
  }
  feed.append('alice', ops);
  feed.append('bob', EDGES.filter(removed).map((edge) => new EdgeRemove({ ...edge, observedDots: [Dot.encode(dots.get(keyOf(edge)) ?? new Dot('alice', 1))] })));
  const store = new InMemoryConeRecordStore();
  const lane = ConeLaneBasis.ofLane({ lane: GRAPH, store, feed });
  const basis = await lane.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('expected an open basis');
  }
  let opened = 0;
  const source: Fixture['source'] = async (keys) => {
    opened += keys.length;
    return await lane.reader.records(basis.root, keys);
  };
  return { walk: new ConeEdgePostingWalk(source), root: (list) => EdgePostingAddress.root(list, lane.directory), opened: () => opened, source };
}

async function keys(walked: AsyncGenerator<string, void, undefined>): Promise<string[]> {
  const result: string[] = [];
  for await (const key of walked) {
    result.push(key);
  }
  return result;
}

const liveKeys = (label: string | null, after: string | null): string[] => LIVE
  .filter((edge) => label === null || edge.label === label)
  .map(keyOf)
  .filter((key) => after === null || compareStrings(key, after) > 0)
  .sort(compareStrings);

describe('ConeEdgePostingWalk (#1437)', () => {
  it.each([null, ...LABELS])('gives the live edges of the out list with label %s after every position, in edge key order', async (label) => {
    const { walk, root } = await fixture();
    const list = new EdgePostingList({ direction: 'out', subject: 'hub', label });
    // Every edge of the hub, also removed ones and ones with another label; a target before all and one after all.
    const positions = [null, ...EDGES.map(keyOf), encodeEdgeKey('hub', '!', 'links'), encodeEdgeKey('hub', '~', 'links'), encodeEdgeKey('hub', 't05', 'a')];

    expect(liveKeys(label, null).length).toBeGreaterThan(32);
    for (const after of positions) {
      expect(await keys(walk.live(root(list), after))).toEqual(liveKeys(label, after));
    }
  });

  it('gives the one edge of an in list, and nothing for a list that was never written', async () => {
    const { walk, root } = await fixture();
    const [edge] = LIVE;
    if (edge === undefined) {
      throw new TypeError('expected a live edge');
    }

    expect(await keys(walk.live(root(new EdgePostingList({ direction: 'in', subject: edge.to, label: null })), null))).toEqual([keyOf(edge)]);
    expect(await keys(walk.live(root(new EdgePostingList({ direction: 'in', subject: edge.to, label: edge.label })), keyOf(edge)))).toEqual([]);
    expect(await keys(walk.live(root(new EdgePostingList({ direction: 'out', subject: 'nobody', label: null })), null))).toEqual([]);
  });

  it('opens a record only when the walk reaches it, and no child before the position or without a live edge', async () => {
    const { walk, root, opened } = await fixture();
    const list = new EdgePostingList({ direction: 'out', subject: 'hub', label: null });
    const all = liveKeys(null, null);

    const started = walk.live(root(list), null);
    await started.next();
    const first = opened();
    await keys(walk.live(root(list), null));
    const whole = opened() - first;
    await keys(walk.live(root(list), all[all.length - 2] ?? null));
    const tail = opened() - first - whole;

    // The first edge costs one path of the list; the last edge costs one path, not the list.
    expect(first).toBeLessThan(whole);
    expect(tail).toBeLessThan(whole);
  });

  it('opens only the root of a list in which no edge is live', async () => {
    const feed = new MemoryConeFeed(GRAPH);
    let counter = 0;
    const targets = TARGETS.slice(0, 40);
    const adds = targets.map((to) => new EdgeAdd({ from: 'hub', to, label: 'links', dot: new Dot('alice', ++counter) }));
    feed.append('alice', [...['hub', ...targets].map((node) => new NodeAdd(node, new Dot('alice', ++counter))), ...adds]);
    feed.append('bob', adds.map((add) => new EdgeRemove({ from: add.from, to: add.to, label: add.label, observedDots: [Dot.encode(add.dot)] })));
    const store = new InMemoryConeRecordStore();
    const lane = ConeLaneBasis.ofLane({ lane: GRAPH, store, feed });
    const basis = await lane.advance();
    if (!(basis instanceof ConeBasis)) {
      throw new TypeError('expected an open basis');
    }
    const address = EdgePostingAddress.root(new EdgePostingList({ direction: 'out', subject: 'hub', label: 'links' }), lane.directory);
    const before = store.recordReads;

    const walked = await keys(new ConeEdgePostingWalk(async (wanted) => await lane.reader.records(basis.root, wanted)).live(address, null));

    expect(walked).toEqual([]);
    expect(store.recordReads - before).toBe(1);
    expect(readPostingNode(await lane.reader.records(basis.root, [address.key()]), address)).toBeInstanceOf(EdgePostingBranch);
  });

  it('refuses a child whose counts differ from its fork, and a position at another subject', async () => {
    const { root, source } = await fixture();
    const list = new EdgePostingList({ direction: 'out', subject: 'hub', label: null });
    const top = readPostingNode(await source([root(list).key()]), root(list));
    if (!(top instanceof EdgePostingBranch)) {
      throw new TypeError('expected a forked list');
    }
    // Every child read answers with the root alone, so no child finds its record.
    const tampered = new ConeEdgePostingWalk(async () => await source([root(list).key()]));

    await expect(keys(tampered.live(root(list), null))).rejects.toThrow(ConeRecordError);
    await expect(keys(new ConeEdgePostingWalk(source).live(root(list), encodeEdgeKey('other', 't000', 'links')))).rejects.toThrow(ConeRecordError);
  });
});
