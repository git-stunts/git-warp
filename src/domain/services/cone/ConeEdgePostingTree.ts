import ConeRecordError from '../../errors/ConeRecordError.ts';
import type EdgePostingAddress from '../../retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../retained/EdgePostingBucket.ts';
import EdgePostingEntry from '../../retained/EdgePostingEntry.ts';
import EdgePostingRoute, { POSTING_RADIX } from '../../retained/EdgePostingRoute.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeRecordKey from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** A node of an edge posting list: a fork or a bucket of edges. */
export type ConeEdgePostingRecord = EdgePostingBranch | EdgePostingBucket;
export type EdgePostingRecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

/** What one fold does to one edge of a posting list. */
export type EdgePostingChange = {
  readonly edgeKey: string;
  /** True when the list named the edge before the fold. */
  readonly listed: boolean;
  /** Whether the edge record is alive after the fold. */
  readonly live: boolean;
};

type RoutedChange = EdgePostingChange & { readonly route: string };
type EntryOnRoute = { readonly entry: EdgePostingEntry; readonly route: string };
type SubtreeUpdate = { readonly root: ConeEdgePostingRecord; readonly records: ConeEdgePostingRecord[] };

/**
 * Changes the nodes of one edge posting list that a patch touches (#1437).
 *
 * A list is a radix-4 trie on the routes of its edges. A subtree of at most
 * `capacity` edges is one bucket; a larger one is a fork at the longest
 * prefix its routes share. The shape is then a function of the listed edges
 * alone, so every fold order writes the same records. An entry is never
 * taken out, so a fork never joins back into a bucket and no record is left
 * behind at an address that the list no longer reaches.
 */
export default class ConeEdgePostingTree {
  readonly #source: EdgePostingRecordSource;

  constructor(source: EdgePostingRecordSource) {
    this.#source = source;
    Object.freeze(this);
  }

  /** The records to write for `changes` to the list rooted at `address`, whose stored root is `before`. */
  async update(
    address: EdgePostingAddress, before: ConeEdgePostingRecord | null, changes: readonly EdgePostingChange[],
  ): Promise<ConeEdgePostingRecord[]> {
    const routed = changes.map((change) => ({ ...change, route: EdgePostingRoute.of(address.list, change.edgeKey) }));
    return (await this.#update(address, before, routed)).records;
  }

  async #update(address: EdgePostingAddress, before: ConeEdgePostingRecord | null, changes: readonly RoutedChange[]): Promise<SubtreeUpdate> {
    return before instanceof EdgePostingBranch ? await this.#updateBranch(before, changes) : changedBucket(address, before, changes);
  }

  async #updateBranch(before: EdgePostingBranch, changes: readonly RoutedChange[]): Promise<SubtreeUpdate> {
    const { address } = before;
    const prefix = changes.reduce((shared, change) => commonPrefix(shared, change.route, address.path.length), before.fork.path);
    const groups = groupByDigit(changes, prefix.length);
    return prefix === before.fork.path ? await this.#updateChildren(before, groups) : await this.#replaceFork(before, prefix, groups);
  }

  /** A new edge leaves the fork's prefix early: the fork moves one level down, under a shorter fork. */
  async #replaceFork(before: EdgePostingBranch, prefix: string, groups: ReadonlyMap<number, RoutedChange[]>): Promise<SubtreeUpdate> {
    const fork = before.address.at(prefix);
    const oldDigit = digitAt(before.fork.path, prefix.length);
    const relocated = new EdgePostingBranch({ address: fork.child(oldDigit), prefix: before.fork.path, entries: before.entries, live: before.live });
    const records = new Map<string, ConeEdgePostingRecord>([[relocated.key().toString(), relocated]]);
    const entries = slots();
    const live = slots();
    entries[oldDigit] = relocated.entryCount;
    live[oldDigit] = relocated.liveCount;
    for (const [digit, changes] of groups) {
      const changed = await this.#update(fork.child(digit), digit === oldDigit ? relocated : null, changes);
      // A rewrite at the relocated address replaces its first value in the staged set.
      changed.records.forEach((record) => records.set(record.key().toString(), record));
      entries[digit] = changed.root.entryCount;
      live[digit] = changed.root.liveCount;
    }
    const root = new EdgePostingBranch({ address: before.address, prefix, entries, live });
    return { root, records: [root, ...records.values()] };
  }

  async #updateChildren(before: EdgePostingBranch, groups: ReadonlyMap<number, RoutedChange[]>): Promise<SubtreeUpdate> {
    const children = [...groups].map(([digit, changes]) => ({ digit, changes, address: before.fork.child(digit) }));
    const stored = await this.#source(children.filter(({ digit }) => before.has(digit)).map(({ address }) => address.key()));
    const records: ConeEdgePostingRecord[] = [];
    const entries = [...before.entries];
    const live = [...before.live];
    for (const { digit, address, changes } of children) {
      const prior = before.has(digit) ? requirePostingNode(stored, address, { entries: before.entriesAt(digit), live: before.liveAt(digit) }) : null;
      const changed = await this.#update(address, prior, changes);
      records.push(...changed.records);
      entries[digit] = changed.root.entryCount;
      live[digit] = changed.root.liveCount;
    }
    const root = new EdgePostingBranch({ address: before.address, prefix: before.fork.path, entries, live });
    return { root, records: [...records, root] };
  }
}

