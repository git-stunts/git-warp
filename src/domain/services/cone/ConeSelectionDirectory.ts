import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout, { SELECTION_DIRECTORY_MAX_DEPTH } from '../../retained/SelectionDirectoryLayout.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeRecordKey, { type ConeDotSet } from './ConeRecordKey.ts';
import type ConeRecordOverBound from './ConeRecordOverBound.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** What one fold does to one block. `after` is null while the block has no record to write. */
export type ConeSelectionBlockChange = {
  readonly empty: OrdinalBitmapBlock;
  readonly before: OrdinalBitmapBlock | null;
  readonly after: OrdinalBitmapBlock | null;
};

/** A record of a selection directory. */
export type ConeSelectionDirectoryRecord = SelectionDirectoryBucket | SelectionDirectoryBranch;

/** A change that writes a block record and so may move the directory. */
type WritingChange = ConeSelectionBlockChange & { readonly after: OrdinalBitmapBlock };

/** A writing change with the route of its chunk. */
type RoutedChange = { readonly change: WritingChange; readonly route: string };

type DirectoryAddress = { readonly index: SelectionIndex; readonly set: ConeDotSet };

type DirectoryGroup = DirectoryAddress & { readonly changes: WritingChange[] };

/** Reads records by key: a fold session or a store under one root. */
type RecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

/** The entries of one directory, ascending, and every key read to find them. */
export type ConeSelectionDirectoryRead = { readonly entries: readonly SelectionDirectoryEntry[]; readonly keys: readonly ConeRecordKey[] };

/** A node a fold visits: its path, the changes under it, and whether its parent lists it (`listed`) or it is new. */
type Visit = { readonly path: string; readonly changes: readonly RoutedChange[]; readonly listed: boolean };

const hasMembers = (block: OrdinalBitmapBlock): boolean => block.cardinality > 0;

/**
 * SPIKE #1344: keeps the recursively bounded selection directories current
 * for the block changes of one fold, and reads them.
 *
 * A directory is an add-only hash trie on the route of each entry's chunk
 * (`SelectionDirectoryLayout`). A fold walks one level at a time, reading
 * in one batch the nodes its changes land in, and stages only the nodes
 * that differ: a mask change rewrites one bucket; a new entry rewrites its
 * bucket, or adds a bucket under a branch and rewrites the branch, or splits
 * a bucket past the capacity into a branch and its children. The shape is a
 * function of the entry set, so every fold order and batch split gives the
 * same records.
 */
export default class ConeSelectionDirectory {
  /**
   * The directory records to stage for `changes`, or the first of them whose
   * encoding the store's reader would refuse. With bounded records, the
   * refusal is a defence in depth: no admissible history reaches it.
   */
  static async records(session: ConeFoldSession, changes: readonly ConeSelectionBlockChange[]): Promise<ConeSelectionDirectoryRecord[] | ConeRecordOverBound> {
    const records: ConeSelectionDirectoryRecord[] = [];
    for (const group of groups(changes)) {
      records.push(...await changedRecords(async (keys) => await session.read(keys), group, session.directory));
    }
    return firstOverBound(session, records) ?? records;
  }

  /**
   * Every entry of one directory, ascending, and the keys read: the root and
   * each node a branch lists, one level per batch. It refuses a node a
   * branch lists whose record is absent; a directory without a root is empty.
   */
  static async read(source: RecordSource, directory: DirectoryAddress): Promise<ConeSelectionDirectoryRead> {
    const keys: ConeRecordKey[] = [];
    const entries: SelectionDirectoryEntry[] = [];
    let level = [''];
    while (level.length > 0) {
      const levelKeys = level.map((path) => ConeRecordKey.forSelectionDirectoryNode(directory, path));
      keys.push(...levelKeys);
      const stored = await source(levelKeys);
      const next: string[] = [];
      for (const [position, path] of level.entries()) {
        const record = stored.get(levelKeys[position] ?? ConeRecordKey.forSelectionDirectoryNode(directory, path));
        if (record instanceof SelectionDirectoryBranch) {
          next.push(...record.childPaths());
        } else if (record instanceof SelectionDirectoryBucket) {
          entries.push(...record.entries);
        } else if (path !== '') {
          throw corrupt('Selection directory branch lists a node whose record is absent', { index: directory.index.toString(), set: directory.set, path });
        }
      }
      level = next;
    }
    return { entries: entries.sort((left, right) => left.chunk.compare(right.chunk)), keys };
  }
}

