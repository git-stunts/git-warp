import CompleteCoverage from '../../api/CompleteCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type OpticReading from '../../api/OpticReading.ts';
import { Dot } from '../../crdt/Dot.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import SelectionPhysicalGuardError from '../../errors/SelectionPhysicalGuardError.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../retained/SelectionGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import ConeDirectoryChunks, { type PageRecordRead } from './ConeDirectoryChunks.ts';
import PhysicalReadGuard, { type PhysicalReadGuardOptions } from './PhysicalReadGuard.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';
import RecentlyKept from './RecentlyKept.ts';
import SelectionCursor from './SelectionCursor.ts';
import type SelectionDecision from './SelectionDecision.ts';
import type SelectionPlan from './SelectionPlan.ts';
import type { SelectionDecider } from './SelectionPlan.ts';

type Scope<Reading> = {
  readonly cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly basis: ConeBasis;
  readonly plan: SelectionPlan<Reading>;
  readonly guard?: PhysicalReadGuardOptions | undefined;
};

/** What a page reads with: its two meters. */
type PageMeters = { readonly meter: ReadMeter; readonly guard: PhysicalReadGuard };

/** One page: its size, its meters, where it started, and the position after the last element it emitted. */
type Page<Reading> = PageMeters & {
  readonly size: number;
  readonly from: SelectionCursor;
  readonly decide: SelectionDecider<Reading>;
  readonly decisions: RecentlyKept<SelectionDecision<Reading>>;
  position: SelectionCursor;
  emitted: number;
  /** The adds the last step resolved together; the next step takes up to twice as many. */
  step: number;
};

/** The members of one block that every index read so far shares, as offsets in the block. */
type SharedBlock = { readonly block: number; readonly offsets: readonly number[] };

/** One add of the intersection, and what the selection decided for each element it tagged. */
type Member<Reading> = { readonly ordinal: GraphOrdinal; readonly owners: readonly SelectionDecision<Reading>[] };

type Selected<Reading> = AsyncGenerator<Reading, PageEnd<SelectionCursor> | null, undefined>;

const READING_RECORDS = 1;
/** What is shared before the first index is read. */
const EVERY_OFFSET: readonly number[] = Object.freeze(Array.from({ length: SelectionGeometry.chunks().blockSpan }, (_unused, offset) => offset));
/** The adds whose address pages and records one step reads together. */
const MEMBER_BATCH = 64;

/**
 * Pages through the nodes or edges that meet a selection, under one fixed basis (#816 S4). The
 * plan names the directory to walk, the indexes to intersect, and how records decide an element.
 * For each chunk the walk reads the marked blocks of the first index, then the blocks of the
 * next index only where the intersection is not empty. It then resolves the shared ordinals
 * through their address pages and opens the records of the elements they name. So it opens no
 * address page and no record outside the intersection, and it keeps the blocks of one chunk and
 * the records of one batch.
 *
 * It intersects the stored 1,024-bit blocks themselves. It builds no Roaring bitmap in WASM
 * memory, so there is none to dispose.
 *
 * An element is a member at one or more of its adds, and is emitted at the first of them, so
 * elements come by writer and then counter of that add, the same in every fold order. A dot that
 * two elements tagged (#1022) carries the bits of both, so the record decides which of them meets
 * the selection.
 *
 * The observer is charged one record and the canonical bytes of the reading for each element, and
 * nothing else: the presence directory is shared by every property key, so a charge for a storage
 * record would show activity on keys the question does not name. The `PhysicalReadGuard` counts
 * every record the page asks for. After its full size a page looks for one more element, so it
 * continues only if there is one.
 *
 * A node can have thousands of live adds, and each one is a member. The page decides each element
 * once and keeps the decision, and a step that does not end the page doubles the next one. So
 * the work follows the members, at every page size.
 *
 * `E_CONE_RECORD_CORRUPT` refuses an index that disagrees with the records: a block that the plan
 * says must be there, a member without an address or a record, and a member that no record supports.
 */
export default class ConeSelectionPager<Reading extends OpticReading | OpticEdgeReading> extends ReadPager<SelectionCursor> {
  readonly #scope: Scope<Reading>;
  readonly #addresses = OrdinalGeometry.dotPages();

