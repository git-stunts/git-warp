import { Dot } from '../../crdt/Dot.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../retained/OrdinalBitmapBlock.ts';
import type SelectionDirectoryPage from '../../retained/SelectionDirectoryPage.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type ConeDotPage from './ConeDotPage.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import ConeSelectionDirectory, { type ConeSelectionBlockChange } from './ConeSelectionDirectory.ts';

type BlockPages = { readonly empty: OrdinalBitmapBlock; readonly pages: ConeDotPage[] };
type BlockMembers = { readonly empty: OrdinalBitmapBlock; readonly ordinals: GraphOrdinal[] };
type IndexedRecord = OrdinalBitmapBlock | SelectionDirectoryPage;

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
 * first add-dot of each writer that added it, join the `out` index of the
 * edge's `from` node, the `in` index of its `to` node and the index of its
 * label. A writer's later re-adds of the same edge join nothing, so they
 * write only liveness. Representatives only grow and are a function of the
 * folded patches, so the blocks are the same in every fold order; a read
 * decides liveness from each named edge's record.
 *
 * A directory changes only when a chunk gets its first block or a block
 * gains or loses its last member. A patch that changes no dot page and adds
 * no representative reads and writes nothing.
 */
export default class ConeSelectionIndexer {
  /** The blocks and directory pages to stage for one fold's changed dot pages and edges. */
  static async index(
    session: ConeFoldSession,
    dots: readonly ConeDotPage[],
    edges: ConeFoldedEdges,
  ): Promise<readonly IndexedRecord[]> {
    const liveness = [...blockPages(dots, session).values()];
    const membership = [...blockMembers(edges, session).values()];
    if (liveness.length === 0 && membership.length === 0) {
      return [];
    }
    const stored = await session.read([...liveness, ...membership].map(({ empty }) => empty.key()));
    const changes = [
      ...liveness.map(({ empty, pages }) => livenessChange(stored, empty, pages)),
      ...membership.map(({ empty, ordinals }) => membershipChange(stored, empty, ordinals)),
    ];
    const blocks = changes.flatMap(({ before, after }) => (after === null || (before !== null && after.equals(before)) ? [] : [after]));
    return [...blocks, ...await ConeSelectionDirectory.pages(session, changes)];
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

/** The representatives the patch adds, by the adjacency or label block each joins. */
function blockMembers(edges: ConeFoldedEdges, session: ConeFoldSession): Map<string, BlockMembers> {
  const groups = new Map<string, BlockMembers>();
  for (const edge of edges.after) {
    const known = new Set(edges.before.edge(edge.edgeKey).representatives().map((dot) => Dot.encode(dot)));
    for (const dot of edge.representatives().filter((candidate) => !known.has(Dot.encode(candidate)))) {
      const ordinal = GraphOrdinal.fromDot('edge', dot);
      for (const index of edgeIndexes(edge.edgeKey)) {
        const empty = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, session.selection);
        const key = empty.key().toString();
        const group = groups.get(key) ?? { empty, ordinals: [] };
        group.ordinals.push(ordinal);
        groups.set(key, group);
      }
    }
  }
  return groups;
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

function membershipChange(stored: ConeRecordSnapshot, empty: OrdinalBitmapBlock, ordinals: readonly GraphOrdinal[]): ConeSelectionBlockChange {
  const before = stored.selectionBlock(empty.index, empty.chunk, empty.block);
  return { empty, before, after: ordinals.reduce((block, ordinal) => block.withOrdinal(ordinal), before ?? empty) };
}
