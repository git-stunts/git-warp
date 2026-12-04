import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../retained/SelectionDirectoryPage.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeRecordKey, { type ConeDotSet } from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** What one fold does to one block. `after` is null while the block has no record to write. */
export type ConeSelectionBlockChange = {
  readonly empty: OrdinalBitmapBlock;
  readonly before: OrdinalBitmapBlock | null;
  readonly after: OrdinalBitmapBlock | null;
};

/** A change that writes a block record and so may move the directory. */
type WritingChange = ConeSelectionBlockChange & { readonly after: OrdinalBitmapBlock };

type DirectoryGroup = { readonly index: SelectionIndex; readonly set: ConeDotSet; readonly changes: WritingChange[] };

const hasMembers = (block: OrdinalBitmapBlock): boolean => block.cardinality > 0;

/**
 * Keeps the directories of the selection plane (#816 D3, P1) current for the
 * block changes of one fold.
 *
 * A directory belongs to one index and OR-Set. It changes only when a chunk
 * gets its first block (a new entry) or a block gains or loses its last
 * member (the entry's mask, in place). Each moving directory is read page by
 * page until a page is absent, and only the pages that differ are staged.
 */
export default class ConeSelectionDirectory {
  /** The directory pages to stage for `changes`. */
  static async pages(session: ConeFoldSession, changes: readonly ConeSelectionBlockChange[]): Promise<SelectionDirectoryPage[]> {
    const pages: SelectionDirectoryPage[] = [];
    for (const { index, set, changes: moving } of groups(changes)) {
      const stored = (await ConeSelectionDirectory.read(async (keys) => await session.read(keys), { index, set })).pages;
      pages.push(...changedPages(stored, applyChanges(stored, moving), { index, set }));
    }
    return pages;
  }

  /**
   * Every page of one directory, read page by page until one is absent, and
   * the keys read, the absent page's included. Refuses pages that are not
   * densely packed in ascending order.
   */
  static async read(source: RecordSource, directory: DirectoryAddress): Promise<ConeSelectionDirectoryRead> {
    const pages: SelectionDirectoryPage[] = [];
    const keys: ConeRecordKey[] = [];
    for (let pageIndex = 0; ; pageIndex += 1) {
      const key = ConeRecordKey.forSelectionDirectoryPage({ ...directory, pageIndex });
      keys.push(key);
      const page = (await source([key])).get(key);
      if (!(page instanceof SelectionDirectoryPage)) {
        return { pages: requireDense(pages, directory.set), keys };
      }
      pages.push(page);
    }
  }
}

/** Reads records by key: a fold session or a store under one root. */
type RecordSource = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot>;

type DirectoryAddress = { readonly index: SelectionIndex; readonly set: ConeDotSet };

/** The pages of one directory and every key read to find them. */
export type ConeSelectionDirectoryRead = { readonly pages: readonly SelectionDirectoryPage[]; readonly keys: readonly ConeRecordKey[] };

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
 * The pages, refused unless every page but the last is full and the entries
 * ascend. The last page is never full, so a directory that ends on a full
 * page has lost its next page (M-F-5).
 */
function requireDense(pages: readonly SelectionDirectoryPage[], set: ConeDotSet): SelectionDirectoryPage[] {
  if (pages.at(-1)?.isFull() === true) {
    throw corrupt('Selection directory ends on a full page, so its next page is lost', { set, pages: pages.length });
  }
  const dense = pages.every((page, position) => position === pages.length - 1 || page.isFull())
    && ascending(pages.flatMap((page) => [...page.entries]));
  if (!dense) {
    throw corrupt('Selection directory pages are not densely packed in ascending order', { set, pages: pages.length });
  }
  return [...pages];
}

/** True when each entry's chunk sorts after the one before it. */
function ascending(entries: readonly SelectionDirectoryEntry[]): boolean {
  let previous: SelectionDirectoryEntry | null = null;
  for (const entry of entries) {
    if (previous !== null && previous.chunk.compare(entry.chunk) >= 0) {
      return false;
    }
    previous = entry;
  }
  return true;
}

/** The listed entries with each change applied: a new entry for a new chunk, and every block's member mark. */
function applyChanges(pages: readonly SelectionDirectoryPage[], changes: readonly WritingChange[]): SelectionDirectoryEntry[] {
  const entries = new Map(pages.flatMap((page) => [...page.entries]).map((entry) => [entry.chunk.toString(), entry]));
  for (const change of changes) {
    const listed = entries.get(change.empty.chunk.toString()) ?? null;
    entries.set(change.empty.chunk.toString(), markBlock(requireConsistent(listed, change), change));
  }
  return [...entries.values()].sort((left, right) => left.chunk.compare(right.chunk));
}

/**
 * The entry a change updates. A chunk without an entry may only gain its
 * first block; an entry that marks a block whose record is absent has lost
 * that record.
 */
function requireConsistent(listed: SelectionDirectoryEntry | null, change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (listed === null) {
    return requireNewChunk(change);
  }
  if (change.before === null && listed.hasLiveBlock(block)) {
    throw corrupt('Selection directory marks a block live whose record is absent', { chunk: chunk.toString(), block });
  }
  return listed;
}

/** The empty entry of a chunk the directory does not list yet; only its first block may be folding. */
function requireNewChunk(change: ConeSelectionBlockChange): SelectionDirectoryEntry {
  const { chunk, block } = change.empty;
  if (change.before !== null) {
    throw corrupt('Selection block exists but the directory does not list its chunk', { chunk: chunk.toString(), block });
  }
  return new SelectionDirectoryEntry({ chunk, liveBlocks: 0n });
}

function markBlock(entry: SelectionDirectoryEntry, change: WritingChange): SelectionDirectoryEntry {
  return hasMembers(change.after) ? entry.withLiveBlock(change.empty.block) : entry.withoutLiveBlock(change.empty.block);
}

/**
 * The pages of `entries`, 256 to a page, that differ from the stored pages.
 * The last page is never full: a multiple of 256 entries ends with a page
 * that lists none.
 */
function changedPages(
  stored: readonly SelectionDirectoryPage[],
  entries: readonly SelectionDirectoryEntry[],
  directory: { readonly index: SelectionIndex; readonly set: ConeDotSet },
): SelectionDirectoryPage[] {
  const pages: SelectionDirectoryPage[] = [];
  for (let start = 0; start <= entries.length; start += SELECTION_DIRECTORY_PAGE_SIZE) {
    const pageIndex = start / SELECTION_DIRECTORY_PAGE_SIZE;
    const page = new SelectionDirectoryPage({ ...directory, pageIndex, entries: entries.slice(start, start + SELECTION_DIRECTORY_PAGE_SIZE) });
    if (stored[pageIndex]?.equals(page) !== true) {
      pages.push(page);
    }
  }
  return pages;
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
