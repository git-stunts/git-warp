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
  const cone = ConeLaneBasis.ofLane({ store: new InMemoryConeRecordStore(), feed, lane: LANE });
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

/**
 * The versions that a register keeps of `seen`: each set that no other write of
 * `seen` saw, and the last write in event order, which can be a clear. A clear
 * that loses to a concurrent write is not kept.
 */
function kept(seen: ReadonlySet<string>, writes: ReadonlyMap<string, Write>): string[] {
  const last = [...seen].map((sha) => writes.get(sha) as Write).sort((left, right) => compareEventIds(right.event, left.event))[0];
  return maximal(seen, writes).filter((sha) => writes.get(sha)?.clears === false || sha === last?.sha);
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

  it('names in histories with clears each set that no other write saw, and a clear only when it is the last write', async () => {
    let named = 0;
    let lost = 0;
    for (const seed of SEEDS) {
      const { writes } = await history(seed, true);
      for (const write of writes.values()) {
        const link = write.previous.map((event) => event.patchSha).sort();
        expect(link).toEqual(kept(write.past, writes));
        named += link.filter((sha) => writes.get(sha)?.clears === true).length;
        lost += maximal(write.past, writes).length - link.length;
      }
    }
    expect(named).toBeGreaterThan(0);
    expect(lost).toBeGreaterThan(0);
  });

  it('reaches every version from the last ones, never loops, and does not depend on the fold order', async () => {
    for (const seed of SEEDS) {
      const { writes, clones } = await history(seed);
      const merged: Clone = { feed: new MemoryConeFeed(LANE), seen: new Set() };
      const reversed: Clone = { feed: new MemoryConeFeed(LANE), seen: new Set() };
      clones.forEach((clone) => { pull(merged, clone); });
      [...clones].reverse().forEach((clone) => { pull(reversed, clone); });
      const order = [...reversed.feed.chains].reverse();
      reversed.feed.chains.clear();
      order.forEach(([writer, chain]) => reversed.feed.chains.set(writer, chain));
      const last = await link(merged.feed);
      expect(await link(reversed.feed)).toEqual(last);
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