/** The first record, in staging order, that the store's reader would refuse; null when every one reads back. */
function firstOverBound(session: ConeFoldSession, records: readonly ConeSelectionDirectoryRecord[]): ConeRecordOverBound | null {
  for (const record of records) {
    const overBound = session.overBound(record);
    if (overBound !== null) {
      return overBound;
    }
  }
  return null;
}

/** True when the change creates the block's record or flips whether it has a member. */
function movesDirectory(change: ConeSelectionBlockChange): change is WritingChange {
  return change.after !== null && (change.before === null || hasMembers(change.before) !== hasMembers(change.after));
}

/** The moving changes by index and OR-Set, in a stable order. */
function groups(changes: readonly ConeSelectionBlockChange[]): DirectoryGroup[] {
  const byDirectory = new Map<string, DirectoryGroup>();
  for (const change of changes.filter(movesDirectory)) {
    const { index } = change.empty;
    const set = change.empty.chunk.segment.kind;
    const key = `${index.toString()}\0${set}`;
    const group = byDirectory.get(key) ?? { index, set, changes: [] };
    group.changes.push(change);
    byDirectory.set(key, group);
  }
  return [...byDirectory].sort(([left], [right]) => (left < right ? -1 : 1)).map(([, group]) => group);
}

/** The records of one directory that its moving changes rewrite, walking the trie one level per batch. */
async function changedRecords(source: RecordSource, group: DirectoryGroup, layout: SelectionDirectoryLayout): Promise<ConeSelectionDirectoryRecord[]> {
  const routes = new Map<string, string>();
  const routed = group.changes.map((change) => ({ change, route: routeOf(routes, change.empty.chunk) }));
  const out: ConeSelectionDirectoryRecord[] = [];
  let level: Visit[] = [{ path: '', changes: routed, listed: true }];
  while (level.length > 0) {
    const reading = level.filter((visit) => visit.listed);
    const stored = await source(reading.map((visit) => nodeKey(group, visit.path)));
    const next: Visit[] = [];
    for (const visit of level) {
      const record = visit.listed ? stored.get(nodeKey(group, visit.path)) : null;
      if (record instanceof SelectionDirectoryBranch) {
        next.push(...descend(record, visit, out));
        continue;
      }
      if (record !== null && !(record instanceof SelectionDirectoryBucket)) {
        throw corrupt('Selection directory node holds a record of another kind', { set: group.set, path: visit.path });
      }
      if (record === null && visit.listed && visit.path !== '') {
        throw corrupt('Selection directory branch lists a node whose record is absent', { set: group.set, path: visit.path });
      }
      out.push(...rebuiltBucket(group, layout, routes, { visit, stored: record }));
    }
    level = next;
  }
  return out;
}

/** The visits under a branch, by digit; a branch that gains a digit is restaged. */
function descend(branch: SelectionDirectoryBranch, visit: Visit, out: ConeSelectionDirectoryRecord[]): Visit[] {
  const byDigit = new Map<string, RoutedChange[]>();
  for (const routed of visit.changes) {
    const digit = routed.route.charAt(visit.path.length);
    const changes = byDigit.get(digit) ?? [];
    changes.push(routed);
    byDigit.set(digit, changes);
  }
  const added = [...byDigit.keys()].filter((digit) => !branch.has(digit));
  if (added.length > 0) {
    out.push(branch.withChildren(added));
  }
  return [...byDigit].map(([digit, changes]) => ({ path: `${visit.path}${digit}`, changes, listed: branch.has(digit) }));
}

