import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import type ConeRecordKey from './ConeRecordKey.ts';
import type { ConeSelectionDirectoryAddress } from './ConeRecordKey.ts';
import type ConeRecordOverBound from './ConeRecordOverBound.ts';
import ConeSelectionTree, {
  readNode, requireMatchingRootCounts, requireNode, type ConeSelectionDirectoryRecord, type SelectionRecordSource,
} from './ConeSelectionTree.ts';

export type { ConeSelectionDirectoryRecord } from './ConeSelectionTree.ts';

/**
 * What the records before a patch prove about the directory of a block:
 * `mark`, that it marks the block's position, whether or not this index has
 * a record there; `roots`, only that it exists; or `none`.
 */
export type ConeDirectoryProof = 'mark' | 'roots' | 'none';

/** What one fold does to one selection block. */
export type ConeSelectionBlockChange = {
  readonly proof: ConeDirectoryProof;
  readonly empty: OrdinalBitmapBlock;
  readonly before: OrdinalBitmapBlock | null;
  readonly after: OrdinalBitmapBlock | null;
};

type WritingChange = ConeSelectionBlockChange & { readonly after: OrdinalBitmapBlock };
type DirectoryGroup = ConeSelectionDirectoryAddress & { readonly changes: WritingChange[] };
type DirectoryRead = { readonly entries: SelectionDirectoryEntry[]; readonly keys: ConeRecordKey[] };

/**
 * Maintains the hash directory of block masks and the ordered view of its occupied chunks.
 *
 * Presence indexes (#1293) share one directory for each OR-Set. Its mask
 * marks every position where any of them stores a record, so all the new
 * blocks of a fold go into one update, and a new block at a marked position
 * changes nothing.
 */
export default class ConeSelectionDirectory {
  static async records(session: ConeFoldSession, changes: readonly ConeSelectionBlockChange[]): Promise<ConeSelectionDirectoryRecord[] | ConeRecordOverBound> {
    const records: ConeSelectionDirectoryRecord[] = [];
    for (const group of groups(changes)) {
      const changed = await update((keys) => session.read(keys), group, session.directory);
      for (const record of changed) {
        const overBound = session.overBound(record);
        if (overBound !== null) {
          return overBound;
        }
        records.push(record);
      }
    }
    return records;
  }

  /** Loads an entire directory for callers that asked for enumeration. Bounded readers walk individual nodes. */
  static async read(
    source: SelectionRecordSource, directory: ConeSelectionDirectoryAddress, layout = SelectionDirectoryLayout.CURRENT,
  ): Promise<DirectoryRead> {
    const hash = SelectionDirectoryAddress.root(directory, layout, 'hash');
    const ordinal = SelectionDirectoryAddress.root(directory, layout, 'ordinal');
    const { hashRoot } = await readRoots(source, hash, ordinal);
    const loaded: DirectoryRead = { entries: [], keys: [hash.key(), ordinal.key()] };
    if (hashRoot !== null) {
      await collect(source, hashRoot, loaded);
      loaded.entries.sort((left, right) => left.chunk.compare(right.chunk));
    }
    return loaded;
  }
}

async function readRoots(
  source: SelectionRecordSource, hash: SelectionDirectoryAddress, ordinal: SelectionDirectoryAddress,
): Promise<{ readonly hashRoot: ConeSelectionDirectoryRecord | null; readonly ordinalRoot: ConeSelectionDirectoryRecord | null }> {
  const head = await source([hash.key(), ordinal.key()]);
  const hashRoot = readNode(head, hash);
  const ordinalRoot = readNode(head, ordinal);
  if ((hashRoot === null) !== (ordinalRoot === null)) {
    throw corrupt('Selection directory is missing one of its roots', { directory: hash.directory });
  }
  if (hashRoot !== null && ordinalRoot !== null) {
    requireMatchingRootCounts(hashRoot, ordinalRoot);
  }
  return { hashRoot, ordinalRoot };
}

async function update(source: SelectionRecordSource, group: DirectoryGroup, layout: SelectionDirectoryLayout): Promise<ConeSelectionDirectoryRecord[]> {
  const tree = new ConeSelectionTree(source);
  const hash = SelectionDirectoryAddress.root(group, layout, 'hash');
  const ordinal = SelectionDirectoryAddress.root(group, layout, 'ordinal');
  const { hashRoot, ordinalRoot } = await readRoots(source, hash, ordinal);
  if (hashRoot === null) {
    requireNoProof(group, hash);
  }
  const registered: SelectionDirectoryEntry[] = [];
  const records = await tree.update(hash, hashRoot, group.changes.map((change) => ({
    chunk: change.empty.chunk,
    apply: (entry: SelectionDirectoryEntry | null) => {
      const current = requireConsistent(entry, change);
      if (entry === null) {
        registered.push(current);
      }
      return markBlock(current, change);
    },
  })));
  return registered.length === 0 ? records : records.concat(await tree.update(ordinal, ordinalRoot, registered.map(registration)));
}

