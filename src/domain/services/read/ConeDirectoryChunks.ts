import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import type SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import SelectionDirectoryRoute from '../../retained/SelectionDirectoryRoute.ts';
import type ConeRecordKey from '../cone/ConeRecordKey.ts';
import type { ConeSelectionDirectoryAddress } from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import { readNode, requireMatchingRootCounts, requireNode, type ConeSelectionDirectoryRecord } from '../cone/ConeSelectionTree.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';

/** Reads records for one page, or says that the page may read no more. */
export type PageRecordRead = (keys: readonly ConeRecordKey[]) => Promise<ConeRecordSnapshot | ReadBudgetExhausted>;

/** One chunk the directory lists: the route prefix of its ordered bucket, and its entry with the current mask. */
export type DirectoryChunk = { readonly path: string; readonly entry: SelectionDirectoryEntry };

/** The chunk a resumed walk starts at, and the bucket that listed it when the cursor keeps that. */
export type DirectoryStart = { readonly chunk: OrdinalChunk; readonly path: string | null };

type Scope = {
  readonly directory: ConeSelectionDirectoryAddress;
  readonly layout: SelectionDirectoryLayout;
  readonly read: PageRecordRead;
  /** What a refusal calls the caller's cursor. */
  readonly cursor: string;
};

type Roots = { readonly hash: ConeSelectionDirectoryRecord; readonly ordered: ConeSelectionDirectoryRecord };
type Walk = { readonly hash: ConeSelectionDirectoryRecord; readonly start: string; pending: DirectoryStart | null };
type ChunkGenerator = AsyncGenerator<DirectoryChunk, ReadBudgetExhausted | null, undefined>;

/** Keep at most this many hash nodes for one walk. */
const HASH_NODE_CACHE_LIMIT = 64;

/**
 * Walks the chunks of one selection directory in writer, segment and chunk order (#1347), and
 * takes each chunk's block mask from the hash tree. It opens a directory record only when it
 * reaches it, so a page costs what it walks and never loads the whole directory. A start that
 * the directory does not list, a missing root, child or mask, and a wrong count refuse with
 * `E_CONE_RECORD_CORRUPT`.
 */
export default class ConeDirectoryChunks {
  readonly #scope: Scope;
  readonly #hashNodes = new Map<string, ConeSelectionDirectoryRecord>();

  constructor(scope: Scope) {
    this.#scope = Object.freeze({ ...scope });
    Object.freeze(this);
  }

  /** The chunks from `start`, or from the first one. It ends with null at the end of the directory. */
  async *from(start: DirectoryStart | null): ChunkGenerator {
    const roots = await this.#roots(start);
    if (roots === null || roots instanceof ReadBudgetExhausted) {
      return roots;
    }
    const route = start === null ? '' : SelectionDirectoryRoute.of(start.chunk, 'ordinal');
    return yield* this.#walk(roots.ordered, { hash: roots.hash, start: route, pending: start });
  }