/** The records of a bucket (or a new node) after its changes: the bucket itself, or the subtree it splits into. */
function rebuiltBucket(
  group: DirectoryGroup, layout: SelectionDirectoryLayout, routes: Map<string, string>,
  node: { readonly visit: Visit; readonly stored: SelectionDirectoryBucket | null },
): ConeSelectionDirectoryRecord[] {
  const entries = new Map(node.stored?.entries.map((entry) => [entry.chunk.toString(), entry]) ?? []);
  for (const { change } of node.visit.changes) {
    const name = change.empty.chunk.toString();
    entries.set(name, markBlock(requireConsistent(entries.get(name) ?? null, change), change));
  }
  const sorted = [...entries.values()].sort((left, right) => left.chunk.compare(right.chunk));
  const built = buildSubtree(group, layout, routes, { path: node.visit.path, entries: sorted });
  const [head, ...rest] = built;
  if (head instanceof SelectionDirectoryBucket && node.stored?.equals(head) === true) {
    return rest;
  }
  return built;
}

/**
 * The canonical subtree of `entries` at `path`: a bucket while they fit the
 * capacity (or the path is a whole route), else a branch over the digits
 * they use and the subtree of each digit. It is a function of the entries.
 */
function buildSubtree(
  address: DirectoryAddress, layout: SelectionDirectoryLayout, routes: Map<string, string>,
  node: { readonly path: string; readonly entries: readonly SelectionDirectoryEntry[] },
): ConeSelectionDirectoryRecord[] {
  const { path, entries } = node;
  if (entries.length <= layout.bucketCapacity || path.length >= SELECTION_DIRECTORY_MAX_DEPTH) {
    return [new SelectionDirectoryBucket({ index: address.index, set: address.set, path, entries })];
  }
  const byDigit = new Map<string, SelectionDirectoryEntry[]>();
  for (const entry of entries) {
    const digit = routeOf(routes, entry.chunk).charAt(path.length);
    const children = byDigit.get(digit) ?? [];
    children.push(entry);
    byDigit.set(digit, children);
  }
  const digits = [...byDigit.keys()].sort();
  const branch = new SelectionDirectoryBranch({ index: address.index, set: address.set, path, children: SelectionDirectoryBranch.maskOf(digits) });
  return [branch, ...digits.flatMap((digit) => buildSubtree(address, layout, routes, { path: `${path}${digit}`, entries: byDigit.get(digit) ?? [] }))];
}

function routeOf(routes: Map<string, string>, chunk: SelectionDirectoryEntry['chunk']): string {
  const name = chunk.toString();
  const known = routes.get(name);
  if (known !== undefined) {
    return known;
  }
  const route = SelectionDirectoryLayout.routeOf(chunk);
  routes.set(name, route);
  return route;
}

function nodeKey(address: DirectoryAddress, path: string): ConeRecordKey {
  return ConeRecordKey.forSelectionDirectoryNode(address, path);
}

/**
 * The entry a change updates. A chunk without an entry may only gain its
 * first block; an entry that marks a block whose record is absent has lost
 * that record.
 */
function requireConsistent(listed: SelectionDirectoryEntry | null, change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (listed === null) {
    if (change.before !== null) {
      throw corrupt('Selection block exists but the directory does not list its chunk', { chunk: chunk.toString(), block });
    }
    return new SelectionDirectoryEntry({ chunk, liveBlocks: 0n });
  }
  if (change.before === null && listed.hasLiveBlock(block)) {
    throw corrupt('Selection directory marks a block live whose record is absent', { chunk: chunk.toString(), block });
  }
  return listed;
}

function markBlock(entry: SelectionDirectoryEntry, change: WritingChange): SelectionDirectoryEntry {
  return hasMembers(change.after) ? entry.withLiveBlock(change.empty.block) : entry.withoutLiveBlock(change.empty.block);
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
