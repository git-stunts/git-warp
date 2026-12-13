import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import { hexDecode, hexEncode, textDecode, textEncode } from '../../domain/utils/bytes.ts';

const SEQUENCE_DIGITS = 16;
/** `<sequence>.<attempt>.<record bytes>.<writer>`, all hexadecimal, so no writer id can make an invalid name. */
const NAME_PATTERN = /^([0-9a-f]{16})\.([0-9a-f]{32})\.([0-9a-f]{1,13})\.([0-9a-f]+)$/u;

/**
 * One finalized outcome as its ledger entry names it. The name holds everything that orders,
 * filters and accounts the entry, so no record blob is read to evict, list or count it.
 */
export default class WriteOutcomeLedgerEntry {
  readonly sequence: number;
  readonly attempt: string;
  readonly writerHex: string;
  /** The encoded size of its record blob. */
  readonly bytes: number;
  readonly oid: string;

  constructor(fields: { readonly sequence: number; readonly attempt: string; readonly writerHex: string; readonly bytes: number; readonly oid: string }) {
    this.sequence = fields.sequence;
    this.attempt = fields.attempt;
    this.writerHex = fields.writerHex;
    this.bytes = fields.bytes;
    this.oid = fields.oid;
    Object.freeze(this);
  }

  static named(name: string, oid: string): WriteOutcomeLedgerEntry {
    const match = NAME_PATTERN.exec(name);
    if (match === null) {
      throw new AdapterValidationError(`The write outcome ledger holds an unknown entry ${name}`);
    }
    const [sequence, attempt, bytes, writerHex] = match.slice(1).map(String);
    return new WriteOutcomeLedgerEntry({ sequence: Number.parseInt(String(sequence), 16), attempt: String(attempt), bytes: Number.parseInt(String(bytes), 16), writerHex: String(writerHex), oid });
  }

  /** A writer as an entry name holds it. */
  static writerHexOf(writer: string): string {
    return hexEncode(textEncode(writer));
  }

  /** Decodes a ledger entry's hexadecimal writer segment back to its writer ID. */
  static writerOfHex(writerHex: string): string {
    return textDecode(hexDecode(writerHex));
  }

  get name(): string {
    return `${this.sequence.toString(16).padStart(SEQUENCE_DIGITS, '0')}.${this.attempt}.${this.bytes.toString(16)}.${this.writerHex}`;
  }
}
