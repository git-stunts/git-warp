import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../retained/SelectionDirectoryRoot.ts';
import SelectionLeafBoundary from '../../retained/SelectionLeafBoundary.ts';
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
export type ConeSelectionDirectoryRecord = SelectionDirectoryLeaf | SelectionDirectoryRoot;

/** A change that writes a block record and so may move the directory. */
type WritingChange = ConeSelectionBlockChange & { readonly after: OrdinalBitmapBlock };

type DirectoryAddress = { readonly index: SelectionIndex; readonly set: ConeDotSet };

type DirectoryGroup = DirectoryAddress & { readonly changes: WritingChange[] };

/** Reads records by key: a fold session or a store under one root. */
type RecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

/** The entries of one directory, ascending, and every key read to find them. */
export type ConeSelectionDirectoryRead = { readonly entries: readonly SelectionDirectoryEntry[]; readonly keys: readonly ConeRecordKey[] };

/** The root and the tail of a directory, checked against each other: a directory without a root, or one with both. */
export type ConeSelectionDirectoryHead =
  | { readonly root: null; readonly tail: SelectionDirectoryLeaf | null; readonly keys: readonly ConeRecordKey[] }
  | { readonly root: SelectionDirectoryRoot; readonly tail: SelectionDirectoryLeaf; readonly keys: readonly ConeRecordKey[] };

/** The entries of one leaf while a fold changes them, by chunk. */
type WorkingLeaf = { readonly end: OrdinalChunk | null; readonly stored: SelectionDirectoryLeaf | null; readonly entries: Map<string, SelectionDirectoryEntry> };

const TAIL = 'tail';
const hasMembers = (block: OrdinalBitmapBlock): boolean => block.cardinality > 0;
const leafName = (end: OrdinalChunk | null): string => (end === null ? TAIL : end.toString());

/**
 * Keeps the directories of the selection plane (#816 D3; #1292, #1281 C2)
 * current for the block changes of one fold, and reads them.
 *
 * A directory belongs to one index and OR-Set. It changes only when a chunk
 * gets its first block (a new entry) or a block gains or loses its last
 * member (the entry's mask, in place). Its entries are cut into leaves at
 * content-defined boundaries (`SelectionLeafBoundary`), under a root that
 * lists the leaf ends once there is one. A fold reads the root and the
 * tail, then only the leaves its changes land in, and stages only the
 * records that differ: a mask change rewrites one leaf; a new entry
 * rewrites its leaf, and when the entry is itself a boundary it also writes
 * the new leaf it ends and the root. No other leaf moves, whatever the
 * number of entries.
 */
export default class ConeSelectionDirectory {
  /**
   * The directory records to stage for `changes`, or the first of them, in
   * directory order, whose encoding the store's reader would refuse
   * (#1292 F-1). Such a record is never staged: the fold stops instead.
   */
  static async records(session: ConeFoldSession, changes: readonly ConeSelectionBlockChange[]): Promise<ConeSelectionDirectoryRecord[] | ConeRecordOverBound> {
    const records: ConeSelectionDirectoryRecord[] = [];
    for (const group of groups(changes)) {
      records.push(...await changedRecords(async (keys) => await session.read(keys), group));
    }
    return firstOverBound(session, records) ?? records;
  }

  /**
   * Every entry of one directory, ascending, and the keys read: the root,
   * the tail and each leaf the root lists. In a directory with a root, it
   * refuses a lost root, tail or listed leaf, and a leaf whose entries lie
   * outside its range. A directory without a root that lost its tail, or
   * that lost its root and its tail together, reads as empty; see
   * "Consistency checks" in the retained-manifests topic.
   */
  static async read(source: RecordSource, directory: DirectoryAddress): Promise<ConeSelectionDirectoryRead> {
    const head = await readHead(source, directory);
    if (head.root === null) {
      return { entries: head.tail?.entries ?? [], keys: head.keys };
    }
    const { root, tail, keys } = head;
    const leafKeys = root.leafKeys().slice(0, -1);
    const stored = await source(leafKeys);
    const leaves = root.ends.map((end) => requireListedLeaf(stored, root, end));
    const entries = [...leaves, tail].flatMap((leaf) => [...requireInRange(leaf, root).entries]);
    return { entries, keys: [...keys, ...leafKeys] };
  }

  /**
   * The root and the tail of one directory, read together (two records)
   * and checked as `read` checks them, for a reader that opens the leaves
   * one at a time (#1052): a root without a tail that names it, a tail
   * that names an absent root, and a tail with an entry of another leaf
   * are refused.
   */
  static async head(source: RecordSource, directory: DirectoryAddress): Promise<ConeSelectionDirectoryHead> {
    const head = await readHead(source, directory);
    if (head.root === null) {
      return head;
    }
    return { root: head.root, tail: requireInRange(head.tail, head.root), keys: head.keys };
  }

