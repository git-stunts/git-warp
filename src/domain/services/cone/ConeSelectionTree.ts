import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionDirectoryAddress from '../../retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../retained/SelectionDirectoryBucket.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute, { DIRECTORY_RADIX } from '../../retained/SelectionDirectoryRoute.ts';
import type ConeRecordKey from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

export type ConeSelectionDirectoryRecord = SelectionDirectoryBranch | SelectionDirectoryBucket;
export type SelectionRecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

type SelectionUpdate = {
  readonly chunk: OrdinalChunk;
  readonly apply: (current: SelectionDirectoryEntry | null) => SelectionDirectoryEntry;
};
type RoutedUpdate = SelectionUpdate & { readonly route: string };
type EntryOnRoute = { readonly entry: SelectionDirectoryEntry; readonly route: string };
type SubtreeUpdate = {
  readonly root: ConeSelectionDirectoryRecord;
  readonly records: ConeSelectionDirectoryRecord[];
};

/** Changes the occupied prefixes touched by a patch and opens nodes at one fixed cone root. */
export default class ConeSelectionTree {
  readonly #source: SelectionRecordSource;

  constructor(source: SelectionRecordSource) {
    this.#source = source;
    Object.freeze(this);
  }

  async update(
    address: SelectionDirectoryAddress, before: ConeSelectionDirectoryRecord | null, updates: readonly SelectionUpdate[],
  ): Promise<ConeSelectionDirectoryRecord[]> {
    const routed = updates.map((update) => ({ ...update, route: SelectionDirectoryRoute.of(update.chunk, address.order) }));
    const updated = await this.#update(address, before, routed);
    return updated.records;
  }

  async #update(address: SelectionDirectoryAddress, before: ConeSelectionDirectoryRecord | null, updates: readonly RoutedUpdate[]): Promise<SubtreeUpdate> {
    if (before instanceof SelectionDirectoryBranch) {
      return await this.#updateBranch(before, updates);
    }
    return changedBucket(address, before, updates);
  }

  async #updateBranch(before: SelectionDirectoryBranch, changes: readonly RoutedUpdate[]): Promise<SubtreeUpdate> {
    const { address } = before;
    const prefix = changes.reduce((shared, change) => commonPrefix(shared, change.route, address.path.length), before.fork.path);
    const fork = address.at(prefix);
    if (prefix === before.fork.path) {
      return await this.#updateChildren(before, groupByDigit(changes, prefix.length));
    }
    return await this.#replaceFork(before, fork, groupByDigit(changes, prefix.length));
  }

  async #replaceFork(
    before: SelectionDirectoryBranch, fork: SelectionDirectoryAddress, groups: ReadonlyMap<number, RoutedUpdate[]>,
  ): Promise<SubtreeUpdate> {
    const oldDigit = digitAt(before.fork.path, fork.path.length);
    const relocated = new SelectionDirectoryBranch(fork.child(oldDigit), before.fork.path, before.counts);
    const records: ConeSelectionDirectoryRecord[] = [relocated];
    const counts = Array.from({ length: DIRECTORY_RADIX }, () => 0);
    counts[oldDigit] = relocated.chunkCount;
    for (const [digit, changes] of groups) {
      const prior = digit === oldDigit ? relocated : null;
      const address = fork.child(digit);
      const changed = await this.#update(address, prior, changes);
      for (const record of changed.records) {
        records.push(record);
      }
      counts[digit] = changed.root.chunkCount;
    }
    // A rewrite at the relocated address supersedes its initial value in the staged set.
    const updated = new Map(records.map((record) => [record.key().toString(), record]));
    const root = new SelectionDirectoryBranch(before.address, fork.path, counts);
    return { root, records: [root, ...updated.values()] };
  }

  async #updateChildren(before: SelectionDirectoryBranch, groups: ReadonlyMap<number, RoutedUpdate[]>): Promise<SubtreeUpdate> {
    const children = [...groups].map(([digit, changes]) => ({ digit, changes, address: before.fork.child(digit) }));
    const keys = children.filter(({ digit }) => before.has(digit)).map(({ address }) => address.key());
    const snapshot = await this.#source(keys);
    const records: ConeSelectionDirectoryRecord[] = [];
    const counts = [...before.counts];
    for (const { digit, address, changes } of children) {
      const prior = before.has(digit) ? requireNode(snapshot, address, before.countAt(digit)) : null;
      const changed = await this.#update(address, prior, changes);
      for (const record of changed.records) {
        records.push(record);
      }
      counts[digit] = changed.root.chunkCount;
    }
    if (counts.some((count, digit) => count !== before.countAt(digit))) {
      const root = new SelectionDirectoryBranch(before.address, before.fork.path, counts);
      return { root, records: [...records, root] };
    }
    return { root: before, records };
  }
}

