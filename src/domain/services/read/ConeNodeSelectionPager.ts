import CompleteCoverage from '../../api/CompleteCoverage.ts';
import type NodeSelection from '../../api/NodeSelection.ts';
import OpticReading from '../../api/OpticReading.ts';
import { Dot } from '../../crdt/Dot.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import SelectionPhysicalGuardError from '../../errors/SelectionPhysicalGuardError.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../retained/OrdinalBitmapBlock.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionDirectoryEntry from '../../retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../retained/SelectionGeometry.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import ConeDirectoryChunks from './ConeDirectoryChunks.ts';
import NodeSelectionDecision from './NodeSelectionDecision.ts';
import NodeSelectionDecisions from './NodeSelectionDecisions.ts';
import NodeSelectionCursor from './NodeSelectionCursor.ts';
import PhysicalReadGuard, { type PhysicalReadGuardOptions } from './PhysicalReadGuard.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';

type Scope = {
  readonly cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly basis: ConeBasis;
  readonly selection: NodeSelection;
  readonly guard?: PhysicalReadGuardOptions | undefined;
};

/** One page: its size, its two meters, where it started, and the position after the last node it emitted. */
type Page = {
  readonly size: number;
  readonly meter: ReadMeter;
  readonly guard: PhysicalReadGuard;
  readonly from: NodeSelectionCursor;
  readonly decisions: NodeSelectionDecisions;
  position: NodeSelectionCursor;
  emitted: number;
  /** The adds the last step resolved together; the next step takes up to twice as many. */
  step: number;
};

/** The members of one block that every index read so far shares, as offsets in the block. */
type SharedBlock = { readonly block: number; readonly offsets: readonly number[] };

/** One add of the intersection, and what the selection decided for each node it tagged. */
type Member = { readonly ordinal: GraphOrdinal; readonly owners: readonly NodeSelectionDecision[] };

type Selected = AsyncGenerator<OpticReading, PageEnd<NodeSelectionCursor> | null, undefined>;

const READING_RECORDS = 1;
/** The presence indexes of an OR-Set share one directory, so any of them names it. */
const PRESENCE_DIRECTORY = SelectionIndex.content();
/** What is shared before the first index is read. */
const EVERY_OFFSET: readonly number[] = Object.freeze(Array.from({ length: SelectionGeometry.chunks().blockSpan }, (_unused, offset) => offset));
/** The adds whose address pages and node records one step reads together. */
const MEMBER_BATCH = 64;

/**
 * Pages through the live nodes that meet a selection, under one fixed basis (#816 S4). It
 * walks the shared presence directory of the node OR-Set. For each chunk it reads the marked
 * blocks of the first index, then the blocks of the next index only where the intersection is
 * not empty, and last the `live` blocks. It then resolves the shared ordinals through their
 * address pages and opens the records of the nodes they name. So it opens no address page and
 * no node record outside the intersection, and it keeps the blocks of one chunk and the
 * records of one batch.
 *
 * It intersects the stored 1,024-bit blocks themselves. It builds no Roaring bitmap in WASM
 * memory, so there is none to dispose.
 *
 * A node has one ordinal for each live add, and is emitted at the first of them, so nodes come
 * by writer and then counter of that add, the same in every fold order. A dot that two nodes
 * tagged (#1022) carries the bits of both, so the record decides which of them meets the
 * selection.
 *
 * The observer is charged one record and the canonical bytes of the reading for each node, and
 * nothing else: the directory is shared by every property key, so a charge for a storage record
 * would show activity on keys the question does not name. The `PhysicalReadGuard` counts every
 * record the page asks for. After its full size a page looks for one more node, so it continues
 * only if there is one.
 *
 * A node can have thousands of live adds, and each one is a member. The page decides each node
 * once and keeps the decision, and a step that does not end the page doubles the next one. So
 * the work follows the members, at every page size.
 *
 * `E_CONE_RECORD_CORRUPT` refuses an index that disagrees with the records: a member without a
 * `live` block, an address or a node record, and a member that no record supports.
 */
export default class ConeNodeSelectionPager extends ReadPager<NodeSelectionCursor> {
  readonly #scope: Scope;
  readonly #indexes: readonly SelectionIndex[];
  readonly #addresses = OrdinalGeometry.dotPages();

