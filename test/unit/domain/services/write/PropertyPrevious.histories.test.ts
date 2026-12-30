/**
 * #1334: the links of concurrent histories. Each writer has its own clone,
 * pulls the view of another clone at random, and writes one property. The link
 * comes from the captured cone basis, and the expected link comes from the
 * causal past that the test records apart from the cone.
 */
import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeWriteBasis from '../../../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../../../src/domain/services/cone/ConeWriteTargets.ts';
import ObservedWriteFrontier from '../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../src/domain/types/ObservedWriterHead.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import { compareEventIds, EventId } from '../../../../../src/domain/utils/EventId.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'g';
const TARGETS = new ConeWriteTargets({ nodes: [], edges: [], registerNodes: ['x'] });
const WRITERS = ['a1', 'b1', 'c1', 'd1'];
const SEEDS = [1, 2, 3, 4, 5, 6];
const WRITES = 14;

/** A repeatable source of choices below a bound. */
function choices(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * bound);
  };
}

type Write = { readonly sha: string; readonly past: ReadonlySet<string>; readonly previous: readonly EventId[]; readonly event: EventId; readonly clears: boolean };
type Clone = { readonly feed: MemoryConeFeed; readonly seen: Set<string> };

async function link(feed: MemoryConeFeed): Promise<readonly EventId[]> {
  return await linkAt(ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: LANE }));
}

/** The link after a fold of whole chains in the order of `writers`: one advance folds its writers in name order, so each chain gets its own. */
async function linkInOrder(chains: MemoryConeFeed['chains'], writers: readonly string[]): Promise<readonly EventId[]> {
  const feed = new MemoryConeFeed(LANE);
  const cone = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: LANE });
  for (const writer of writers) {
    const chain = chains.get(writer);
    if (chain === undefined) { throw new Error(`expected a chain of ${writer}`); }
    feed.chains.set(writer, chain);
    await cone.advance();
  }
  expect(feed.ranges.map((range) => range.writerId)).toEqual(writers);
  return await linkAt(cone);
}

async function linkAt(cone: ConeLaneBasis): Promise<readonly EventId[]> {
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
  const captured = await ConeWriteBasis.capture({ reader: cone.reader, basis, targets: TARGETS, policy: 'warn' });
  const previous = captured.nodePropertyPrevious('x', 'k');
  if (previous === undefined) { throw new Error('expected a link'); }
  return previous;
}

function pull(into: Clone, from: Clone): void {
  for (const [writer, chain] of from.feed.chains) {
    if (chain.length > (into.feed.chains.get(writer)?.length ?? 0)) { into.feed.chains.set(writer, [...chain]); }
  }
  for (const sha of from.seen) { into.seen.add(sha); }
}

/** The writes of `seen` that no other write of `seen` saw. */
function maximal(seen: ReadonlySet<string>, writes: ReadonlyMap<string, Write>): string[] {
  return [...seen].filter((sha) => ![...seen].some((other) => writes.get(other)?.past.has(sha) === true)).sort();
}

/** The write of `shas` that is last in event order: the one a replay of them ends with. */
function lastOf(shas: Iterable<string>, writes: ReadonlyMap<string, Write>): string | undefined {
  return [...shas].map((sha) => writes.get(sha) as Write).sort((left, right) => compareEventIds(right.event, left.event))[0]?.sha;
}

/** The first writes in `basis` that a walk over the links from `from` meets on each path. */
function walk(from: readonly EventId[], basis: ReadonlySet<string>, writes: ReadonlyMap<string, Write>): Set<string> {
  const met = new Set<string>();
  let level = from.map((event) => event.patchSha);
  for (let step = 0; level.length > 0; step += 1) {
    expect(step).toBeLessThanOrEqual(WRITES);
    level.filter((sha) => basis.has(sha)).forEach((sha) => met.add(sha));
    const outside = level.filter((sha) => !basis.has(sha));
    level = [...new Set(outside.flatMap((sha) => (writes.get(sha) as Write).previous.map((event) => event.patchSha)))];
  }
  return met;
}

/** Every causal past that a write or two writes together give. */
function bases(writes: ReadonlyMap<string, Write>): ReadonlySet<string>[] {
  const pasts = [...writes.values()].map((write) => new Set([...write.past, write.sha]));
  return pasts.flatMap((left) => pasts.map((right) => new Set([...left, ...right])));
}

/** The link over every chain of `clones`, which a fold in writer order and a fold in the reverse order give alike. */
async function mergedLink(clones: readonly Clone[]): Promise<readonly EventId[]> {
  const all: Clone = { feed: new MemoryConeFeed(LANE), seen: new Set() };
  clones.forEach((clone) => { pull(all, clone); });
  const writers = [...all.feed.chains.keys()].sort();
  const forward = await linkInOrder(all.feed.chains, writers);
  expect(await linkInOrder(all.feed.chains, [...writers].reverse())).toEqual(forward);
  return forward;
}

