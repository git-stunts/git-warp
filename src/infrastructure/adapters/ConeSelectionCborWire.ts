import z from 'zod';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import RetainedGraphError from '../../domain/errors/RetainedGraphError.ts';
import OrdinalBitmapBlock from '../../domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../domain/retained/OrdinalChunk.ts';
import OrdinalSegment from '../../domain/retained/OrdinalSegment.ts';
import SelectionDirectoryAddress from '../../domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryRoute from '../../domain/retained/SelectionDirectoryRoute.ts';
import SelectionDirectoryEntry from '../../domain/retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../domain/retained/SelectionIndex.ts';

const BITS_PER_BYTE = 8;
/** Bytes of a directory entry's block mask: 64 bits, least significant byte first. */
const MASK_BYTES = 8;

const INDEX_WIRE = z.union([
  z.tuple([z.literal('live')]),
  z.tuple([z.enum(['out', 'in']), z.string()]),
  z.tuple([z.literal('label'), z.string()]),
  z.tuple([z.literal('property'), z.string()]),
  z.tuple([z.literal('content')]),
]);
const BLOCK_WIRE = z.object({
  kind: z.literal('selection-block'), index: INDEX_WIRE, set: z.enum(['node', 'edge']), writer: z.string(),
  segment: z.number(), chunk: z.number(), block: z.number(), members: z.instanceof(Uint8Array),
});
const PREFIX_WIRE = z.tuple([z.number().int().nonnegative(), z.instanceof(Uint8Array)]);
const ADDRESS_WIRE = z.tuple([z.string(), z.enum(['node', 'edge']), z.enum(['hash', 'ordinal']), z.number(), PREFIX_WIRE]);
const BUCKET_WIRE = z.object({
  kind: z.literal('selection-directory-bucket'), address: ADDRESS_WIRE, chunks: z.unknown(),
});
const CHUNKS_WIRE = z.array(z.tuple([z.string(), z.number(), z.number(), z.instanceof(Uint8Array)]));
const BRANCH_WIRE = z.object({
  kind: z.literal('selection-directory-branch'), address: ADDRESS_WIRE, fork: PREFIX_WIRE, counts: z.array(z.number().int().nonnegative()).length(4),
});
type ChunkFields = { readonly kind: 'node' | 'edge'; readonly writerId: string; readonly segment: number; readonly index: number };

/** A selection record of the cone record trie. */
export type SelectionRecord = OrdinalBitmapBlock | SelectionDirectoryBranch | SelectionDirectoryBucket;

/**
 * The selection CBOR records are a bitmap block and two kinds of directory
 * node. A block stores a canonical bitset; bit i names offset i, least
 * significant bit first in each byte. The block names the full index.
 *
 * Directory records carry a fixed-size index commitment and a packed
 * route prefix. A bucket stores its ordered [writer, segment, chunk, mask]
 * entries. A branch stores its compressed fork suffix and occupied child
 * counts. Only ordinal geometry version 1 is stored.
 */
export function encodeSelectionRecord(record: SelectionRecord): object {
  if (record instanceof OrdinalBitmapBlock) {
    return encodeBlock(record);
  }
  if (record instanceof SelectionDirectoryBucket) {
    const chunks = record.entries.map((entry) => [...encodeChunk(entry.chunk), maskBytes(entry.liveBlocks)]);
    return { kind: 'selection-directory-bucket', address: encodeAddress(record.address), chunks };
  }
  const suffix = record.fork.path.slice(record.address.path.length);
  return { kind: 'selection-directory-branch', address: encodeAddress(record.address), fork: encodePrefix(suffix), counts: record.counts };
}

/** The selection record a decoded CBOR value names, null when it is none of them. */
export function decodeSelectionRecord(raw: unknown): SelectionRecord | null {
  return decodeBlock(raw) ?? decodeDirectoryNode(raw);
}

function decodeDirectoryNode(raw: unknown): SelectionDirectoryBucket | SelectionDirectoryBranch | null {
  const bucket = BUCKET_WIRE.safeParse(raw);
  if (bucket.success) {
    return decodeBucket(bucket.data);
  }
  const branch = BRANCH_WIRE.safeParse(raw);
  if (!branch.success) {
    return null;
  }
  const address = decodeAddress(branch.data.address);
  const suffix = decodePrefix(branch.data.fork, SelectionDirectoryRoute.maxDepth(address.order) - address.path.length);
  return new SelectionDirectoryBranch(address, address.path + suffix, branch.data.counts);
}