/** Lists a chunk, new to the hash directory, in the ordered one. */
function registration(entry: SelectionDirectoryEntry): { readonly chunk: SelectionDirectoryEntry['chunk']; readonly apply: (current: SelectionDirectoryEntry | null) => SelectionDirectoryEntry } {
  return {
    chunk: entry.chunk,
    apply: (current) => {
      if (current !== null) {
        throw corrupt('Ordered selection directory already lists a newly registered chunk', { chunk: entry.chunk.toString() });
      }
      return entry;
    },
  };
}

/** A directory without roots is new, unless a record before the patch proves that it existed. */
function requireNoProof({ changes }: DirectoryGroup, { directory }: SelectionDirectoryAddress): void {
  if (changes.some(({ proof }) => proof !== 'none')) {
    throw corrupt('Selection directory is lost: an element record of the patch proves that it exists', { directory });
  }
}

async function collect(source: SelectionRecordSource, node: ConeSelectionDirectoryRecord, read: DirectoryRead): Promise<void> {
  if (!(node instanceof SelectionDirectoryBranch)) {
    read.entries.push(...node.entries);
    return;
  }
  const children = node.children();
  const childKeys = children.map((child) => child.key());
  const stored = await source(childKeys);
  read.keys.push(...childKeys);
  for (const child of children) {
    await collect(source, requireNode(stored, child, node.countFor(child)), read);
  }
}

const hasMembers = (block: OrdinalBitmapBlock): boolean => block.cardinality > 0;

function writes(change: ConeSelectionBlockChange): change is WritingChange {
  return change.after !== null;
}

const isFirstRecord = (change: WritingChange): boolean => change.before === null;

function movesDirectory(change: WritingChange): boolean {
  return change.before === null || hasMembers(change.before) !== hasMembers(change.after);
}

/** True when the directory must already mark the position of the change. */
const needsMark = (change: ConeSelectionBlockChange): boolean => change.before !== null || change.proof === 'mark';

/**
 * The changes of one directory that its update applies. A shared presence
 * directory moves only for a block's first record. Its update then applies
 * every change that needs a mark first, before another change can set that
 * mark and hide its loss.
 */
function movingChanges({ index, changes }: DirectoryGroup): WritingChange[] {
  if (!index.isPresence()) {
    return changes.filter(movesDirectory);
  }
  return changes.some(isFirstRecord) ? [...changes.filter(needsMark), ...changes.filter((change) => !needsMark(change))] : [];
}

/** The moving changes by directory and OR-Set, in a stable order. */
function groups(changes: readonly ConeSelectionBlockChange[]): DirectoryGroup[] {
  const byDirectory = new Map<string, DirectoryGroup>();
  for (const change of changes.filter(writes)) {
    const { index } = change.empty;
    const set = change.empty.chunk.segment.kind;
    const key = [...index.directory(), set].join('\0');
    const group = byDirectory.get(key) ?? { index, set, changes: [] };
    group.changes.push(change);
    byDirectory.set(key, group);
  }
  return [...byDirectory].sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([, group]) => ({ ...group, changes: movingChanges(group) })).filter((group) => group.changes.length > 0);
}

/**
 * The entry a change updates. A chunk without an entry may only gain its
 * first block; an entry that marks a block whose record is absent has lost
 * that record. Without an entry and without a block record, a first write
 * and a store that lost both look the same here, so the indexer refuses the
 * lost case that it can prove, a replaced representative, before the change
 * reaches the directory (#1317).
 *
 * In a presence directory a mark can come from another key, so an absent
 * record at a marked position is no evidence of a loss; the presence indexer
 * proves a loss from the prior records of the patch's elements. Those records
 * also prove the mark of each position where such an element had a register
 * and an add-dot. A mark is never cleared, so a proven position without its
 * mark, or without an entry for its chunk, is a damaged directory.
 */
function requireConsistent(listed: SelectionDirectoryEntry | null, change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  if (listed === null) {
    return firstEntry(change);
  }
  return change.empty.index.isPresence() ? requireMarked(listed, change) : requireStored(listed, change);
}

function firstEntry(change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (change.before !== null) {
    throw corrupt('Selection block exists but the directory does not list its chunk', { chunk: chunk.toString(), block });
  }
  if (needsMark(change)) {
    throw corrupt('Presence directory does not list a chunk that an element record proves', { chunk: chunk.toString(), block });
  }
  return new SelectionDirectoryEntry({ chunk, liveBlocks: 0n });
}

/** A mark of an unshared directory names a block that has a record. */
function requireStored(listed: SelectionDirectoryEntry, change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (change.before === null && listed.hasLiveBlock(block)) {
    throw corrupt('Selection directory marks a block live whose record is absent', { chunk: chunk.toString(), block });
  }
  return listed;
}

/** Every stored block of a presence index, and every position that an element record proves, has its mark in the shared directory. */
function requireMarked(listed: SelectionDirectoryEntry, change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (needsMark(change) && !listed.hasLiveBlock(block)) {
    throw corrupt('Presence directory does not mark a position that a stored block or an element record proves', { chunk: chunk.toString(), block });
  }
  return listed;
}

function markBlock(entry: SelectionDirectoryEntry, change: WritingChange): SelectionDirectoryEntry {
  return change.empty.index.isPresence() || hasMembers(change.after)
    ? entry.withLiveBlock(change.empty.block) : entry.withoutLiveBlock(change.empty.block);
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
