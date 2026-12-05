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
import { readNode, requireNode, type ConeSelectionDirectoryRecord } from '../cone/ConeSelectionTree.ts';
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

type MemberGenerator = AsyncGenerator<ConeAdjacencyMember, ReadBudgetExhausted | null, undefined>;

const ONE_RECORD = 1;
/** Both directory roots must be charged before either is read. */
const HEAD_RECORDS = 2;

/** Visits ordered directory buckets and fetches their block masks from the hash tree as needed. */
export default class ConeAdjacencyMembers {
  readonly #cone: ConeLaneBasis;
  readonly #basis: ConeBasis;
  readonly #index: SelectionIndex;
  readonly #meter: ReadMeter;
  readonly #addresses: Map<string, OrdinalAddressPage>;
  readonly #geometry = OrdinalGeometry.dotPages();

  constructor(scope: {
    readonly cone: ConeLaneBasis;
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
    return yield* this.#walk(directory.ordered, directory.hash, resume, start);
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
    if (hashRoot !== null && orderedRoot !== null) {
      return { hash: hashRoot, ordered: orderedRoot };
    }
    if (hashRoot !== null || orderedRoot !== null || resume !== null) {
      throw corrupt('Selection directory is missing a required root', { index: this.#index.toString() });
    }
    return null;
  }

  async *#walk(
    node: ConeSelectionDirectoryRecord, hash: ConeSelectionDirectoryRecord, resume: Resume | null, start: string,
  ): MemberGenerator {
    if (!(node instanceof SelectionDirectoryBranch)) {
      return yield* this.#entries(node.address.path, node.entries, hash, resume, start);
    }
    for (const child of node.children()) {
      if (child.path < start && !start.startsWith(child.path)) {
        continue;
      }
      if (!this.#meter.charge(ONE_RECORD)) {
        return ReadBudgetExhausted.INSTANCE;
      }
      const next = requireNode(await this.#records([child.key()]), child);
      const end = yield* this.#walk(next, hash, resume, start);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#entries(
    path: string, ordered: readonly SelectionDirectoryEntry[], hash: ConeSelectionDirectoryRecord, resume: Resume | null, start: string,
  ): MemberGenerator {
    for (const entry of ordered) {
      const route = SelectionDirectoryRoute.of(entry.chunk, 'ordinal');
      if (route < start) {
        continue;
      }
      if (resume !== null && route === start && resume.cursor.path !== path) {
        throw corrupt('Neighbourhood cursor names a different directory bucket', { index: this.#index.toString(), path });
      }
      const current = await this.#mask(hash, entry);
      if (current instanceof ReadBudgetExhausted) {
        return current;
      }
      for (const index of current.blocks()) {
        const block = OrdinalBitmapBlock.empty(this.#index, current.chunk, index);
        if (!before(block, resume)) {
          const end = yield* this.#block(path, block, resume);
          if (end !== null) {
            return end;
          }
        }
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
      const digit = route[node.fork.path.length];
      if (!route.startsWith(node.fork.path) || digit === undefined || !node.has(Number(digit))) {
        throw corrupt('Selection directory is missing the mask for an ordered chunk', { chunk: entry.chunk.toString() });
      }
      if (!this.#meter.charge(ONE_RECORD)) {
        return ReadBudgetExhausted.INSTANCE;
      }
      const child = node.fork.child(Number(digit));
      node = requireNode(await this.#records([child.key()]), child);
    }
    const found = node.entries.find((candidate) => candidate.chunk.equals(entry.chunk));
    if (found === undefined) {
      throw corrupt('Selection directory is missing the mask for an ordered chunk', { chunk: entry.chunk.toString() });
    }
    return found;
  }

  async *#block(path: string, empty: OrdinalBitmapBlock, resume: Resume | null): MemberGenerator {
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const members = ConeSelectionMembership.members(await this.#records([empty.key()]), empty);
    for (const ordinal of members.filter((member) => !precedes(member, resume))) {
      const page = await this.#addressPage(ordinal);
      if (page instanceof ReadBudgetExhausted) {
        return page;
      }
      const owners = ConeSelectionMembership.incidentOwners(page, ordinal, this.#index);
      yield { path, ordinal, owners, first: firstOwner(ordinal, resume) };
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

function firstOwner(ordinal: GraphOrdinal, resume: Resume | null): number {
  return resume !== null && ordinal.equals(resume.member) ? resume.cursor.owner : 0;
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