function decodeBucket({ address: wireAddress, chunks }: z.infer<typeof BUCKET_WIRE>): SelectionDirectoryBucket {
  const address = decodeAddress(wireAddress);
  if (!Array.isArray(chunks) || chunks.length > address.capacity) {
    throw new ConeRecordError('Selection directory entries must fit the bucket capacity', {
      code: 'E_CONE_RECORD_CORRUPT', context: { capacity: address.capacity },
    });
  }
  const parsed = CHUNKS_WIRE.safeParse(chunks);
  if (!parsed.success) {
    throw new ConeRecordError('Selection directory bucket has an invalid entry tuple', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  const entries = parsed.data.map(([writerId, segment, index, mask]) =>
    new SelectionDirectoryEntry({ chunk: chunkOf({ kind: address.set, writerId, segment, index }), liveBlocks: maskOf(mask) }));
  return new SelectionDirectoryBucket(address, entries);
}

function encodeAddress(address: SelectionDirectoryAddress): z.infer<typeof ADDRESS_WIRE> {
  return [address.directory, address.set, address.order, address.capacity, encodePrefix(address.path)];
}

function decodeAddress(wire: z.infer<typeof ADDRESS_WIRE>): SelectionDirectoryAddress {
  const [directory, set, order, capacity, prefix] = wire;
  return new SelectionDirectoryAddress({ directory, set, order, capacity, path: decodePrefix(prefix, SelectionDirectoryRoute.maxDepth(order)) });
}

const DIGITS_PER_BYTE = 4;

/** Four radix-4 digits per byte, with zero-valued padding in the final byte. */
function encodePrefix(path: string): z.infer<typeof PREFIX_WIRE> {
  const bytes = new Uint8Array(Math.ceil(path.length / DIGITS_PER_BYTE));
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(path.slice(i * DIGITS_PER_BYTE, (i + 1) * DIGITS_PER_BYTE).padEnd(DIGITS_PER_BYTE, '0'), 4);
  }
  return [path.length, bytes];
}

function decodePrefix([length, bytes]: z.infer<typeof PREFIX_WIRE>, depth: number): string {
  if (length > depth || bytes.length !== Math.ceil(length / DIGITS_PER_BYTE)) {
    throw new ConeRecordError('Selection directory prefix has an invalid packed length', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  const digits = Array.from(bytes, (byte) => byte.toString(4).padStart(DIGITS_PER_BYTE, '0')).join('');
  if (/[^0]/u.test(digits.slice(length))) {
    throw new ConeRecordError('Selection directory prefix has nonzero padding', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return digits.slice(0, length);
}

function encodeBlock(block: OrdinalBitmapBlock): object {
  const { chunk } = block;
  requireStoredGeometry(chunk.geometry);
  const members = new Uint8Array(chunk.geometry.blockSpan / BITS_PER_BYTE);
  const bits = new DataView(members.buffer);
  for (const offset of block.offsets()) {
    bits.setUint8(offset >> 3, bits.getUint8(offset >> 3) | (1 << (offset & 7)));
  }
  return {
    kind: 'selection-block', index: [...block.index.parts()], set: chunk.segment.kind, writer: chunk.segment.writerId,
    segment: chunk.segment.index, chunk: chunk.index, block: block.block, members,
  };
}

function decodeBlock(raw: unknown): OrdinalBitmapBlock | null {
  const parsed = BLOCK_WIRE.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const wire = parsed.data;
  const chunk = chunkOf({ kind: wire.set, writerId: wire.writer, segment: wire.segment, index: wire.chunk });
  return new OrdinalBitmapBlock({ index: indexOf(wire.index), chunk, block: wire.block, offsets: offsetsOf(wire.members, chunk.geometry) });
}

/** The set bits of a block bitset, refusing any length but exactly one block's bits. */
function offsetsOf(members: Uint8Array, geometry: SelectionGeometry): number[] {
  if (members.byteLength * BITS_PER_BYTE !== geometry.blockSpan) {
    throw new ConeRecordError('A selection block bitset must hold exactly one block of bits', {
      code: 'E_CONE_RECORD_CORRUPT', context: { bytes: members.byteLength, blockSpan: geometry.blockSpan },
    });
  }
  const offsets: number[] = [];
  members.forEach((byte, position) => {
    for (let bit = 0; bit < BITS_PER_BYTE; bit += 1) {
      if ((byte >> bit) & 1) {
        offsets.push(position * BITS_PER_BYTE + bit);
      }
    }
  });
  return offsets;
}

function encodeChunk(chunk: OrdinalChunk): [string, number, number] {
  requireStoredGeometry(chunk.geometry);
  return [chunk.segment.writerId, chunk.segment.index, chunk.index];
}

function maskBytes(mask: bigint): Uint8Array {
  return Uint8Array.from({ length: MASK_BYTES }, (_unused, position) => Number((mask >> BigInt(position * BITS_PER_BYTE)) & 0xffn));
}

function maskOf(bytes: Uint8Array): bigint {
  if (bytes.byteLength !== MASK_BYTES) {
    throw new ConeRecordError('A selection directory mask must be 8 bytes', { code: 'E_CONE_RECORD_CORRUPT', context: { bytes: bytes.byteLength } });
  }
  return bytes.reduceRight((mask, byte) => (mask << BigInt(BITS_PER_BYTE)) | BigInt(byte), 0n);
}

/** The selection index a wire tuple names. */
function indexOf(wire: z.infer<typeof INDEX_WIRE>): SelectionIndex {
  if (wire.length === 1) {
    return wire[0] === 'live' ? SelectionIndex.liveness() : SelectionIndex.content();
  }
  if (wire[0] === 'property') {
    return SelectionIndex.property(wire[1]);
  }
  return wire[0] === 'label' ? SelectionIndex.label(wire[1]) : SelectionIndex.adjacency(wire[0], wire[1]);
}

function chunkOf(fields: ChunkFields): OrdinalChunk {
  const segment = new OrdinalSegment({ kind: fields.kind, writerId: fields.writerId, index: fields.segment });
  return new OrdinalChunk({ segment, index: fields.index, geometry: SelectionGeometry.chunks() });
}

function requireStoredGeometry(geometry: SelectionGeometry): void {
  if (!geometry.equals(SelectionGeometry.chunks())) {
    throw new RetainedGraphError('The record layout stores selection records of geometry version 1 only', 'E_RETAINED_GEOMETRY_UNSUPPORTED', {
      context: { geometry: geometry.identity() },
    });
  }
}
