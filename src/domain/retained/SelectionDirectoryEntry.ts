import ConeRecordError from '../errors/ConeRecordError.ts';
import OrdinalChunk from './OrdinalChunk.ts';

/** Constructor fields of a selection directory entry. */
export type SelectionDirectoryEntryFields = {
  readonly chunk: OrdinalChunk;
  /** Bit `b` is set when block `b` of the chunk has a live member; in a presence directory, when any presence index stores a record at that position. */
  readonly liveBlocks: bigint;
};

/**
 * One chunk a selection directory lists (#816, F1 decision): the chunk, and
 * a 64-bit mask of its blocks that have a live member. A reader opens only
 * the blocks the mask names. The chunk is listed once it has a dot with an
 * owner (E1); its mask can be zero when every dot of it is removed.
 *
 * The presence directory (#1293) is shared by every property key and by byte
 * content. There a bit says that at least one of those indexes stores a
 * block record at the position, with or without members, and it is never
 * cleared. A probe for one key can miss where another key has a block.
 */
export default class SelectionDirectoryEntry {
  readonly chunk: OrdinalChunk;
  readonly liveBlocks: bigint;

  constructor(fields: SelectionDirectoryEntryFields) {
    if (!(fields.chunk instanceof OrdinalChunk)) {
      throw new ConeRecordError('A selection directory entry needs an ordinal chunk');
    }
    const lastSegment = fields.chunk.geometry.ordinals.segmentIndexOf(Number.MAX_SAFE_INTEGER);
    if (fields.chunk.segment.index > lastSegment) {
      throw new ConeRecordError('A selection directory entry must name a reachable ordinal segment', {
        code: 'E_CONE_RECORD_CORRUPT', context: { segment: fields.chunk.segment.index, lastSegment },
      });
    }
    this.chunk = fields.chunk;
    this.liveBlocks = requireMask(fields.liveBlocks, fields.chunk);
    Object.freeze(this);
  }

  /** True when block `block` has a live member. */
  hasLiveBlock(block: number): boolean {
    return ((this.liveBlocks >> BigInt(block)) & 1n) === 1n;
  }

  /** The blocks that have a live member, ascending. */
  blocks(): readonly number[] {
    const blocks = Array.from({ length: this.chunk.geometry.blocksPerChunk() }, (_unused, block) => block);
    return Object.freeze(blocks.filter((block) => this.hasLiveBlock(block)));
  }

  /** This entry with block `block` marked as having a live member. */
  withLiveBlock(block: number): SelectionDirectoryEntry {
    return new SelectionDirectoryEntry({ chunk: this.chunk, liveBlocks: this.liveBlocks | (1n << BigInt(block)) });
  }

  /** This entry with block `block` marked as having no live member. */
  withoutLiveBlock(block: number): SelectionDirectoryEntry {
    return new SelectionDirectoryEntry({ chunk: this.chunk, liveBlocks: this.liveBlocks & ~(1n << BigInt(block)) });
  }

  equals(other: SelectionDirectoryEntry): boolean {
    return other.chunk.equals(this.chunk) && other.liveBlocks === this.liveBlocks;
  }
}

function requireMask(mask: bigint, chunk: OrdinalChunk): bigint {
  if (typeof mask !== 'bigint' || mask < 0n || mask >= 1n << BigInt(chunk.geometry.blocksPerChunk())) {
    throw new ConeRecordError('A selection directory mask names only the blocks of its chunk', {
      context: { chunk: chunk.toString(), mask: String(mask) },
    });
  }
  return mask;
}
