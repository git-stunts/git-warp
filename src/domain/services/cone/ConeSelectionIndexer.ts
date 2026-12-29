import { Dot } from '../../crdt/Dot.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../retained/OrdinalBitmapBlock.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import ConeDotPage from './ConeDotPage.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import ConeRecordOverBound from './ConeRecordOverBound.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import ConeSelectionDirectory, { type ConeSelectionBlockChange, type ConeSelectionDirectoryRecord } from './ConeSelectionDirectory.ts';

type BlockPages = { readonly empty: OrdinalBitmapBlock; readonly pages: ConeDotPage[] };
/** The representatives a fold adds to one block, and those a smaller add-dot of the same writer replaced. */
type BlockMembers = { readonly empty: OrdinalBitmapBlock; readonly added: GraphOrdinal[]; readonly replaced: GraphOrdinal[] };
type IndexedRecord = OrdinalBitmapBlock | ConeSelectionDirectoryRecord;

/** The fold's edges: the records before the patch, and every edge record after it. */
export type ConeFoldedEdges = { readonly before: ConeRecordSnapshot; readonly after: readonly ConeEdgeRecord[] };

/**
 * Keeps the selection plane current for one folded patch (#816).
 *
 * Liveness (S1, F1 decision): it reads only the blocks whose dot pages the
 * patch changed, and replaces each changed page's range with that page's
 * live dots, so a fold rewrites one 1,024-ordinal block, not a whole chunk.
 * A liveness block gets its record when its first dot with an owner is
 * folded and keeps it, possibly empty, because owners only grow (E1).
 *
 * Adjacency and edge labels (S2, D8, #1288): an edge's representatives, the
 * least add-dot of each writer that added it, are members of the `out`
 * index of the edge's `from` node, the `in` index of its `to` node and the
 * index of its label. A writer's later re-adds of the same edge change no
 * representative, so they write only liveness. The members of a block are a
 * function of the edge records, so every fold order gives the same members:
 * when a smaller add-dot of a writer arrives after a larger one (a reused
 * counter, or another writer's patch that carried the dot), the smaller dot
 * replaces the larger one, which stays only where another edge that the
 * dot tagged (#1022) still has it as a representative. A read decides
 * liveness from each named edge's record.
 *
 * A directory changes only when a chunk gets its first block or a block
 * gains or loses its last member. A patch that changes no dot page and no
 * representative reads and writes nothing.
 */
export default class ConeSelectionIndexer {
  /**
   * The blocks and directory records to stage for one fold's changed dot
   * pages and edges, or the directory record whose encoding the store's
   * reader would refuse (#1292 F-1).
   */
  static async index(
    session: ConeFoldSession,
    dots: readonly ConeDotPage[],
    edges: ConeFoldedEdges,
  ): Promise<readonly IndexedRecord[] | ConeRecordOverBound> {
    const liveness = [...blockPages(dots, session).values()];
    const membership = [...(await blockMembers(edges, dots, session)).values()];
    if (liveness.length === 0 && membership.length === 0) {
      return [];
    }
    const stored = await session.read([...liveness, ...membership].map(({ empty }) => empty.key()));
    const changes = [
      ...liveness.map(({ empty, pages }) => livenessChange(stored, empty, pages)),
      ...membership.map((members) => membershipChange(stored, members)),
    ];
    const blocks = changes.flatMap(({ before, after }) => (after === null || (before !== null && after.equals(before)) ? [] : [after]));
    const directory = await ConeSelectionDirectory.records(session, changes);
    return directory instanceof ConeRecordOverBound ? directory : [...blocks, ...directory];
  }
}

/** Changed dot pages by the liveness block that holds them, in the order the fold met them. */
function blockPages(dots: readonly ConeDotPage[], session: ConeFoldSession): Map<string, BlockPages> {
  const groups = new Map<string, BlockPages>();
  for (const page of dots) {
    const empty = OrdinalBitmapBlock.emptyOfDotPage(LIVENESS_INDEX, page, session.selection);
    const key = empty.key().toString();
    const group = groups.get(key) ?? { empty, pages: [] };
    group.pages.push(page);
    groups.set(key, group);
  }
  return groups;
}

/** How the patch moves the adjacency and label blocks: the representatives it adds and those it replaces, by block. */
async function blockMembers(edges: ConeFoldedEdges, dots: readonly ConeDotPage[], session: ConeFoldSession): Promise<Map<string, BlockMembers>> {
  const groups = new Map<string, BlockMembers>();
  const groupOf = (index: SelectionIndex, ordinal: GraphOrdinal): BlockMembers => {
    const empty = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, session.selection);
    const group = groups.get(empty.key().toString()) ?? { empty, added: [], replaced: [] };
    groups.set(empty.key().toString(), group);
    return group;
  };
  for (const edge of edges.after) {
    const before = edges.before.edge(edge.edgeKey).representatives();
    const after = edge.representatives();
    for (const dot of absentFrom(after, before)) {
      const ordinal = GraphOrdinal.fromDot('edge', dot);
      edgeIndexes(edge.edgeKey).forEach((index) => groupOf(index, ordinal).added.push(ordinal));
    }
    for (const dot of absentFrom(before, after)) {
      const holders = await otherHolders(dot, edge.edgeKey, { edges, dots, session });
      const ordinal = GraphOrdinal.fromDot('edge', dot);
      edgeIndexes(edge.edgeKey).filter((index) => !holders.some((holder) => index.selects(holder)))
        .forEach((index) => groupOf(index, ordinal).replaced.push(ordinal));
    }
  }
  return groups;
}

