import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import OrdinalChunk from '../../retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute from '../../retained/SelectionDirectoryRoute.ts';
import SelectionGeometry from '../../retained/SelectionGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../cone/ConeRecordKey.ts';
import type { ConeSelectionDirectoryAddress } from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import { readNode, requireMatchingRootCounts, requireNode, type ConeSelectionDirectoryRecord } from '../cone/ConeSelectionTree.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import type ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import type ReadMeter from './ReadMeter.ts';

/** One member of an adjacency index: where it is listed, and the edges it names that the index selects. */
export type ConeAdjacencyMember = {
  /** The route prefix of the bucket that lists the member. */
  readonly path: string;
  readonly ordinal: GraphOrdinal;
  readonly owners: readonly string[];
  /** The first owner to read: the cursor's owner at the resumed member, otherwise 0. */
  readonly first: number;
};

/** The members to step over when a walk resumes: everything before the cursor's member. */
type Resume = { readonly cursor: ConeNeighbourhoodCursor; readonly member: GraphOrdinal };

type Directory = { readonly ordered: ConeSelectionDirectoryRecord; readonly hash: ConeSelectionDirectoryRecord };
type ResumeState = { pending: Resume | null };
type Walk = { readonly hash: ConeSelectionDirectoryRecord; readonly resume: Resume | null; readonly start: string; readonly state: ResumeState };

type MemberGenerator = AsyncGenerator<ConeAdjacencyMember, ReadBudgetExhausted | null, undefined>;

const ONE_RECORD = 1;
/** Both directory roots must be charged before either is read. */
const HEAD_RECORDS = 2;
/** Keep at most this many hash nodes for one direction of one page. */
const HASH_NODE_CACHE_LIMIT = 64;

/** Visits ordered directory buckets and fetches their block masks from the hash tree as needed. */
export default class ConeAdjacencyMembers {
  readonly #cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly #basis: ConeBasis;
  readonly #index: SelectionIndex;
  readonly #meter: ReadMeter;
  readonly #addresses: Map<string, OrdinalAddressPage>;
  readonly #geometry = OrdinalGeometry.dotPages();
  readonly #hashNodes = new Map<string, ConeSelectionDirectoryRecord>();

  constructor(scope: {
    readonly cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
    readonly basis: ConeBasis;
    readonly index: SelectionIndex;
    readonly meter: ReadMeter;
    readonly addresses: Map<string, OrdinalAddressPage>;
  }) {
    this.#cone = scope.cone;
    this.#basis = scope.basis;
    this.#index = scope.index;
    this.#meter = scope.meter;
    this.#addresses = scope.addresses;
    Object.freeze(this);
  }

  async *from(from: ConeNeighbourhoodCursor): MemberGenerator {
    const resume = resumeOf(from);
    const directory = await this.#directory(resume);
    if (directory === null || directory instanceof ReadBudgetExhausted) {
      return directory;
    }
    const start = resume === null ? '' : SelectionDirectoryRoute.of(OrdinalChunk.of(resume.member, SelectionGeometry.chunks()), 'ordinal');
    const state: ResumeState = { pending: resume };
    return yield* this.#walk(directory.ordered, { hash: directory.hash, resume, start, state });
  }

