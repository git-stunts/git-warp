import z from 'zod';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import EdgePostingAddress from '../../domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../domain/retained/EdgePostingBucket.ts';
import EdgePostingEntry from '../../domain/retained/EdgePostingEntry.ts';
import EdgePostingList from '../../domain/retained/EdgePostingList.ts';

const DIGITS_PER_BYTE = 4;
const COUNTS_WIRE = z.array(z.number().int().nonnegative()).length(4);
const PREFIX_WIRE = z.tuple([z.number().int().nonnegative(), z.instanceof(Uint8Array)]);
/** An identity string: text when it is well-formed UTF-16, else its code units as big-endian byte pairs. */
const TEXT_WIRE = z.union([z.string(), z.instanceof(Uint8Array)]);
const ADDRESS_WIRE = z.tuple([z.enum(['out', 'in']), TEXT_WIRE, TEXT_WIRE.nullable(), z.number(), PREFIX_WIRE]);
const BUCKET_WIRE = z.object({ kind: z.literal('edge-posting-bucket'), address: ADDRESS_WIRE, edges: z.unknown() });
const EDGES_WIRE = z.array(z.tuple([TEXT_WIRE, z.boolean()]));
const BRANCH_WIRE = z.object({
  kind: z.literal('edge-posting-branch'), address: ADDRESS_WIRE, fork: PREFIX_WIRE, edges: COUNTS_WIRE, live: COUNTS_WIRE,
});

/** An edge posting record of the cone record trie. */
export type EdgePostingRecord = EdgePostingBranch | EdgePostingBucket;

/**
 * The edge posting CBOR records are a bucket and a branch (#1437). Both
 * carry their list (direction, subject, and label or null), the bucket
 * capacity and a packed route prefix. A bucket stores its ordered
 * [tail, live] entries: the tail is the other node of the edge, followed by
 * the field separator and the label when the list holds every label. A
 * branch stores its compressed fork suffix, the edge counts and the live
 * edge counts of its four child slots. A subject, label or tail with a lone
 * surrogate is stored as code units, so every identity reads back exactly.
 */
export function encodeEdgePostingRecord(record: EdgePostingRecord): object {
  const address = encodeAddress(record.address);
  if (record instanceof EdgePostingBucket) {
    const edges = record.entries.map((entry) => [encodeText(record.address.list.tail(entry.edgeKey)), entry.live]);
    return { kind: 'edge-posting-bucket', address, edges };
  }
  const suffix = record.fork.path.slice(record.address.path.length);
  return { kind: 'edge-posting-branch', address, fork: encodePrefix(suffix), edges: record.entries, live: record.live };
}

/** The edge posting record a decoded CBOR value names, null when it is none of them. */
export function decodeEdgePostingRecord(raw: unknown): EdgePostingRecord | null {
  const bucket = BUCKET_WIRE.safeParse(raw);
  if (bucket.success) {
    return decodeBucket(bucket.data);
  }
  const branch = BRANCH_WIRE.safeParse(raw);
  if (!branch.success) {
    return null;
  }
  const address = decodeAddress(branch.data.address);
  return new EdgePostingBranch({
    address, prefix: address.path + decodePrefix(branch.data.fork), entries: branch.data.edges, live: branch.data.live,
  });
}

function decodeBucket({ address: wireAddress, edges }: z.infer<typeof BUCKET_WIRE>): EdgePostingBucket {
  const address = decodeAddress(wireAddress);
  if (!Array.isArray(edges) || edges.length > address.capacity) {
    throw new ConeRecordError('Edge posting entries must fit the bucket capacity', {
      code: 'E_CONE_RECORD_CORRUPT', context: { capacity: address.capacity },
    });
  }
  const parsed = EDGES_WIRE.safeParse(edges);
  if (!parsed.success) {
    throw new ConeRecordError('Edge posting bucket has an invalid entry tuple', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return new EdgePostingBucket(address, parsed.data.map(([tail, live]) => new EdgePostingEntry({ edgeKey: address.list.edgeKeyOf(decodeText(tail)), live })));
}

function encodeAddress(address: EdgePostingAddress): z.infer<typeof ADDRESS_WIRE> {
  const { direction, subject, label } = address.list;
  return [direction, encodeText(subject), label === null ? null : encodeText(label), address.capacity, encodePrefix(address.path)];
}

function decodeAddress([direction, subject, label, capacity, prefix]: z.infer<typeof ADDRESS_WIRE>): EdgePostingAddress {
  const list = new EdgePostingList({ direction, subject: decodeText(subject), label: label === null ? null : decodeText(label) });
  return new EdgePostingAddress({ list, capacity, path: decodePrefix(prefix) });
}

/** Four radix-4 digits per byte, with zero-valued padding in the final byte. */
function encodePrefix(path: string): z.infer<typeof PREFIX_WIRE> {
  const bytes = new Uint8Array(Math.ceil(path.length / DIGITS_PER_BYTE));
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(path.slice(i * DIGITS_PER_BYTE, (i + 1) * DIGITS_PER_BYTE).padEnd(DIGITS_PER_BYTE, '0'), 4);
  }
  return [path.length, bytes];
}

function decodePrefix([length, bytes]: z.infer<typeof PREFIX_WIRE>): string {
  if (bytes.length !== Math.ceil(length / DIGITS_PER_BYTE)) {
    throw new ConeRecordError('Edge posting prefix has an invalid packed length', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  const digits = Array.from(bytes, (byte) => byte.toString(4).padStart(DIGITS_PER_BYTE, '0')).join('');
  if (/[^0]/u.test(digits.slice(length))) {
    throw new ConeRecordError('Edge posting prefix has nonzero padding', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return digits.slice(0, length);
}

/**
 * CBOR text is UTF-8, which cannot hold a lone surrogate: an encoder writes
 * the replacement character for it, and the string that reads back names
 * another edge. Such a string is stored as its UTF-16 code units instead.
 */
function encodeText(value: string): z.infer<typeof TEXT_WIRE> {
  if (value.isWellFormed()) {
    return value;
  }
  const bytes = new Uint8Array(value.length * 2);
  for (let i = 0; i < value.length; i += 1) {
    const unit = value.charCodeAt(i);
    bytes[i * 2] = unit >> 8;
    bytes[i * 2 + 1] = unit & 0xff;
  }
  return bytes;
}

function decodeText(wire: z.infer<typeof TEXT_WIRE>): string {
  if (typeof wire === 'string') {
    return wire;
  }
  const units = Array.from({ length: Math.floor(wire.length / 2) }, (_unit, i) => String.fromCharCode(((wire[i * 2] ?? 0) << 8) | (wire[i * 2 + 1] ?? 0)));
  const value = units.join('');
  // One string has one stored form: code units are only for a string that text cannot hold.
  if (wire.length % 2 !== 0 || value.isWellFormed()) {
    throw new ConeRecordError('Edge posting text has a noncanonical code unit form', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return value;
}
