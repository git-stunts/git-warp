import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionDirectoryLeaf from '../../retained/SelectionDirectoryLeaf.ts';
import type SelectionDirectoryRoot from '../../retained/SelectionDirectoryRoot.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import ConeSelectionDirectory from '../cone/ConeSelectionDirectory.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import type ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import type ReadMeter from './ReadMeter.ts';

/** One member of an adjacency index: where it is listed, and the edges it names that the index selects. */
export type ConeAdjacencyMember = {
  /** The position of the directory leaf that lists the member: the leaves the root lists, then the tail. */
  readonly leaf: number;
  readonly ordinal: GraphOrdinal;
  readonly owners: readonly string[];
  /** The first owner to read: the cursor's owner at the resumed member, otherwise 0. */
  readonly first: number;
};

/** The members to step over when a walk resumes: everything before the cursor's member. */
type Resume = { readonly cursor: ConeNeighbourhoodCursor; readonly member: GraphOrdinal };

/** A directory that has a tail: its root, if it has one, and the tail read with it. */
type Directory = { readonly root: SelectionDirectoryRoot | null; readonly tail: SelectionDirectoryLeaf };

type MemberGenerator = AsyncGenerator<ConeAdjacencyMember, ReadBudgetExhausted | null, undefined>;

const ONE_RECORD = 1;
/** The root and the tail, which a walk reads together before any leaf. */
const HEAD_RECORDS = 2;

/**
 * Walks the members of one adjacency selection index lazily (#1052 on the #816 S2 plane,
 * over the #1292 directory). It reads the directory's root and tail, then each leaf the root
 * lists, then each block a leaf's entries mark, then the address page of each member, only when
 * the walk reaches them, and charges each record to the meter before it reads it. The tail is
 * the last leaf, so a walk reads no record after it. Members come in ordinal order: by writer,
 * then by counter. The address pages a walk opened are kept in `addresses`, which the caller may
 * share between walks of one page.
 */
export default class ConeAdjacencyMembers {
  readonly #cone: Pick<ConeLaneBasis, 'reader'>;
  readonly #basis: ConeBasis;
  readonly #index: SelectionIndex;
  readonly #meter: ReadMeter;
  readonly #addresses: Map<string, OrdinalAddressPage>;
  readonly #geometry = OrdinalGeometry.dotPages();

  constructor(scope: {
    readonly cone: Pick<ConeLaneBasis, 'reader'>;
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

  /** The members from `from` on, or the budget's refusal of the next record. */
  async *from(from: ConeNeighbourhoodCursor): MemberGenerator {
    const resume = resumeOf(from);
    const directory = await this.#directory(resume);
    if (directory === null || directory instanceof ReadBudgetExhausted) {
      return directory;
    }
    const leaves = leafCount(directory);
    for (let position = this.#firstLeaf(from, leaves); position < leaves; position += 1) {
      const end = yield* this.#leafMembers(directory, position, resume);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  /** The cursor's leaf; a cursor past the directory's leaves names a leaf this basis does not have. */
  #firstLeaf(from: ConeNeighbourhoodCursor, leaves: number): number {
    if (from.leaf >= leaves) {
      throw corrupt('Neighbourhood cursor names a leaf past the selection directory', { index: this.#index.toString(), leaf: from.leaf });
    }
    return from.leaf;
  }

  /** The members of the leaf at `position`, or the budget's refusal of its record. */
  async *#leafMembers(directory: Directory, position: number, resume: Resume | null): MemberGenerator {
    const leaf = await this.#leaf(directory, position);
    if (leaf instanceof ReadBudgetExhausted) {
      return leaf;
    }
    return yield* this.#entries(position, leaf, resume);
  }

  /**
   * The root and the tail, or null for an index without either. An index without either is
   * empty to a fresh walk; a resumed walk whose cursor names a member has lost the leaf that
   * lists it (r4799958528).
   */
  async #directory(resume: Resume | null): Promise<Directory | ReadBudgetExhausted | null> {
    if (!this.#meter.charge(HEAD_RECORDS)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const { root, tail } = await ConeSelectionDirectory.head(async (keys) => await this.#records(keys), { index: this.#index, set: 'edge' });
    if (tail !== null) {
      return { root, tail };
    }
    if (resume !== null) {
      throw corrupt('Selection directory leaf of the resumed member is lost', { index: this.#index.toString(), member: resume.member.toString() });
    }
    return null;
  }

  /** The leaf at `position`: one record for a leaf the root lists; the tail was read with the root. */
  async #leaf(directory: Directory, position: number): Promise<SelectionDirectoryLeaf | ReadBudgetExhausted> {
    const end = directory.root?.ends[position];
    if (directory.root === null || end === undefined) {
      return directory.tail;
    }
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    return await ConeSelectionDirectory.listedLeaf(async (keys) => await this.#records(keys), directory.root, end);
  }

  async *#entries(position: number, leaf: SelectionDirectoryLeaf, resume: Resume | null): MemberGenerator {
    const blocks = leaf.entries
      .flatMap((entry) => entry.blocks().map((block) => OrdinalBitmapBlock.empty(this.#index, entry.chunk, block)))
      .filter((block) => !before(block, resume));
    for (const block of blocks) {
      const end = yield* this.#block(position, block, resume);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#block(position: number, empty: OrdinalBitmapBlock, resume: Resume | null): MemberGenerator {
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
      yield { leaf: position, ordinal, owners, first: firstOwner(ordinal, resume) };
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

/** The leaves of a directory in walk order: the leaves its root lists, then its tail. */
function leafCount(directory: Directory): number {
  return directory.root === null ? 1 : directory.root.ends.length + 1;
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
