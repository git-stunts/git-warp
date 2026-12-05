import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionDirectoryAddress from '../../retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../retained/SelectionDirectoryBucket.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute from '../../retained/SelectionDirectoryRoute.ts';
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

/** Changes the occupied prefixes touched by a patch and opens nodes at one fixed cone root. */
export default class ConeSelectionTree {
  readonly #source: SelectionRecordSource;

  constructor(source: SelectionRecordSource) {
    this.#source = source;
    Object.freeze(this);
  }

  async update(address: SelectionDirectoryAddress, updates: readonly SelectionUpdate[]): Promise<ConeSelectionDirectoryRecord[]> {
    const before = await this.read(address);
    const routed = updates.map((update) => ({ ...update, route: SelectionDirectoryRoute.of(update.chunk, address.order) }));
    return await this.#update(address, before, routed);
  }

  async read(address: SelectionDirectoryAddress): Promise<ConeSelectionDirectoryRecord | null> {
    return readNode(await this.#source([address.key()]), address);
  }

  async #update(address: SelectionDirectoryAddress, before: ConeSelectionDirectoryRecord | null, updates: readonly RoutedUpdate[]): Promise<ConeSelectionDirectoryRecord[]> {
    if (before instanceof SelectionDirectoryBranch) {
      return await this.#updateBranch(before, updates);
    }
    const entries = new Map(before?.entries.map((entry) => [entry.chunk.toString(), entry]) ?? []);
    for (const { chunk, apply } of updates) {
      const id = chunk.toString();
      entries.set(id, apply(entries.get(id) ?? null));
    }
    const sorted = [...entries.values()].sort((left, right) => left.chunk.compare(right.chunk));
    if (sorted.length <= address.capacity) {
      const bucket = new SelectionDirectoryBucket(address, sorted);
      return before?.equals(bucket) === true ? [] : [bucket];
    }
    const routed = sorted.map((entry) => ({ entry, route: SelectionDirectoryRoute.of(entry.chunk, address.order) }));
    return build(address, routed);
  }

  async #updateBranch(before: SelectionDirectoryBranch, changes: readonly RoutedUpdate[]): Promise<ConeSelectionDirectoryRecord[]> {
    const { address } = before;
    const prefix = changes.reduce((shared, change) => commonPrefix(shared, change.route, address.path.length), before.fork.path);
    const fork = address.at(prefix);
    if (prefix === before.fork.path) {
      return await this.#updateChildren(before, groupByDigit(changes, prefix.length));
    }
    const oldDigit = digitAt(before.fork.path, prefix.length);
    return await this.#replaceFork(before, fork, oldDigit, groupByDigit(changes, prefix.length));
  }

  async #replaceFork(
    before: SelectionDirectoryBranch, fork: SelectionDirectoryAddress, oldDigit: number, groups: ReadonlyMap<number, RoutedUpdate[]>,
  ): Promise<ConeSelectionDirectoryRecord[]> {
    const relocated = new SelectionDirectoryBranch(fork.child(oldDigit), before.fork.path, before.occupied);
    const records: ConeSelectionDirectoryRecord[] = [];
    let occupied = 1 << oldDigit;
    for (const [digit, changes] of groups) {
      const prior = digit === oldDigit ? relocated : null;
      const changed = await this.#update(fork.child(digit), prior, changes);
      // The relocated branch has a fresh address if the recursive update did not write it.
      if (prior !== null && !changed.some((record) => record.key().equals(prior.key()))) {
        records.push(prior);
      }
      records.push(...changed);
      occupied |= 1 << digit;
    }
    if (!groups.has(oldDigit)) {
      records.push(relocated);
    }
    return [new SelectionDirectoryBranch(before.address, fork.path, occupied), ...records];
  }

  async #updateChildren(before: SelectionDirectoryBranch, groups: ReadonlyMap<number, RoutedUpdate[]>): Promise<ConeSelectionDirectoryRecord[]> {
    const children = [...groups].map(([digit, changes]) => ({ digit, changes, address: before.fork.child(digit) }));
    const keys = children.filter(({ digit }) => before.has(digit)).map(({ address }) => address.key());
    const snapshot = keys.length === 0 ? null : await this.#source(keys);
    const records: ConeSelectionDirectoryRecord[] = [];
    let occupied = before.occupied;
    for (const child of children) {
      const prior = snapshot !== null && before.has(child.digit) ? requireNode(snapshot, child.address) : null;
      records.push(...await this.#update(child.address, prior, child.changes));
      occupied |= 1 << child.digit;
    }
    if (occupied !== before.occupied) {
      records.push(new SelectionDirectoryBranch(before.address, before.fork.path, occupied));
    }
    return records;
  }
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

export function requireNode(snapshot: ConeRecordSnapshot, address: SelectionDirectoryAddress): ConeSelectionDirectoryRecord {
  const record = readNode(snapshot, address);
  if (record === null) {
    throw corrupt('Selection directory branch names a child whose record is absent', address);
  }
  return record;
}

/** Builds a new subtree. The first differing digit gives its canonical compressed fork. */
function build(address: SelectionDirectoryAddress, entries: readonly EntryOnRoute[]): ConeSelectionDirectoryRecord[] {
  if (entries.length <= address.capacity) {
    return [new SelectionDirectoryBucket(address, entries.map(({ entry }) => entry))];
  }
  const first = entries[0]?.route ?? address.path;
  const prefix = entries.reduce((shared, { route }) => commonPrefix(shared, route, address.path.length), first);
  const fork = address.at(prefix);
  const groups = groupByDigit(entries, prefix.length);
  const occupied = [...groups.keys()].reduce((mask, digit) => mask | (1 << digit), 0);
  const branch = new SelectionDirectoryBranch(address, prefix, occupied);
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