function changedBucket(
  address: SelectionDirectoryAddress, before: SelectionDirectoryBucket | null, updates: readonly RoutedUpdate[],
): SubtreeUpdate {
  const sorted = applyUpdates(before?.entries ?? [], updates);
  if (sorted.length <= address.capacity) {
    return revisedBucket(address, before, sorted);
  }
  const routed = sorted.map((entry) => ({ entry, route: SelectionDirectoryRoute.of(entry.chunk, address.order) }));
  const records = build(address, routed);
  return { root: records[0], records };
}

function revisedBucket(
  address: SelectionDirectoryAddress, before: SelectionDirectoryBucket | null, entries: readonly SelectionDirectoryEntry[],
): SubtreeUpdate {
  const root = new SelectionDirectoryBucket(address, entries);
  return { root, records: before?.equals(root) === true ? [] : [root] };
}

function applyUpdates(stored: readonly SelectionDirectoryEntry[], updates: readonly RoutedUpdate[]): SelectionDirectoryEntry[] {
  const entries = new Map(stored.map((entry) => [entry.chunk.toString(), entry]));
  for (const { chunk, apply } of updates) {
    const id = chunk.toString();
    entries.set(id, apply(entries.get(id) ?? null));
  }
  return [...entries.values()].sort((left, right) => left.chunk.compare(right.chunk));
}

export function readNode(snapshot: ConeRecordSnapshot, address: SelectionDirectoryAddress): ConeSelectionDirectoryRecord | null {
  const record = snapshot.get(address.key());
  if (record === null) {
    return null;
  }
  if (record instanceof SelectionDirectoryBranch || record instanceof SelectionDirectoryBucket) {
    return record;
  }
  throw corrupt('Selection directory key names a different kind of record', address);
}

export function requireNode(snapshot: ConeRecordSnapshot, address: SelectionDirectoryAddress, expected: number): ConeSelectionDirectoryRecord {
  const record = readNode(snapshot, address);
  if (record === null) {
    throw corrupt('Selection directory branch names a child whose record is absent', address);
  }
  if (record.chunkCount !== expected) {
    throw corrupt('Selection directory child count differs from its branch', address);
  }
  return record;
}

export function requireMatchingRootCounts(hash: ConeSelectionDirectoryRecord, ordered: ConeSelectionDirectoryRecord): void {
  if (hash.chunkCount !== ordered.chunkCount) {
    throw corrupt('Selection directory roots disagree on chunk count', hash.address);
  }
  if (hash instanceof SelectionDirectoryBucket && ordered instanceof SelectionDirectoryBucket) {
    requireSameBucketChunks(hash, ordered);
    return;
  }
  if (!areValidBranchRoots(hash, ordered)) {
    throw corrupt('Selection directory roots have inconsistent shape', hash.address);
  }
}

function requireSameBucketChunks(hash: SelectionDirectoryBucket, ordered: SelectionDirectoryBucket): void {
  if (hash.entries.map((entry) => entry.chunk.toString()).join('\0')
    !== ordered.entries.map((entry) => entry.chunk.toString()).join('\0')) {
    throw corrupt('Selection directory root buckets disagree on chunks', hash.address);
  }
}

function areValidBranchRoots(hash: ConeSelectionDirectoryRecord, ordered: ConeSelectionDirectoryRecord): boolean {
  return hash instanceof SelectionDirectoryBranch
    && ordered instanceof SelectionDirectoryBranch
    && hash.chunkCount > hash.address.capacity;
}

/** Builds a new subtree. The first differing digit gives its canonical compressed fork. */
function build(address: SelectionDirectoryAddress, entries: readonly EntryOnRoute[]): [ConeSelectionDirectoryRecord, ...ConeSelectionDirectoryRecord[]] {
  if (entries.length <= address.capacity) {
    return [new SelectionDirectoryBucket(address, entries.map(({ entry }) => entry))];
  }
  const prefix = entries.reduce(
    (shared, { route }, index) => index === 0 ? route : commonPrefix(shared, route, address.path.length),
    address.path,
  );
  const fork = address.at(prefix);
  const groups = groupByDigit(entries, prefix.length);
  const counts = Array.from({ length: DIRECTORY_RADIX }, (_unused, digit) => groups.get(digit)?.length ?? 0);
  const branch = new SelectionDirectoryBranch(address, prefix, counts);
  const children = [...groups].flatMap(([digit, group]) => build(fork.child(digit), group));
  return [branch, ...children];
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
    // The suffix is injective for distinct chunks. Running out of digits means the input is inconsistent.
    throw new ConeRecordError('Selection directory identities exhaust a complete route', { code: 'E_CONE_RECORD_CORRUPT', context: { depth } });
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

function corrupt(message: string, address: SelectionDirectoryAddress): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context: { key: address.key().toString() } });
}