  constructor(scope: Scope<Reading>) {
    super();
    this.#scope = Object.freeze({ ...scope });
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging what the observer sees to `meter`. */
  async *page(from: SelectionCursor, size: number, meter: ReadMeter): AsyncGenerator<Reading, PageEnd<SelectionCursor>, undefined> {
    const guard = new PhysicalReadGuard(this.#scope.guard, () => new SelectionPhysicalGuardError());
    const { plan, cone } = this.#scope;
    const read: PageRecordRead = async (keys) => await this.#records({ meter, guard }, keys);
    const page: Page<Reading> = { size, meter, guard, from, decide: plan.decider(read), decisions: new RecentlyKept(), position: from, emitted: 0, step: 0 };
    const start = from.chunk(SelectionGeometry.chunks());
    const chunks = new ConeDirectoryChunks({
      directory: plan.directory, layout: cone.directory, read, cursor: plan.cursor,
    }).from(start === null ? null : { chunk: start, path: null });
    let next = await chunks.next();
    while (next.done !== true) {
      const end = yield* this.#chunk(page, next.value.entry);
      if (end !== null) {
        return end;
      }
      next = await chunks.next();
    }
    return next.value === null ? CompleteCoverage.INSTANCE : new ReadBudgetStop(page.position);
  }

  async *#chunk(page: Page<Reading>, entry: SelectionDirectoryEntry): Selected<Reading> {
    const offsets = await this.#intersection(page, entry);
    if (offsets instanceof ReadBudgetExhausted) {
      return new ReadBudgetStop(page.position);
    }
    let at = 0;
    while (at < offsets.length) {
      // One more than the page can still emit, to learn whether it continues; more when earlier steps did not fill it.
      page.step = Math.min(MEMBER_BATCH, Math.max(page.size - page.emitted + 1, page.step * 2));
      const batch = offsets.slice(at, at + page.step);
      const members = await this.#members(page, batch.map((offset) => entry.chunk.ordinalAt(offset)));
      if (members instanceof ReadBudgetExhausted) {
        return new ReadBudgetStop(page.position);
      }
      const end = yield* this.#emit(page, members);
      if (end !== null) {
        return end;
      }
      at += batch.length;
    }
    return null;
  }

  /** The chunk offsets that every index of the plan shares, from the page's start on. */
  async #intersection(page: Page<Reading>, entry: SelectionDirectoryEntry): Promise<readonly number[] | ReadBudgetExhausted> {
    const { chunk } = entry;
    const span = chunk.geometry.blockSpan;
    const first = page.from.firstOffset(chunk);
    let shared: readonly SharedBlock[] = entry.blocks().filter((block) => (block + 1) * span > first).map((block) => ({ block, offsets: EVERY_OFFSET }));
    for (const index of this.#scope.plan.indexes) {
      if (shared.length === 0) {
        return [];
      }
      const probes = shared.map(({ block }) => OrdinalBitmapBlock.empty(index, chunk, block));
      const stored = await this.#records(page, probes.map((probe) => probe.key()));
      if (stored instanceof ReadBudgetExhausted) {
        return stored;
      }
      shared = shared.flatMap((block) => sharedWith(block, this.#block(stored, { index, chunk, block: block.block })));
    }
    return shared.flatMap(({ block, offsets }) => offsets.map((offset) => block * span + offset)).filter((offset) => offset >= first);
  }

  /** The stored block of an index, null when the index has none there, unless the plan says that the fold never leaves it so. */
  #block(stored: ConeRecordSnapshot, at: { readonly index: SelectionIndex; readonly chunk: OrdinalChunk; readonly block: number }): OrdinalBitmapBlock | null {
    const { index, chunk, block } = at;
    const found = stored.selectionBlock(index, chunk, block);
    const defect = this.#scope.plan.blockDefect(index, found);
    if (defect !== null) {
      throw corrupt(defect, { index: index.toString(), chunk: chunk.toString(), block });
    }
    return found;
  }

  /** The elements each ordinal's add tagged. It reads the address pages of the batch, and then decides each element once. */
  async #members(page: Page<Reading>, ordinals: readonly GraphOrdinal[]): Promise<readonly Member<Reading>[] | ReadBudgetExhausted> {
    const pages = await this.#records(page, distinct(ordinals.map((ordinal) => OrdinalAddressPage.keyOf(ordinal, this.#addresses))));
    if (pages instanceof ReadBudgetExhausted) {
      return pages;
    }
    const tagged = ordinals.map((ordinal) => ({ ordinal, ids: this.#owners(pages, ordinal) }));
    const decided = await decisions(page, new Set(tagged.flatMap(({ ids }) => ids)));
    if (decided instanceof ReadBudgetExhausted) {
      return decided;
    }
    return tagged.map(({ ordinal, ids }) => this.#member(ordinal, ids.map((id) => requireDecision(decided, id, ordinal))));
  }

  #owners(pages: ConeRecordSnapshot, ordinal: GraphOrdinal): readonly string[] {
    const { directory: { set, index } } = this.#scope.plan;
    const page = pages.dotPage(set, ordinal.writerId, this.#addresses.pageIndexOf(ordinal.counter));
    return ConeSelectionMembership.taggedOwners(new OrdinalAddressPage(this.#addresses, page), ordinal, index);
  }

  /** The member at `ordinal`. The fold set each of its bits for an element that the add tagged, so a bit that no record supports is corrupt. */
  #member(ordinal: GraphOrdinal, owners: readonly SelectionDecision<Reading>[]): Member<Reading> {
    const dot = Dot.encode(ordinal.dot());
    const unsupported = this.#scope.plan.indexes.find((index) => !owners.some((owner) => owner.carries(index, dot)));
    if (unsupported !== undefined) {
      throw corrupt('Selection index names an add that no record supports', { index: unsupported.toString(), ordinal: ordinal.toString() });
    }
    return { ordinal, owners };
  }

  /** Emits the selected elements of a batch, each at its first member. */
  *#emit(page: Page<Reading>, members: readonly Member<Reading>[]): Generator<Reading, PageEnd<SelectionCursor> | null, undefined> {
    for (const { ordinal, id, reading } of members.flatMap((member) => emissions(page.from, member))) {
      if (page.emitted === page.size) {
        return page.position;
      }
      if (!page.meter.chargeReading(READING_RECORDS, this.#scope.plan.bytes(id))) {
        return new ReadBudgetStop(page.position);
      }
      page.emitted += 1;
      page.position = SelectionCursor.past(ordinal, id);
      yield reading();
    }
    return null;
  }

  /** Reads cone records at the session's basis, unless the read was cancelled. The guard counts them first. */
  async #records(page: PageMeters, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot | ReadBudgetExhausted> {
    if (page.meter.cancelled) {
      return ReadBudgetExhausted.INSTANCE;
    }
    page.guard.admit(keys.length);
    return await this.#scope.cone.reader.records(this.#scope.basis.root, keys);
  }
}

/** What a page emits at one member, after the position it starts at. */
function emissions<Reading>(from: SelectionCursor, { ordinal, owners }: Member<Reading>): readonly { readonly ordinal: GraphOrdinal; readonly id: string; readonly reading: () => Reading }[] {
  const dot = ordinal.dot();
  return owners.flatMap((owner) => {
    const reading = owner.emissionAt(dot);
    return reading === null || from.passed(ordinal, owner.id) ? [] : [{ ordinal, id: owner.id, reading }];
  });
}

/** The decision of each element in `named` that has its records, by id. It decides only the elements that the page does not keep. */
async function decisions<Reading>(page: Page<Reading>, named: ReadonlySet<string>): Promise<ReadonlyMap<string, SelectionDecision<Reading>> | ReadBudgetExhausted> {
  const decided = new Map([...named].flatMap((id) => {
    const kept = page.decisions.recall(id);
    return kept === null ? [] : [[id, kept] as const];
  }));
  const undecided = [...named].filter((id) => !decided.has(id));
  if (undecided.length === 0) {
    return decided;
  }
  const found = await page.decide(undecided);
  if (found instanceof ReadBudgetExhausted) {
    return found;
  }
  for (const decision of found) {
    page.decisions.keep(decision.id, decision, decision.adds);
    decided.set(decision.id, decision);
  }
  return decided;
}

/** The offsets both hold, or nothing when they share none. */
function sharedWith({ block, offsets }: SharedBlock, stored: OrdinalBitmapBlock | null): readonly SharedBlock[] {
  const held = new Set(offsets);
  const both = (stored?.offsets() ?? []).filter((offset) => held.has(offset));
  return both.length === 0 ? [] : [{ block, offsets: both }];
}

function distinct(keys: readonly ConeRecordKey[]): readonly ConeRecordKey[] {
  return [...new Map(keys.map((key) => [key.toString(), key])).values()];
}

function requireDecision<Reading>(decided: ReadonlyMap<string, SelectionDecision<Reading>>, id: string, ordinal: GraphOrdinal): SelectionDecision<Reading> {
  const decision = decided.get(id);
  if (decision === undefined) {
    throw corrupt('Selection index names an element whose record is absent', { id, ordinal: ordinal.toString() });
  }
  return decision;
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