  async #roots(start: DirectoryStart | null): Promise<Roots | ReadBudgetExhausted | null> {
    const { directory, layout } = this.#scope;
    const hashAddress = SelectionDirectoryAddress.root(directory, layout, 'hash');
    const orderedAddress = SelectionDirectoryAddress.root(directory, layout, 'ordinal');
    const head = await this.#scope.read([hashAddress.key(), orderedAddress.key()]);
    if (head instanceof ReadBudgetExhausted) {
      return head;
    }
    const hash = readNode(head, hashAddress);
    const ordered = readNode(head, orderedAddress);
    if (hash !== null && ordered !== null) {
      requireMatchingRootCounts(hash, ordered);
      return { hash, ordered };
    }
    requireAbsent(hash ?? ordered, start, directory);
    return null;
  }

  async *#walk(node: ConeSelectionDirectoryRecord, walk: Walk): ChunkGenerator {
    if (!(node instanceof SelectionDirectoryBranch)) {
      return yield* this.#entries(node.address.path, node.entries, walk);
    }
    this.#verifyStartBranch(node, walk);
    for (const child of node.children().filter(({ path }) => advances(path, walk.start))) {
      const next = await this.#child(child, node.countFor(child));
      if (next instanceof ReadBudgetExhausted) {
        return next;
      }
      const end = yield* this.#walk(next, walk);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#entries(path: string, listed: readonly SelectionDirectoryEntry[], walk: Walk): ChunkGenerator {
    const entries = listed.filter(({ chunk }) => SelectionDirectoryRoute.of(chunk, 'ordinal') >= walk.start);
    this.#verifyStartChunk(entries[0], path, walk);
    for (const { chunk } of entries) {
      const entry = await this.#mask(walk.hash, chunk);
      if (entry instanceof ReadBudgetExhausted) {
        return entry;
      }
      walk.pending = null;
      yield { path, entry };
    }
    return null;
  }

  async #mask(root: ConeSelectionDirectoryRecord, chunk: OrdinalChunk): Promise<SelectionDirectoryEntry | ReadBudgetExhausted> {
    const route = SelectionDirectoryRoute.of(chunk, 'hash');
    let node = root;
    while (node instanceof SelectionDirectoryBranch) {
      const address = maskChild(node, route);
      const child = await this.#hashChild(address, node.countFor(address));
      if (child instanceof ReadBudgetExhausted) {
        return child;
      }
      node = child;
    }
    const found = node.entries.find((candidate) => candidate.chunk.equals(chunk));
    if (found === undefined) {
      throw corrupt('Selection directory is missing the mask for an ordered chunk', { chunk: chunk.toString() });
    }
    return found;
  }

  async #hashChild(address: SelectionDirectoryAddress, count: number): Promise<ConeSelectionDirectoryRecord | ReadBudgetExhausted> {
    const cached = this.#hashNodes.get(address.path);
    if (cached !== undefined) {
      return cached;
    }
    const child = await this.#child(address, count);
    if (!(child instanceof ReadBudgetExhausted) && this.#hashNodes.size < HASH_NODE_CACHE_LIMIT) {
      this.#hashNodes.set(address.path, child);
    }
    return child;
  }

  async #child(address: SelectionDirectoryAddress, count: number): Promise<ConeSelectionDirectoryRecord | ReadBudgetExhausted> {
    const records = await this.#scope.read([address.key()]);
    return records instanceof ReadBudgetExhausted ? records : requireNode(records, address, count);
  }

  #verifyStartBranch(branch: SelectionDirectoryBranch, { start, pending }: Walk): void {
    if (pending === null) {
      return;
    }
    if (!start.startsWith(branch.fork.path) || !branch.has(Number(start[branch.fork.path.length]))) {
      throw corrupt(`${this.#scope.cursor} names a missing directory chunk`, { path: branch.address.path });
    }
  }

  #verifyStartChunk(first: SelectionDirectoryEntry | undefined, path: string, { start, pending }: Walk): void {
    if (pending === null) {
      return;
    }
    if (first === undefined || SelectionDirectoryRoute.of(first.chunk, 'ordinal') !== start) {
      throw corrupt(`${this.#scope.cursor} names a missing directory chunk`, { path });
    }
    this.#verifyStartPath(first.chunk, path, pending.path);
  }

  #verifyStartPath(chunk: OrdinalChunk, path: string, listed: string | null): void {
    if (listed !== null && listed !== path) {
      throw corrupt(`${this.#scope.cursor} names a different directory bucket`, { path, chunk: chunk.toString() });
    }
  }
}

/** An index without entries has no root; one root alone, or a cursor into no directory, is damage. */
function requireAbsent(root: ConeSelectionDirectoryRecord | null, start: DirectoryStart | null, directory: ConeSelectionDirectoryAddress): void {
  if (root !== null || start !== null) {
    throw corrupt('Selection directory is missing a required root', { index: directory.index.toString() });
  }
}

function advances(prefix: string, start: string): boolean {
  return prefix >= start || start.startsWith(prefix);
}

function maskChild(branch: SelectionDirectoryBranch, route: string): SelectionDirectoryAddress {
  const digit = route[branch.fork.path.length];
  if (!route.startsWith(branch.fork.path) || digit === undefined || !branch.has(Number(digit))) {
    throw corrupt('Selection directory is missing the mask for an ordered chunk', { key: branch.key().toString() });
  }
  return branch.fork.child(Number(digit));
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