  constructor(scope: Scope) {
    super();
    this.#scope = Object.freeze({ ...scope });
    this.#indexes = indexesOf(scope.selection);
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging what the observer sees to `meter`. */
  async *page(from: NodeSelectionCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticReading, PageEnd<NodeSelectionCursor>, undefined> {
    const guard = new PhysicalReadGuard(this.#scope.guard, () => new SelectionPhysicalGuardError());
    const page: Page = { size, meter, guard, from, decisions: new NodeSelectionDecisions(), position: from, emitted: 0, step: 0 };
    const start = from.chunk(SelectionGeometry.chunks());
    const chunks = new ConeDirectoryChunks({
      directory: { index: PRESENCE_DIRECTORY, set: 'node' }, layout: this.#scope.cone.directory,
      read: async (keys) => await this.#records(page, keys), cursor: 'Node selection cursor',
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

  async *#chunk(page: Page, entry: SelectionDirectoryEntry): Selected {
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

  /** The chunk offsets that every index of the selection and the `live` index share, from the page's start on. */
  async #intersection(page: Page, entry: SelectionDirectoryEntry): Promise<readonly number[] | ReadBudgetExhausted> {
    const { chunk } = entry;
    const span = chunk.geometry.blockSpan;
    const first = page.from.firstOffset(chunk);
    let shared: readonly SharedBlock[] = entry.blocks().filter((block) => (block + 1) * span > first).map((block) => ({ block, offsets: EVERY_OFFSET }));
    for (const index of [...this.#indexes, LIVENESS_INDEX]) {
      if (shared.length === 0) {
        return [];
      }
      const probes = shared.map(({ block }) => OrdinalBitmapBlock.empty(index, chunk, block));
      const stored = await this.#records(page, probes.map((probe) => probe.key()));
      if (stored instanceof ReadBudgetExhausted) {
        return stored;
      }
      shared = shared.flatMap((block) => sharedWith(block, blockOf(stored, { index, chunk, block: block.block })));
    }
    return shared.flatMap(({ block, offsets }) => offsets.map((offset) => block * span + offset)).filter((offset) => offset >= first);
  }

  /** The nodes each ordinal's add tagged. It reads the address pages of the batch, and then the record of each node once. */
  async #members(page: Page, ordinals: readonly GraphOrdinal[]): Promise<readonly Member[] | ReadBudgetExhausted> {
    const pages = await this.#records(page, distinct(ordinals.map((ordinal) => OrdinalAddressPage.keyOf(ordinal, this.#addresses))));
    if (pages instanceof ReadBudgetExhausted) {
      return pages;
    }
    const tagged = ordinals.map((ordinal) => ({ ordinal, nodeIds: this.#nodeIds(pages, ordinal) }));
    const decided = await this.#decisions(page, new Set(tagged.flatMap(({ nodeIds }) => nodeIds)));
    if (decided instanceof ReadBudgetExhausted) {
      return decided;
    }
    return tagged.map(({ ordinal, nodeIds }) => this.#member(ordinal, nodeIds.map((nodeId) => requireDecision(decided, nodeId, ordinal))));
  }

  /** The decision of each node in `named` that has a record, by node id. It reads only the records of nodes that the page does not keep. */
  async #decisions(page: Page, named: ReadonlySet<string>): Promise<ReadonlyMap<string, NodeSelectionDecision> | ReadBudgetExhausted> {
    const decided = new Map([...named].flatMap((nodeId) => {
      const kept = page.decisions.recall(nodeId);
      return kept === null ? [] : [[nodeId, kept] as const];
    }));
    const unread = [...named].filter((nodeId) => !decided.has(nodeId));
    if (unread.length === 0) {
      return decided;
    }
    const records = await this.#records(page, unread.map((nodeId) => ConeRecordKey.forNode(nodeId)));
    if (records instanceof ReadBudgetExhausted) {
      return records;
    }
    for (const record of unread.flatMap((nodeId) => records.storedNode(nodeId) ?? [])) {
      const decision = new NodeSelectionDecision(record, this.#indexes);
      page.decisions.keep(decision);
      decided.set(record.nodeId, decision);
    }
    return decided;
  }

  #nodeIds(pages: ConeRecordSnapshot, ordinal: GraphOrdinal): readonly string[] {
    const page = pages.dotPage('node', ordinal.writerId, this.#addresses.pageIndexOf(ordinal.counter));
    return ConeSelectionMembership.taggedOwners(new OrdinalAddressPage(this.#addresses, page), ordinal, LIVENESS_INDEX);
  }

  /** The member at `ordinal`. The fold set each of its bits for a node that the add tagged, so a bit that no record supports is corrupt. */
  #member(ordinal: GraphOrdinal, owners: readonly NodeSelectionDecision[]): Member {
    const dot = Dot.encode(ordinal.dot());
    const unsupported = this.#indexes.find((index) => !owners.some((owner) => owner.carries(index, dot)));
    if (unsupported !== undefined) {
      throw corrupt('Selection index names a node whose record does not show it', { index: unsupported.toString(), ordinal: ordinal.toString() });
    }
    if (!owners.some((owner) => owner.holdsLive(dot))) {
      throw corrupt('Selection index names a live add that its node record does not hold', { index: LIVENESS_INDEX.toString(), ordinal: ordinal.toString() });
    }
    return { ordinal, owners };
  }

  /** Emits the selected nodes of a batch, each at its first live add. */
  *#emit(page: Page, members: readonly Member[]): Generator<OpticReading, PageEnd<NodeSelectionCursor> | null, undefined> {
    for (const { ordinal, owners } of members) {
      const dot = ordinal.dot();
      for (const { record } of owners.filter((owner) => owner.emitsAt(dot) && !page.from.passed(ordinal, owner.record.nodeId))) {
        if (page.emitted === page.size) {
          return page.position;
        }
        if (!page.meter.chargeReading(READING_RECORDS, valueByteLength({ subject: record.nodeId, present: true }))) {
          return new ReadBudgetStop(page.position);
        }
        page.emitted += 1;
        page.position = NodeSelectionCursor.past(ordinal, record.nodeId);
        yield readingOf(record);
      }
    }
    return null;
  }

  /** Reads cone records at the session's basis, unless the read was cancelled. The guard counts them first. */
  async #records(page: Page, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot | ReadBudgetExhausted> {
    if (page.meter.cancelled) {
      return ReadBudgetExhausted.INSTANCE;
    }
    page.guard.admit(keys.length);
    return await this.#scope.cone.reader.records(this.#scope.basis.root, keys);
  }
}

/** The presence indexes of a selection: one for each property key, then byte content. */
function indexesOf(selection: NodeSelection): readonly SelectionIndex[] {
  return Object.freeze([
    ...selection.properties.map((key) => SelectionIndex.property(key)),
    ...(selection.content ? [SelectionIndex.content()] : []),
  ]);
}

/**
 * The stored block of an index, null when the index has none there. The shared directory marks
 * a position for any property key, so a presence index can have no block at it. The add of
 * every presence member has an owner, so a `live` block must be there.
 */
function blockOf(stored: ConeRecordSnapshot, at: { readonly index: SelectionIndex; readonly chunk: OrdinalChunk; readonly block: number }): OrdinalBitmapBlock | null {
  const { index, chunk, block } = at;
  const found = stored.selectionBlock(index, chunk, block);
  if (found === null && index.equals(LIVENESS_INDEX)) {
    throw corrupt('Presence block has members at a position without a liveness block', { chunk: chunk.toString(), block });
  }
  return found;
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

function requireDecision(decided: ReadonlyMap<string, NodeSelectionDecision>, nodeId: string, ordinal: GraphOrdinal): NodeSelectionDecision {
  const decision = decided.get(nodeId);
  if (decision === undefined) {
    throw corrupt('Selection index names a node whose record is absent', { nodeId, ordinal: ordinal.toString() });
  }
  return decision;
}

/** The reading that the node question gives for a live node. */
function readingOf(record: ConeNodeRecord): OpticReading {
  const lifecycle = ConePluralityReader.node(record);
  return new OpticReading({ subject: record.nodeId, key: null, present: true, value: null, plurality: lifecycle === null ? [] : [lifecycle] });
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}