/** The posting node stored at `address`, or null when none is stored. */
export function readPostingNode(snapshot: ConeRecordSnapshot, address: EdgePostingAddress): ConeEdgePostingRecord | null {
  const record = snapshot.get(address.key());
  if (record === null) {
    return null;
  }
  if (record instanceof EdgePostingBranch || record instanceof EdgePostingBucket) {
    return record;
  }
  throw corrupt('Edge posting key names a different kind of record', address);
}

/** The posting node a fork names at `address`, which must hold the counts the fork gives it. */
export function requirePostingNode(
  snapshot: ConeRecordSnapshot, address: EdgePostingAddress, expected: { readonly entries: number; readonly live: number },
): ConeEdgePostingRecord {
  const record = readPostingNode(snapshot, address);
  if (record === null) {
    throw corrupt('Edge posting branch names a child whose record is absent', address);
  }
  if (record.entryCount !== expected.entries || record.liveCount !== expected.live) {
    throw corrupt('Edge posting child counts differ from its branch', address);
  }
  return record;
}

function changedBucket(address: EdgePostingAddress, before: EdgePostingBucket | null, changes: readonly RoutedChange[]): SubtreeUpdate {
  const entries = applyChanges(address, before?.entries ?? [], changes);
  if (entries.length <= address.capacity) {
    const root = new EdgePostingBucket(address, entries);
    return { root, records: [root] };
  }
  const records = build(address, entries.map((entry) => ({ entry, route: EdgePostingRoute.of(address.list, entry.edgeKey) })));
  return { root: records[0], records };
}

/**
 * The entries of a bucket after `changes`, in edge key order. A fold that
 * says the list named an edge that the bucket does not hold, or the reverse,
 * read an index that disagrees with the edge records.
 */
function applyChanges(address: EdgePostingAddress, stored: readonly EdgePostingEntry[], changes: readonly RoutedChange[]): EdgePostingEntry[] {
  const entries = new Map(stored.map((entry) => [entry.edgeKey, entry]));
  for (const { edgeKey, listed, live } of changes) {
    if (entries.has(edgeKey) !== listed) {
      throw corrupt('Edge posting list disagrees with the edge record about a listed edge', address);
    }
    entries.set(edgeKey, new EdgePostingEntry({ edgeKey, live }));
  }
  return [...entries.values()].sort((left, right) => compareStrings(left.edgeKey, right.edgeKey));
}

/** Builds a new subtree. The first differing digit gives its compressed fork. */
function build(address: EdgePostingAddress, entries: readonly EntryOnRoute[]): [ConeEdgePostingRecord, ...ConeEdgePostingRecord[]] {
  if (entries.length <= address.capacity) {
    return [new EdgePostingBucket(address, entries.map(({ entry }) => entry))];
  }
  const prefix = entries.reduce(
    (shared, { route }, position) => (position === 0 ? route : commonPrefix(shared, route, address.path.length)),
    address.path,
  );
  const fork = address.at(prefix);
  const groups = groupByDigit(entries, prefix.length);
  const children = [...groups].map(([digit, group]) => ({ digit, records: build(fork.child(digit), group) }));
  const entryCounts = slots();
  const liveCounts = slots();
  for (const { digit, records: [child] } of children) {
    entryCounts[digit] = child.entryCount;
    liveCounts[digit] = child.liveCount;
  }
  const branch = new EdgePostingBranch({ address, prefix, entries: entryCounts, live: liveCounts });
  return [branch, ...children.flatMap(({ records }) => records)];
}

function slots(): number[] {
  return Array.from({ length: POSTING_RADIX }, () => 0);
}

function groupByDigit<T extends { readonly route: string }>(values: readonly T[], depth: number): ReadonlyMap<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const value of values) {
    const digit = digitAt(value.route, depth);
    const group = groups.get(digit) ?? [];
    group.push(value);
    groups.set(digit, group);
  }
  return groups;
}

function digitAt(route: string, depth: number): number {
  const digit = route[depth];
  if (digit === undefined) {
    // No route is a prefix of another. Running out of digits means the input is inconsistent.
    throw new ConeRecordError('Edge posting routes exhaust a complete route', { code: 'E_CONE_RECORD_CORRUPT', context: { depth } });
  }
  return Number(digit);
}

function commonPrefix(left: string, right: string, start: number): string {
  let end = start;
  while (end < left.length && left[end] === right[end]) {
    end += 1;
  }
  return left.slice(0, end);
}

function corrupt(message: string, address: EdgePostingAddress): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context: { key: address.key().toString() } });
}