  /**
   * The leaf that `root` lists at `end`, read alone (one record). It is
   * refused when its record is absent or when it lists an entry of
   * another leaf.
   */
  static async listedLeaf(source: RecordSource, root: SelectionDirectoryRoot, end: OrdinalChunk): Promise<SelectionDirectoryLeaf> {
    const stored = await source([ConeRecordKey.forSelectionDirectoryLeaf({ index: root.index, set: root.set, end })]);
    return requireInRange(requireListedLeaf(stored, root, end), root);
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

/**
 * The root and the tail of a directory, read together. A root without a
 * tail, or a tail that names a root that is absent, or the reverse, has
 * lost a record.
 */
async function readHead(source: RecordSource, directory: DirectoryAddress): Promise<ConeSelectionDirectoryHead> {
  const rootKey = ConeRecordKey.forSelectionDirectoryRoot(directory);
  const tailKey = ConeRecordKey.forSelectionDirectoryLeaf({ ...directory, end: null });
  const stored = await source([rootKey, tailKey]);
  const root = stored.get(rootKey);
  const tail = stored.get(tailKey);
  const keys = [rootKey, tailKey];
  const context = { index: directory.index.toString(), set: directory.set };
  const storedTail = tail instanceof SelectionDirectoryLeaf ? tail : null;
  if (!(root instanceof SelectionDirectoryRoot)) {
    return { root: null, tail: requireUnrootedTail(storedTail, context), keys };
  }
  return { root, tail: requireRootedTail(storedTail, context), keys };
}

/** The tail of a directory without a root; one that names a root has lost it. */
function requireUnrootedTail(tail: SelectionDirectoryLeaf | null, context: Readonly<Record<string, string>>): SelectionDirectoryLeaf | null {
  if (tail !== null && tail.rooted) {
    throw corrupt('Selection directory tail names a root that is absent', context);
  }
  return tail;
}

/** The tail of a directory with a root; its absence, or a tail that names no root, is a lost record. */
function requireRootedTail(tail: SelectionDirectoryLeaf | null, context: Readonly<Record<string, string>>): SelectionDirectoryLeaf {
  if (tail === null || !tail.rooted) {
    throw corrupt('Selection directory root has no tail that names it', context);
  }
  return tail;
}

/** The leaf the root lists at `end`; its absence is a lost record. */
function requireListedLeaf(stored: ConeRecordSnapshot, root: SelectionDirectoryRoot, end: OrdinalChunk): SelectionDirectoryLeaf {
  const leaf = stored.get(ConeRecordKey.forSelectionDirectoryLeaf({ index: root.index, set: root.set, end }));
  if (!(leaf instanceof SelectionDirectoryLeaf)) {
    throw corrupt('Selection directory root lists a leaf whose record is absent', { index: root.index.toString(), set: root.set, end: end.toString() });
  }
  return leaf;
}

/** The leaf, refused unless its first entry lies after the end before it, so the root names it as that entry's leaf. */
function requireInRange(leaf: SelectionDirectoryLeaf, root: SelectionDirectoryRoot): SelectionDirectoryLeaf {
  const first = leaf.entries[0];
  if (first !== undefined && leafName(root.leafOf(first.chunk)) !== leafName(leaf.end)) {
    throw corrupt('Selection directory leaf lists an entry of another leaf', { set: leaf.set, end: leafName(leaf.end), entry: first.chunk.toString() });
  }
  return leaf;
}

/** The records of one directory that its moving changes rewrite. */
async function changedRecords(source: RecordSource, group: DirectoryGroup): Promise<ConeSelectionDirectoryRecord[]> {
  const head = await readHead(source, group);
  const { root } = head;
  const working = await workingLeaves(source, group, head);
  const added = working.flatMap(({ leaf, changes }) => changes.flatMap((change) => applyChange(leaf, change)));
  const nextRoot = nextRootOf(group, root, added);
  // Without a stored root every change lands in the tail, so a first root always finds the tail among the working leaves.
  const leaves = working.flatMap(({ leaf }) => splitLeaf(leaf, group, nextRoot));
  const changedLeaves = leaves.filter(({ next, stored }) => stored?.equals(next) !== true).map(({ next }) => next);
  return [...changedLeaves, ...changedRoot(root, nextRoot)];
}

/** Applies one change to its working leaf; returns the chunk when it is a new entry that ends a leaf. */
function applyChange(leaf: WorkingLeaf, change: WritingChange): OrdinalChunk[] {
  const { chunk } = change.empty;
  const listed = leaf.entries.get(chunk.toString()) ?? null;
  leaf.entries.set(chunk.toString(), markBlock(requireConsistent(listed, change), change));
  return listed === null && SelectionLeafBoundary.ends(chunk) ? [chunk] : [];
}

/** The root to write: the next one when it is new or differs from the stored one. */
function changedRoot(root: SelectionDirectoryRoot | null, nextRoot: SelectionDirectoryRoot | null): SelectionDirectoryRoot[] {
  if (nextRoot === null || nextRoot === root || root?.equals(nextRoot) === true) {
    return [];
  }
  return [nextRoot];
}

/**
 * The leaves the changes land in, each with its changes: the tail from the
 * head, the others read through the root in one batch.
 */
async function workingLeaves(
  source: RecordSource, group: DirectoryGroup, head: ConeSelectionDirectoryHead,
): Promise<Array<{ readonly leaf: WorkingLeaf; readonly changes: readonly WritingChange[] }>> {
  if (head.root === null) {
    return [{ leaf: workingLeaf(null, head.tail), changes: group.changes }];
  }
  const { root, tail } = head;
  const byLeaf = new Map<string, { readonly end: OrdinalChunk | null; readonly changes: WritingChange[] }>();
  for (const change of group.changes) {
    const end = root.leafOf(change.empty.chunk);
    const landing = byLeaf.get(leafName(end)) ?? { end, changes: [] };
    landing.changes.push(change);
    byLeaf.set(leafName(end), landing);
  }
  const ends = [...byLeaf.values()].flatMap(({ end }) => (end === null ? [] : [end]));
  const stored = await source(ends.map((end) => ConeRecordKey.forSelectionDirectoryLeaf({ index: group.index, set: group.set, end })));
  return [...byLeaf.values()].map(({ end, changes }) => ({
    leaf: workingLeaf(end, requireInRange(end === null ? tail : requireListedLeaf(stored, root, end), root)), changes,
  }));
}

function workingLeaf(end: OrdinalChunk | null, stored: SelectionDirectoryLeaf | null): WorkingLeaf {
  return { end, stored, entries: new Map(stored?.entries.map((entry) => [entry.chunk.toString(), entry]) ?? []) };
}

/** The root after the fold: the stored one with the new boundary chunks, a new one for the first boundary, or none. */
function nextRootOf(directory: DirectoryAddress, root: SelectionDirectoryRoot | null, added: readonly OrdinalChunk[]): SelectionDirectoryRoot | null {
  if (root !== null) {
    // A mask-only change adds no end, so the stored root stands as it is.
    return added.length === 0 ? root : root.withEnds(added);
  }
  return added.length === 0 ? null : new SelectionDirectoryRoot({ ...directory, ends: [...added].sort((left, right) => left.compare(right)) });
}

/**
 * One working leaf cut at its boundary chunks: each piece up to a boundary
 * is the leaf that boundary ends, and the rest keeps the working leaf's own
 * end (its last boundary, or the tail). Each piece is paired with the record
 * stored under its key, if the fold read it. The tail names a root when the
 * directory has one after the fold (`nextRoot`).
 */
function splitLeaf(
  leaf: WorkingLeaf, directory: DirectoryAddress, nextRoot: SelectionDirectoryRoot | null,
): Array<{ readonly next: SelectionDirectoryLeaf; readonly stored: SelectionDirectoryLeaf | null }> {
  const rooted = nextRoot !== null;
  const pieces: Array<{ readonly next: SelectionDirectoryLeaf; readonly stored: SelectionDirectoryLeaf | null }> = [];
  let run: SelectionDirectoryEntry[] = [];
  for (const entry of [...leaf.entries.values()].sort((left, right) => left.chunk.compare(right.chunk))) {
    run.push(entry);
    if (SelectionLeafBoundary.ends(entry.chunk)) {
      pieces.push({ next: new SelectionDirectoryLeaf({ ...directory, end: entry.chunk, rooted: true, entries: run }), stored: storedAt(leaf, entry.chunk) });
      run = [];
    }
  }
  if (leaf.end === null) {
    pieces.push({ next: new SelectionDirectoryLeaf({ ...directory, end: null, rooted, entries: run }), stored: leaf.stored });
  }
  return pieces;
}

/** The stored record of the working leaf when `end` is its own end; a piece cut at a new boundary has none. */
function storedAt(leaf: WorkingLeaf, end: OrdinalChunk): SelectionDirectoryLeaf | null {
  return leaf.end !== null && end.equals(leaf.end) ? leaf.stored : null;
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
