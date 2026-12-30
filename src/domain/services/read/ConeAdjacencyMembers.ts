import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../retained/SelectionGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import ConeDirectoryChunks, { type DirectoryChunk } from './ConeDirectoryChunks.ts';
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

type ResumeState = { pending: Resume | null };
type Walk = { readonly resume: Resume | null; readonly state: ResumeState };

type MemberGenerator = AsyncGenerator<ConeAdjacencyMember, ReadBudgetExhausted | null, undefined>;

/** Visits the members of an adjacency index, chunk by chunk, and charges each record before it reads it. */
export default class ConeAdjacencyMembers {
  readonly #cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly #basis: ConeBasis;
  readonly #index: SelectionIndex;
  readonly #meter: ReadMeter;
  readonly #addresses: Map<string, OrdinalAddressPage>;
  readonly #geometry = OrdinalGeometry.dotPages();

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
    const chunks = new ConeDirectoryChunks({
      directory: { index: this.#index, set: 'edge' }, layout: this.#cone.directory,
      read: async (keys) => await this.#records(keys), cursor: 'Neighbourhood cursor',
    }).from(resume === null ? null : { chunk: OrdinalChunk.of(resume.member, SelectionGeometry.chunks()), path: resume.cursor.path });
    const walk: Walk = { resume, state: { pending: resume } };
    let next = await chunks.next();
    while (next.done !== true) {
      const end = yield* this.#blocks(next.value, walk);
      if (end !== null) {
        return end;
      }
      next = await chunks.next();
    }
    return next.value;
  }

  async *#blocks({ path, entry: current }: DirectoryChunk, walk: Walk): MemberGenerator {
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

  async *#block(path: string, empty: OrdinalBitmapBlock, walk: Walk): MemberGenerator {
    const blocks = await this.#records([empty.key()]);
    if (blocks instanceof ReadBudgetExhausted) {
      return blocks;
    }
    const members = ConeSelectionMembership.members(blocks, empty);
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
    const records = await this.#records([key]);
    if (records instanceof ReadBudgetExhausted) {
      return records;
    }
    const page = new OrdinalAddressPage(this.#geometry, records.dotPage('edge', ordinal.writerId, this.#geometry.pageIndexOf(ordinal.counter)));
    this.#addresses.set(key.toString(), page);
    return page;
  }

  /** Reads the records at `keys`, charging one for each before the read; it reads none when the charge does not fit. */
  async #records(keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot | ReadBudgetExhausted> {
    if (!this.#meter.charge(keys.length)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    return await this.#cone.reader.records(this.#basis.root, keys);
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
