import type { Dot } from '../../crdt/Dot.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionGeometry from '../../retained/SelectionGeometry.ts';
import ConeEdgeRecord from './ConeEdgeRecord.ts';
import ConeElementPresence from './ConeElementPresence.ts';
import ConeNodeRecord from './ConeNodeRecord.ts';
import type { ConeDotSet } from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type { ConeDirectoryProof } from './ConeSelectionDirectory.ts';

/**
 * What the records of a patch's elements, as they were before the patch,
 * prove about the presence plane (#1293).
 *
 * An element with a register and an add-dot had a block of each index it
 * retained at that add-dot, and the shared directory of its OR-Set marked
 * the position. The record of each node and edge that the patch names counts,
 * also when the patch does not change it. The co-owners of a legacy shared
 * dot, which the fold reads to clear a member, do not count. It reads nothing
 * itself, so it proves nothing about the elements that the patch does not
 * name; a check of the whole plane finds such damage (#1660).
 */
export default class ConePresenceProof {
  /** The elements that had a register and an add-dot at a position, by position. */
  readonly #holders = new Map<string, Set<ConeElementPresence>>();
  readonly #sets = new Set<ConeDotSet>();

  constructor(before: ConeRecordSnapshot, geometry: SelectionGeometry) {
    for (const record of before.records()) {
      if (record instanceof ConeNodeRecord) {
        this.#hold('node', ConeElementPresence.of(record), geometry);
      } else if (record instanceof ConeEdgeRecord) {
        this.#hold('edge', ConeElementPresence.of(record), geometry);
      }
    }
    Object.freeze(this);
  }

  /** True when `block` had a record before the patch. */
  provesBlock(block: OrdinalBitmapBlock): boolean {
    return [...this.#holders.get(positionOf(block)) ?? []].some((holder) => holder.retains(block.index));
  }

  /** What the shared directory of the block's OR-Set must hold before the patch. */
  ofDirectory(block: OrdinalBitmapBlock): ConeDirectoryProof {
    if (this.#holders.has(positionOf(block))) {
      return 'mark';
    }
    return this.#sets.has(block.chunk.segment.kind) ? 'roots' : 'none';
  }

  #hold(set: ConeDotSet, holder: ConeElementPresence, geometry: SelectionGeometry): void {
    if (holder.indexes().length === 0) {
      return;
    }
    for (const dot of holder.addDots) {
      const position = positionOf(placeOf(set, dot, geometry));
      this.#holders.set(position, (this.#holders.get(position) ?? new Set()).add(holder));
      this.#sets.add(set);
    }
  }
}

function placeOf(set: ConeDotSet, dot: Dot, geometry: SelectionGeometry): Pick<OrdinalBitmapBlock, 'chunk' | 'block'> {
  const ordinal = GraphOrdinal.fromDot(set, dot);
  const chunk = OrdinalChunk.of(ordinal, geometry);
  return { chunk, block: Math.floor(chunk.offsetOf(ordinal) / geometry.blockSpan) };
}

/** A block's place in its OR-Set, whatever its index. A chunk's text names its OR-Set. */
function positionOf({ chunk, block }: Pick<OrdinalBitmapBlock, 'chunk' | 'block'>): string {
  return `${chunk.toString()}:${String(block)}`;
}