/** The dots of `dots` that `reference` does not hold. */
function absentFrom(dots: readonly Dot[], reference: readonly Dot[]): readonly Dot[] {
  const known = new Set(reference.map((dot) => Dot.encode(dot)));
  return dots.filter((dot) => !known.has(Dot.encode(dot)));
}

/**
 * The other edges that a replaced representative tagged (a legacy shared
 * dot, #1022) and that keep it as a representative after the patch. The
 * dot's page and those edges are read only here, so a fold that replaces no
 * representative reads nothing more.
 *
 * The edge held the dot as a representative, so its page claims the dot for
 * the edge, and every other owner the claim names has an edge record. A
 * store without them is corrupt (E_CONE_RECORD_CORRUPT): read as empty, it
 * would drop a still-live edge from the index (BP-F-1).
 */
async function otherHolders(
  dot: Dot,
  edgeKey: string,
  folded: { readonly edges: ConeFoldedEdges; readonly dots: readonly ConeDotPage[]; readonly session: ConeFoldSession },
): Promise<readonly string[]> {
  const pageIndex = ConeDotPage.pageOf(dot.counter);
  const changed = folded.dots.find((page) => page.set === 'edge' && page.writerId === dot.writerId && page.pageIndex === pageIndex);
  const page = changed ?? (await folded.session.read([ConeRecordKey.forDotPage('edge', dot.writerId, pageIndex)])).dotPage('edge', dot.writerId, pageIndex);
  const encoded = Dot.encode(dot);
  const { owners } = page.claim(dot.counter);
  if (!owners.has(edgeKey)) {
    throw corrupt('Selection fold replaces a representative that its dot page does not claim for the edge', { edgeKey, dot: encoded });
  }
  const others = [...owners].filter((owner) => owner !== edgeKey);
  const after = new Map(folded.edges.after.map((record) => [record.edgeKey, record]));
  const stored = await folded.session.read(others.filter((owner) => !after.has(owner)).map((owner) => ConeRecordKey.forEdge(owner)));
  return others.filter((owner) => {
    const record = after.get(owner) ?? stored.storedEdge(owner);
    if (record === null) {
      throw corrupt('Selection fold replaces a representative whose other holder has no edge record', { edgeKey, dot: encoded, owner });
    }
    return record.representatives().some((held) => Dot.encode(held) === encoded);
  });
}

function corrupt(message: string, context: Readonly<Record<string, string | number>>): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context });
}

/** The indexes an edge's representatives join: `out` of its `from` node, `in` of its `to` node, and its label. */
function edgeIndexes(edgeKey: string): readonly SelectionIndex[] {
  const { from, to, label } = decodeEdgeKey(edgeKey);
  return [SelectionIndex.adjacency('out', from), SelectionIndex.adjacency('in', to), SelectionIndex.label(label)];
}

function livenessChange(stored: ConeRecordSnapshot, empty: OrdinalBitmapBlock, pages: readonly ConeDotPage[]): ConeSelectionBlockChange {
  const before = stored.selectionBlock(LIVENESS_INDEX, empty.chunk, empty.block);
  if (before === null && !pages.some((page) => page.hasOwnedDot())) {
    return { empty, before, after: null };
  }
  return { empty, before, after: pages.reduce((block, page) => block.withPage(page), before ?? empty) };
}

/**
 * The block with its replaced representatives removed and its new ones
 * added.
 *
 * It refuses one case (E_CONE_RECORD_CORRUPT): the fold replaces a
 * representative of the block and the block has no record. A replaced
 * representative was a member, so the block had a record and the store lost
 * it. The refusal does not read the directory, so it also holds when the
 * directory is lost with the block (#1317); the directory, without an entry
 * for the chunk, would take the block for the chunk's first.
 *
 * It refuses nothing else. A block without a record that only gains members
 * is a first write here: the fold holds no evidence that the block existed.
 * The directory then refuses it only if its entry marks the block live.
 */
function membershipChange(stored: ConeRecordSnapshot, { empty, added, replaced }: BlockMembers): ConeSelectionBlockChange {
  const before = stored.selectionBlock(empty.index, empty.chunk, empty.block);
  if (before === null && replaced.length > 0) {
    throw corrupt('Selection fold replaces a representative whose block has no record', {
      index: empty.index.toString(), chunk: empty.chunk.toString(), block: empty.block,
    });
  }
  const kept = replaced.reduce((block, ordinal) => block.withoutOrdinal(ordinal), before ?? empty);
  return { empty, before, after: added.reduce((block, ordinal) => block.withOrdinal(ordinal), kept) };
}