async function history(seed: number, clearing = false): Promise<{ writes: Map<string, Write>; clones: Clone[] }> {
  const pick = choices(seed);
  const root = new PatchEntry({ sha: 'e'.repeat(40), patch: new Patch({ writer: 'root', lamport: 1, context: {}, ops: [new NodeAdd('x', new Dot('root', 1))] }) });
  const clones = WRITERS.map((): Clone => {
    const feed = new MemoryConeFeed(LANE);
    feed.chains.set('root', [root]);
    return { feed, seen: new Set() };
  });
  const writes = new Map<string, Write>();
  for (let index = 0; index < WRITES; index += 1) {
    const at = pick(clones.length);
    const clone = clones[at] as Clone;
    if (pick(2) === 0) { pull(clone, clones[pick(clones.length)] as Clone); }
    const writer = WRITERS[at] as string;
    const heads = [...clone.feed.chains].map(([name, chain]) => {
      const tip = chain[chain.length - 1] as PatchEntry;
      return ObservedWriterHead.fromEntry(name, tip.sha, tip);
    });
    const observedFrontier = new ObservedWriteFrontier(LANE, heads);
    const previous = await link(clone.feed);
    const sha = (index + 1).toString(16).padStart(40, '0');
    const clears = clearing && pick(3) === 0;
    const lamport = observedFrontier.maxLamport() + 1;
    const patch = new Patch({
      writer, lamport, context: {}, observedFrontier,
      ops: [clears ? new PropertyClear({ node: 'x', key: 'k', previous }) : new NodePropSet({ node: 'x', key: 'k', value: index, previous })],
    });
    writes.set(sha, { sha, past: new Set(clone.seen), previous, event: new EventId(lamport, writer, sha, 0), clears });
    clone.feed.chains.set(writer, [...(clone.feed.chains.get(writer) ?? []), new PatchEntry({ patch, sha })]);
    clone.seen.add(sha);
  }
  return { writes, clones };
}

describe('previous events of concurrent histories', () => {
  it('names exactly the versions of the causal past that no other version of it saw', async () => {
    const sizes: number[] = [];
    for (const seed of SEEDS) {
      const { writes } = await history(seed);
      for (const write of writes.values()) {
        expect(write.previous.map((event) => event.patchSha).sort()).toEqual(maximal(write.past, writes));
        sizes.push(write.previous.length);
      }
    }
    expect(sizes).toContain(0);
    expect(sizes).toContain(1);
    expect(Math.max(...sizes)).toBeGreaterThan(1);
  });

  it('names in histories with clears each set and each clear that no other write saw (#1669)', async () => {
    let named = 0;
    let overruled = 0;
    for (const seed of SEEDS) {
      const { writes } = await history(seed, true);
      for (const write of writes.values()) {
        const link = write.previous.map((event) => event.patchSha).sort();
        expect(link).toEqual(maximal(write.past, writes));
        const clears = link.filter((sha) => writes.get(sha)?.clears === true);
        named += clears.length;
        overruled += clears.filter((sha) => sha !== lastOf(link, writes)).length;
      }
    }
    expect(named).toBeGreaterThan(0);
    expect(overruled).toBeGreaterThan(0);
  });

  it('gives at every basis the value that a replay gives, in both fold orders (#1669)', async () => {
    let throughClear = 0;
    for (const seed of SEEDS) {
      const { writes, clones } = await history(seed, true);
      const from = await mergedLink(clones);
      throughClear += from.filter((event) => writes.get(event.patchSha)?.clears === true).length;
      for (const basis of bases(writes)) {
        expect(lastOf(walk(from, basis, writes), writes)).toBe(lastOf(basis, writes));
      }
    }
    expect(throughClear).toBeGreaterThan(0);
  });

  it.each([false, true])('reaches every version from the last ones, never loops, and does not depend on the fold order (clears: %s)', async (clearing) => {
    for (const seed of SEEDS) {
      const { writes, clones } = await history(seed, clearing);
      const last = await mergedLink(clones);
      const reached = new Set<string>();
      let level = last.map((event) => event.patchSha);
      for (let step = 0; level.length > 0; step += 1) {
        expect(step).toBeLessThanOrEqual(WRITES);
        level.forEach((sha) => reached.add(sha));
        level = [...new Set(level.flatMap((sha) => (writes.get(sha) as Write).previous.map((event) => event.patchSha)))];
      }
      expect([...reached].sort()).toEqual([...writes.keys()].sort());
    }
  });
});