  async #directory(resume: Resume | null): Promise<Directory | ReadBudgetExhausted | null> {
    if (!this.#meter.charge(HEAD_RECORDS)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const address: ConeSelectionDirectoryAddress = { index: this.#index, set: 'edge' };
    const hash = SelectionDirectoryAddress.root(address, this.#cone.directory, 'hash');
    const ordered = SelectionDirectoryAddress.root(address, this.#cone.directory, 'ordinal');
    const head = await this.#records([hash.key(), ordered.key()]);
    const hashRoot = readNode(head, hash);
    const orderedRoot = readNode(head, ordered);
    return requireDirectory({ hash: hashRoot, ordered: orderedRoot, resume }, this.#index);
  }

  async *#walk(node: ConeSelectionDirectoryRecord, walk: Walk): MemberGenerator {
    if (!(node instanceof SelectionDirectoryBranch)) {
      return yield* this.#entries(node.address.path, node.entries, walk);
    }
    verifyResumeBranch(node, walk);
    const children = node.children().filter((child) => advances(child.path, walk.start));
    for (const child of children) {
      const next = await this.#readChild(child, node.countFor(child));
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

  async *#entries(path: string, ordered: readonly SelectionDirectoryEntry[], walk: Walk): MemberGenerator {
    const entries = ordered.filter((entry) => SelectionDirectoryRoute.of(entry.chunk, 'ordinal') >= walk.start);
    verifyResumeChunk(entries[0], path, walk);
    for (const entry of entries) {
      const current = await this.#mask(walk.hash, entry);
      if (current instanceof ReadBudgetExhausted) {
        return current;
      }
      const end = yield* this.#blocks(path, current, walk);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#blocks(path: string, current: SelectionDirectoryEntry, walk: Walk): MemberGenerator {
    verifyResumeBlock({ path, index: this.#index, current }, walk.state);
    const blocks = current.blocks().map((index) => OrdinalBitmapBlock.empty(this.#index, current.chunk, index));
    for (const block of blocks.filter((record) => !before(record, walk.resume))) {
      const end = yield* this.#block(path, block, walk);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async #mask(
    root: ConeSelectionDirectoryRecord, entry: SelectionDirectoryEntry,
  ): Promise<SelectionDirectoryEntry | ReadBudgetExhausted> {
    const route = SelectionDirectoryRoute.of(entry.chunk, 'hash');
    let node = root;
    while (node instanceof SelectionDirectoryBranch) {
      const address = maskChild(node, route);
      const child = await this.#readHashChild(address, node.countFor(address));
      if (child instanceof ReadBudgetExhausted) {
        return child;
      }
      node = child;
    }
    const found = node.entries.find((candidate) => candidate.chunk.equals(entry.chunk));
    if (found === undefined) {
      throw corrupt('Selection directory is missing the mask for an ordered chunk', { chunk: entry.chunk.toString() });
    }
    return found;
  }

  async #readHashChild(address: SelectionDirectoryAddress, count: number): Promise<ConeSelectionDirectoryRecord | ReadBudgetExhausted> {
    const cached = this.#hashNodes.get(address.path);
    if (cached !== undefined) {
      return cached;
    }
    const child = await this.#readChild(address, count);
    if (!(child instanceof ReadBudgetExhausted) && this.#hashNodes.size < HASH_NODE_CACHE_LIMIT) {
      this.#hashNodes.set(address.path, child);
    }
    return child;
  }

  async #readChild(address: SelectionDirectoryAddress, count: number): Promise<ConeSelectionDirectoryRecord | ReadBudgetExhausted> {
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    return requireNode(await this.#records([address.key()]), address, count);
  }

  async *#block(path: string, empty: OrdinalBitmapBlock, walk: Walk): MemberGenerator {
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const members = ConeSelectionMembership.members(await this.#records([empty.key()]), empty);
    verifyResumeMember({ path, empty, members }, walk.state);
    for (const ordinal of members.filter((member) => !precedes(member, walk.resume))) {
      const page = await this.#addressPage(ordinal);
      if (page instanceof ReadBudgetExhausted) {
        return page;
      }
      const owners = ConeSelectionMembership.incidentOwners(page, ordinal, this.#index);
      yield { path, ordinal, owners, first: firstOwner(ordinal, owners.length, walk.resume) };
    }
    return null;
  }

  async #addressPage(ordinal: GraphOrdinal): Promise<OrdinalAddressPage | ReadBudgetExhausted> {
    const key = OrdinalAddressPage.keyOf(ordinal, this.#geometry);
    const known = this.#addresses.get(key.toString());
    if (known !== undefined) {
      return known;
    }
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const records = await this.#records([key]);
    const page = new OrdinalAddressPage(this.#geometry, records.dotPage('edge', ordinal.writerId, this.#geometry.pageIndexOf(ordinal.counter)));
    this.#addresses.set(key.toString(), page);
    return page;
  }

  async #records(keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return await this.#cone.reader.records(this.#basis.root, keys);
  }
}

function requireDirectory(
  { hash, ordered, resume }: { readonly hash: ConeSelectionDirectoryRecord | null; readonly ordered: ConeSelectionDirectoryRecord | null; readonly resume: Resume | null },
  index: SelectionIndex,
): Directory | null {
  if (hash !== null && ordered !== null) {
    requireMatchingRootCounts(hash, ordered);
    return { hash, ordered };
  }
  if (resume === null && hash === ordered) {
    return null;
  }
  throw corrupt('Selection directory is missing a required root', { index: index.toString() });
}

function advances(prefix: string, start: string): boolean {
  return prefix >= start || start.startsWith(prefix);
}

function verifyResumeChunk(first: SelectionDirectoryEntry | undefined, path: string, { start, state }: Walk): void {
  const { pending } = state;
  if (pending === null) {
    return;
  }
  if (first === undefined || SelectionDirectoryRoute.of(first.chunk, 'ordinal') !== start) {
    throw corrupt('Neighbourhood cursor names a missing directory chunk', { path });
  }
  if (pending.cursor.path !== path) {
    throw corrupt('Neighbourhood cursor names a different directory bucket', { path, chunk: first.chunk.toString() });
  }
}

function verifyResumeBranch(branch: SelectionDirectoryBranch, { start, state }: Walk): void {
  if (state.pending === null) {
    return;
  }
  if (!start.startsWith(branch.fork.path) || !branch.has(Number(start[branch.fork.path.length]))) {
    throw corrupt('Neighbourhood cursor names a missing directory chunk', { path: branch.address.path });
  }
}

function verifyResumeBlock(
  target: Readonly<{ readonly path: string; readonly index: SelectionIndex; readonly current: SelectionDirectoryEntry }>,
  state: ResumeState,
): void {
  const { pending } = state;
  if (pending === null) {
    return;
  }
  const expected = OrdinalBitmapBlock.emptyOfOrdinal(target.index, pending.member, target.current.chunk.geometry);
  if (!target.current.blocks().includes(expected.block)) {
    throw corrupt('Neighbourhood cursor names an absent selection block', { path: target.path, chunk: target.current.chunk.toString() });
  }
}

function verifyResumeMember(
  target: Readonly<{ readonly path: string; readonly empty: OrdinalBitmapBlock; readonly members: readonly GraphOrdinal[] }>,
  state: ResumeState,
): void {
  const { pending } = state;
  if (pending === null) {
    return;
  }
  if (!target.members.some((member) => member.equals(pending.member))) {
    throw corrupt('Neighbourhood cursor names an absent selection member', { path: target.path, chunk: target.empty.chunk.toString() });
  }
  state.pending = null;
}

function maskChild(branch: SelectionDirectoryBranch, route: string): SelectionDirectoryAddress {
  const digit = route[branch.fork.path.length];
  if (!route.startsWith(branch.fork.path) || digit === undefined || !branch.has(Number(digit))) {
    throw corrupt('Selection directory is missing the mask for an ordered chunk', { key: branch.key().toString() });
  }
  return branch.fork.child(Number(digit));
}

function resumeOf(cursor: ConeNeighbourhoodCursor): Resume | null {
  return cursor.member === null ? null : { cursor, member: cursor.member };
}

/** True when every member of `block` comes before the resumed member. */
function before(block: OrdinalBitmapBlock, resume: Resume | null): boolean {
  if (resume === null) {
    return false;
  }
  const at = OrdinalBitmapBlock.emptyOfOrdinal(block.index, resume.member, block.chunk.geometry);
  return block.chunk.compare(at.chunk) < 0 || (block.chunk.equals(at.chunk) && block.block < at.block);
}

/** True when `member` comes before the resumed member in ordinal order: by writer, then by counter. */
function precedes(member: GraphOrdinal, resume: Resume | null): boolean {
  if (resume === null) {
    return false;
  }
  return (compareStrings(member.writerId, resume.member.writerId) || member.counter - resume.member.counter) < 0;
}

function firstOwner(ordinal: GraphOrdinal, ownerCount: number, resume: Resume | null): number {
  if (resume === null || !ordinal.equals(resume.member)) {
    return 0;
  }
  if (resume.cursor.owner > ownerCount) {
    throw corrupt('Neighbourhood cursor names an absent owner position', { path: resume.cursor.path, ordinal: ordinal.toString() });
  }
  return resume.cursor.owner;
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
