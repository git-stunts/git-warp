import { Dot } from '../../crdt/Dot.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import type SelectionGeometry from '../../retained/SelectionGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import { dotsAbsentFrom } from './ConeDotDifference.ts';
import ConeElementPresence from './ConeElementPresence.ts';
import type { ConeElementRecord } from './ConeFoldedElements.ts';
import type ConeFoldedElements from './ConeFoldedElements.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import type { ConeDotSet } from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type { ConeSelectionBlockChange } from './ConeSelectionDirectory.ts';

/** What a fold does to one presence block. */
type PresenceBlock = {
  readonly empty: OrdinalBitmapBlock;
  readonly added: GraphOrdinal[];
  readonly removed: GraphOrdinal[];
  /** Add-dots that an element already had in the block, with the register, before the patch: proof that the block has a record. */
  readonly prior: GraphOrdinal[];
  /** Add-dots that an element already had in the block, with any register, before the patch: proof that the shared directory marks the position. */
  readonly placed: GraphOrdinal[];
};

/** The dots whose bit a patch takes out of one index. */
type IndexLoss = { readonly index: SelectionIndex; readonly lost: readonly Dot[] };

/** One element's evidence before and after the patch, and the dots that the patch moved. */
type ElementMove = {
  readonly set: ConeDotSet;
  readonly record: ConeElementRecord;
  readonly before: ConeElementPresence;
  readonly after: ConeElementPresence;
  readonly gained: { readonly addDots: readonly Dot[]; readonly carriers: readonly Dot[] };
  readonly lostCarriers: readonly Dot[];
};

/**
 * Finds how one folded patch moves the presence blocks (#816 S3, #1293).
 *
 * Membership and allocation are separate. A block gets its record when an
 * element that retains the register has an add-dot in it, whether or not the
 * element shows the register, and it keeps the record, possibly empty. So a
 * set and a clear that wins over it write the same records in both fold
 * orders. The members follow `ConeElementPresence`, before and after the
 * patch.
 *
 * It opens only the blocks that a register or a dot of the patch moves. A
 * write that changes neither the membership nor the allocation opens and
 * writes no presence record.
 *
 * It refuses with E_CONE_RECORD_CORRUPT when the element's prior record
 * proves that a block had a record and the store has none, also when the
 * shared directory is lost with it (#1317). It also tells the directory
 * which positions that record proves to be marked, so a lost directory does
 * not pass as a new one. Blocks that the patch does not move are not checked.
 */
export default class ConePresenceIndexer {
  static async changes(session: ConeFoldSession, folded: ConeFoldedElements): Promise<readonly ConeSelectionBlockChange[]> {
    const blocks = new Map<string, PresenceBlock>();
    for (const move of moves(folded)) {
      for (const { index, lost } of await losses(move, folded)) {
        collect(blocks, { index, move, lost, geometry: session.selection });
      }
    }
    if (blocks.size === 0) {
      return [];
    }
    const stored = await session.read([...blocks.values()].map(({ empty }) => empty.key()));
    return [...blocks.values()].map((block) => changeOf(stored, block));
  }
}

/** The elements that hold a register. Registers only grow, so an element without one never was in a presence index. */
function moves({ before, nodes, edges }: ConeFoldedElements): readonly ElementMove[] {
  return [
    ...nodes.filter(holdsRegister).map((record) => moveOf('node', before.node(record.nodeId), record)),
    ...edges.filter(holdsRegister).map((record) => moveOf('edge', before.edge(record.edgeKey), record)),
  ];
}

function holdsRegister(record: ConeElementRecord): boolean {
  return record.props.size > 0;
}

function moveOf(set: ConeDotSet, prior: ConeElementRecord, record: ConeElementRecord): ElementMove {
  const before = ConeElementPresence.of(prior);
  const after = ConeElementPresence.of(record);
  return {
    set, record, before, after,
    gained: { addDots: dotsAbsentFrom(after.addDots, before.addDots), carriers: dotsAbsentFrom(after.carriers, before.carriers) },
    lostCarriers: dotsAbsentFrom(before.carriers, after.carriers),
  };
}

/**
 * The dots that stop carrying the element's bit, for each index it retains.
 * A legacy dot can tag two elements (#1022), so the other owners of each such
 * dot are read once, and the bit stays while one of them shows the index on
 * that dot.
 */
