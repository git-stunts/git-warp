import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage from '../../retained/SelectionDirectoryPage.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import type ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import type ReadMeter from './ReadMeter.ts';

/** One member of an adjacency index: where it is listed, and the edges it names that the index selects. */
export type ConeAdjacencyMember = {
  readonly page: number;
  readonly ordinal: GraphOrdinal;
  readonly owners: readonly string[];
  /** The first owner to read: the cursor's owner at the resumed member, otherwise 0. */
  readonly first: number;
};

/** The members to step over when a walk resumes: everything before the cursor's member. */
type Resume = { readonly cursor: ConeNeighbourhoodCursor; readonly member: GraphOrdinal };

type MemberGenerator = AsyncGenerator<ConeAdjacencyMember, ReadBudgetExhausted | null, undefined>;

const ONE_RECORD = 1;

/**
 * Walks the members of one adjacency selection index lazily (#1052 on the #816 S2 plane).
 * It opens a directory page, then each block its entries mark, then the address page of
 * each member, only when the walk reaches them, and charges each record to the meter before
 * it reads it. Members come in ordinal order: by writer, then by counter. A directory page
 * that is not full is the last page, so the walk reads no page after it. The address pages a
 * walk opened are kept in `addresses`, which the caller may share between walks of one page.
 */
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

  /** The members from `from` on, or the budget's refusal of the next record. */
  async *from(from: ConeNeighbourhoodCursor): MemberGenerator {
    const resume = resumeOf(from);
    let previous: SelectionDirectoryPage | null = null;
    for (let pageIndex = from.page; continues(previous); pageIndex += 1) {
      const page = await this.#directoryPage(pageIndex);
      if (!(page instanceof SelectionDirectoryPage)) {
        return this.#ended(page, { previous, resume, pageIndex });
      }
      requireAscending(previous, page);
      const end = yield* this.#entries(page, resume);
      if (end !== null) {
        return end;
      }
      previous = page;
    }
    return null;
  }

  /**
   * The end of a walk at an absent directory page. An absent first page of a fresh walk is an
   * empty index. A directory that ends on a full page has lost its next page (M-F-5), and a
   * resumed walk whose cursor names a member has lost the page that lists it (r4799958528).
   */
  #ended(page: ReadBudgetExhausted | null, at: { readonly previous: SelectionDirectoryPage | null; readonly resume: Resume | null; readonly pageIndex: number }): ReadBudgetExhausted | null {
    if (page !== null) {
      return page;
    }
    if (at.previous !== null) {
      throw corrupt('Selection directory ends on a full page, so its next page is lost', at.previous);
    }
    if (at.resume !== null) {
      throw corrupt('Selection directory page of the resumed member is lost', { index: this.#index, pageIndex: at.pageIndex });
    }
    return null;
  }

  async #directoryPage(pageIndex: number): Promise<SelectionDirectoryPage | ReadBudgetExhausted | null> {
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const key = ConeRecordKey.forSelectionDirectoryPage({ index: this.#index, set: 'edge', pageIndex });
    const page = (await this.#cone.reader.records(this.#basis.root, [key])).get(key);
    return page instanceof SelectionDirectoryPage ? page : null;
  }

  async *#entries(page: SelectionDirectoryPage, resume: Resume | null): MemberGenerator {
    const blocks = page.entries
      .flatMap((entry) => entry.blocks().map((block) => OrdinalBitmapBlock.empty(this.#index, entry.chunk, block)))
      .filter((block) => !before(block, resume));
    for (const block of blocks) {
      const end = yield* this.#block(page.pageIndex, block, resume);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#block(pageIndex: number, empty: OrdinalBitmapBlock, resume: Resume | null): MemberGenerator {
    if (!this.#meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const members = ConeSelectionMembership.members(await this.#cone.reader.records(this.#basis.root, [empty.key()]), empty);
    for (const ordinal of members.filter((member) => !precedes(member, resume))) {
      const page = await this.#addressPage(ordinal);
      if (page instanceof ReadBudgetExhausted) {
        return page;
      }
      const owners = ConeSelectionMembership.incidentOwners(page, ordinal, this.#index);
      yield { page: pageIndex, ordinal, owners, first: firstOwner(ordinal, resume) };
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
    const records = await this.#cone.reader.records(this.#basis.root, [key]);
    const page = new OrdinalAddressPage(this.#geometry, records.dotPage('edge', ordinal.writerId, this.#geometry.pageIndexOf(ordinal.counter)));
    this.#addresses.set(key.toString(), page);
    return page;
  }
}

function resumeOf(cursor: ConeNeighbourhoodCursor): Resume | null {
  return cursor.member === null ? null : { cursor, member: cursor.member };
}

/** A walk reads the next directory page only after a full one: a page that is not full is the last. */
function continues(previous: SelectionDirectoryPage | null): boolean {
  return previous === null || previous.isFull();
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

/** Each page's first entry sorts after the previous page's last entry. */
function requireAscending(previous: SelectionDirectoryPage | null, page: SelectionDirectoryPage): void {
  if (previous === null) {
    return;
  }
  const last: SelectionDirectoryEntry | undefined = previous.entries.at(-1);
  const first: SelectionDirectoryEntry | undefined = page.entries[0];
  if (last !== undefined && first !== undefined && last.chunk.compare(first.chunk) >= 0) {
    throw corrupt('Selection directory pages are not in ascending order', page);
  }
}

function corrupt(message: string, page: { readonly index: SelectionIndex; readonly pageIndex: number }): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context: { index: page.index.toString(), pageIndex: page.pageIndex } });
}