async function losses(move: ElementMove, folded: ConeFoldedElements): Promise<readonly IndexLoss[]> {
  const others = new Map<string, readonly ConeElementPresence[]>();
  const result: IndexLoss[] = [];
  for (const index of move.after.indexes()) {
    const lost: Dot[] = [];
    for (const dot of dropped(move, index)) {
      const encoded = Dot.encode(dot);
      const owners = others.get(encoded) ?? await otherPresences(dot, move, folded);
      others.set(encoded, owners);
      if (!owners.some((owner) => owner.carries(index, dot))) {
        lost.push(dot);
      }
    }
    result.push({ index, lost });
  }
  return result;
}

async function otherPresences(dot: Dot, move: ElementMove, folded: ConeFoldedElements): Promise<readonly ConeElementPresence[]> {
  const owners = await folded.otherOwners(dot, move.record, 'Presence fold clears a member');
  return owners.map((owner) => ConeElementPresence.of(owner));
}

/** The dots that carried the element's bit in `index` before the patch and do not after it. */
function dropped({ before, after, lostCarriers }: ElementMove, index: SelectionIndex): readonly Dot[] {
  if (!before.shows(index)) {
    return [];
  }
  return after.shows(index) ? lostCarriers : before.carriers;
}

/** The dots that carry the element's bit in `index` after the patch and did not before it. */
function added({ before, after, gained }: ElementMove, index: SelectionIndex): readonly Dot[] {
  if (!after.shows(index)) {
    return [];
  }
  return before.shows(index) ? gained.carriers : after.carriers;
}

/** Records what the patch does to the blocks of one index for one element. */
function collect(
  blocks: Map<string, PresenceBlock>,
  change: { readonly index: SelectionIndex; readonly move: ElementMove; readonly lost: readonly Dot[]; readonly geometry: SelectionGeometry },
): void {
  const { index, move, lost, geometry } = change;
  const touched = new Set<PresenceBlock>();
  const blockOf = (ordinal: GraphOrdinal): PresenceBlock => {
    const empty = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, geometry);
    const key = empty.key().toString();
    const block = blocks.get(key) ?? { empty, added: [], removed: [], prior: [], placed: [] };
    blocks.set(key, block);
    touched.add(block);
    return block;
  };
  const ordinalOf = (dot: Dot): GraphOrdinal => GraphOrdinal.fromDot(move.set, dot);
  const retained = move.before.retains(index);
  // Allocation: every add-dot under a register the element did not have, and every new add-dot under one it had.
  (retained ? move.gained.addDots : move.after.addDots).map(ordinalOf).forEach(blockOf);
  added(move, index).map(ordinalOf).forEach((ordinal) => blockOf(ordinal).added.push(ordinal));
  lost.map(ordinalOf).forEach((ordinal) => blockOf(ordinal).removed.push(ordinal));
  touched.forEach((block) => { prove(block, index, move); });
}

/** Records what the element's record before the patch proves about a block and its position. */
function prove(block: PresenceBlock, index: SelectionIndex, { set, before }: ElementMove): void {
  if (before.indexes().length === 0) {
    return;
  }
  const held = before.addDots.map((dot) => GraphOrdinal.fromDot(set, dot)).filter((ordinal) => covers(block.empty, ordinal));
  block.placed.push(...held);
  block.prior.push(...(before.retains(index) ? held : []));
}

/** True when `ordinal` lies in `block`. */
function covers({ chunk, block }: OrdinalBitmapBlock, ordinal: GraphOrdinal): boolean {
  return chunk.holds(ordinal) && Math.floor(chunk.offsetOf(ordinal) / chunk.geometry.blockSpan) === block;
}

function changeOf(stored: ConeRecordSnapshot, { empty, added: gained, removed, prior, placed }: PresenceBlock): ConeSelectionBlockChange {
  const before = stored.selectionBlock(empty.index, empty.chunk, empty.block);
  if (before === null && prior.length > 0) {
    throw new ConeRecordError('Presence fold needs a block that the element record proves, and the block has no record', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { index: empty.index.toString(), chunk: empty.chunk.toString(), block: empty.block },
    });
  }
  const kept = removed.reduce((block, ordinal) => block.withoutOrdinal(ordinal), before ?? empty);
  return { empty, before, after: gained.reduce((block, ordinal) => block.withOrdinal(ordinal), kept), mark: placed.length > 0 ? 'proven' : 'unproven' };
}
