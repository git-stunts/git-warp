import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import { hexEncode, textEncode } from '../../domain/utils/bytes.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';

/** Finalized outcomes per by-sequence bucket, so one finalization rewrites a few small trees. */
export const SEQUENCE_BUCKET = 64;
const SEQUENCE_DIGITS = 16;
const BUCKET_DIGITS = 12;
const ATTEMPT_BUCKET_DIGITS = 2;
export const META_ENTRY = 'meta';
const BY_SEQUENCE = 's';
const BY_ATTEMPT = 'a';
const BLOB_MODE = '100644';
const TREE_MODE = '040000';
const NAME_PATTERN = /^([0-9a-f]{16})\.([0-9a-f]{32})\.([0-9a-f]+)$/u;

/** The tree reads and writes one ledger revision needs. */
export type LedgerTreeHistory = {
  writeTree(entries: string[]): Promise<string>;
  readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]>;
};

/** One finalized outcome as the by-sequence index names it: no blob read is needed to order or filter it. */
export class LedgerEntry {
  readonly sequence: number;
  readonly attempt: string;
  readonly writerHex: string;
  readonly oid: string;

  constructor(fields: { readonly sequence: number; readonly attempt: string; readonly writerHex: string; readonly oid: string }) {
    this.sequence = fields.sequence;
    this.attempt = fields.attempt;
    this.writerHex = fields.writerHex;
    this.oid = fields.oid;
    Object.freeze(this);
  }

  static named(name: string, oid: string): LedgerEntry {
    const match = NAME_PATTERN.exec(name);
    if (match === null) {
      throw new AdapterValidationError(`The write outcome ledger holds an unknown entry ${name}`);
    }
    const [, sequence = '', attempt = '', writerHex = ''] = match;
    return new LedgerEntry({ sequence: Number.parseInt(sequence, 16), attempt, writerHex, oid });
  }

  get name(): string {
    return `${this.sequence.toString(16).padStart(SEQUENCE_DIGITS, '0')}.${this.attempt}.${this.writerHex}`;
  }
}

/** A writer as a tree entry name holds it: hex, so no writer id can make an invalid name. */
export function writerHexOf(writer: string): string {
  return hexEncode(textEncode(writer));
}

/**
 * A working copy of one ledger revision: `meta`, then `s/<bucket>/<sequence>.<attempt>.<writer>`
 * and `a/<attempt prefix>/<attempt>`, both naming the same record blob. Buckets load on first use;
 * only changed ones are written again.
 */
export default class WriteOutcomeLedgerTree {
  readonly #history: LedgerTreeHistory;
  readonly #sequenceBuckets: Map<string, string>;
  readonly #attemptBuckets: Map<string, string>;
  readonly #loaded = new Map<string, Map<string, string>>();
  readonly #changed = new Set<string>();

  private constructor(history: LedgerTreeHistory, buckets: { readonly sequence: Map<string, string>; readonly attempt: Map<string, string> }) {
    this.#history = history;
    this.#sequenceBuckets = buckets.sequence;
    this.#attemptBuckets = buckets.attempt;
  }

  static empty(history: LedgerTreeHistory): WriteOutcomeLedgerTree {
    return new WriteOutcomeLedgerTree(history, { sequence: new Map(), attempt: new Map() });
  }

  /** Reads one revision's top tree; its `meta` blob id is returned beside it. */
  static async read(history: LedgerTreeHistory, root: string): Promise<{ readonly tree: WriteOutcomeLedgerTree; readonly meta: string }> {
    const top = new Map((await history.readTreeObjectEntries(root)).map((entry) => [entry.name, entry.oid]));
    const meta = top.get(META_ENTRY);
    const bySequence = top.get(BY_SEQUENCE);
    const byAttempt = top.get(BY_ATTEMPT);
    if (meta === undefined || bySequence === undefined || byAttempt === undefined || top.size !== 3) {
      throw new AdapterValidationError('The write outcome ledger tree must hold exactly meta, s and a');
    }
    const [sequence, attempt] = await Promise.all([namesOf(history, bySequence), namesOf(history, byAttempt)]);
    return { tree: new WriteOutcomeLedgerTree(history, { sequence, attempt }), meta };
  }

  /** The record blob of one attempt, or null when this revision holds none. */
  async recordOf(attempt: string): Promise<string | null> {
    const bucket = await this.#bucket(BY_ATTEMPT, attempt.slice(0, ATTEMPT_BUCKET_DIGITS));
    return bucket.get(attempt) ?? null;
  }

  async add(entry: LedgerEntry): Promise<void> {
    (await this.#bucket(BY_SEQUENCE, bucketOf(entry.sequence), { changed: true })).set(entry.name, entry.oid);
    (await this.#bucket(BY_ATTEMPT, entry.attempt.slice(0, ATTEMPT_BUCKET_DIGITS), { changed: true })).set(entry.attempt, entry.oid);
  }

  /** Removes and returns the lowest finalization sequence, or null when none is held. */
  async evictLowest(): Promise<LedgerEntry | null> {
    for (const name of [...this.#sequenceBuckets.keys(), ...this.#loadedNames(BY_SEQUENCE)].sort()) {
      const bucket = await this.#bucket(BY_SEQUENCE, name);
      const [lowest] = [...bucket].sort(([left], [right]) => Number(left > right) - Number(left < right));
      if (lowest !== undefined) {
        const entry = LedgerEntry.named(...lowest);
        (await this.#bucket(BY_SEQUENCE, name, { changed: true })).delete(lowest[0]);
        (await this.#bucket(BY_ATTEMPT, entry.attempt.slice(0, ATTEMPT_BUCKET_DIGITS), { changed: true })).delete(entry.attempt);
        return entry;
      }
    }
    return null;
  }

  /** Every held entry, in finalization order: one tree read per bucket, no blob read. */
  async entries(): Promise<readonly LedgerEntry[]> {
    const listed: LedgerEntry[] = [];
    for (const name of [...this.#sequenceBuckets.keys()].sort()) {
      for (const [entryName, oid] of await this.#bucket(BY_SEQUENCE, name)) {
        listed.push(LedgerEntry.named(entryName, oid));
      }
    }
    return listed.sort((left, right) => left.sequence - right.sequence);
  }

  /** Writes the changed buckets and a new top tree around `meta`. */
  async write(meta: string): Promise<string> {
    const bySequence = await this.#writeIndex(BY_SEQUENCE, this.#sequenceBuckets);
    const byAttempt = await this.#writeIndex(BY_ATTEMPT, this.#attemptBuckets);
    return await this.#history.writeTree([
      `${BLOB_MODE} blob ${meta}\t${META_ENTRY}`,
      `${TREE_MODE} tree ${bySequence}\t${BY_SEQUENCE}`,
      `${TREE_MODE} tree ${byAttempt}\t${BY_ATTEMPT}`,
    ]);
  }

  async #writeIndex(index: string, buckets: Map<string, string>): Promise<string> {
    for (const name of this.#loadedNames(index)) {
      const key = `${index}/${name}`;
      const entries = this.#loaded.get(key);
      if (!this.#changed.has(key) || entries === undefined) {
        continue;
      }
      if (entries.size === 0) {
        buckets.delete(name);
      } else {
        buckets.set(name, await this.#history.writeTree([...entries].map(([entry, oid]) => `${BLOB_MODE} blob ${oid}\t${entry}`)));
      }
      this.#changed.delete(key);
    }
    return await this.#history.writeTree([...buckets].map(([name, oid]) => `${TREE_MODE} tree ${oid}\t${name}`));
  }

  #loadedNames(index: string): string[] {
    return [...this.#loaded.keys()].filter((key) => key.startsWith(`${index}/`)).map((key) => key.slice(index.length + 1));
  }

  async #bucket(index: string, name: string, use: { readonly changed: boolean } = { changed: false }): Promise<Map<string, string>> {
    const key = `${index}/${name}`;
    const bucket = this.#loaded.get(key) ?? await this.#load(key, (index === BY_SEQUENCE ? this.#sequenceBuckets : this.#attemptBuckets).get(name));
    if (use.changed) {
      this.#changed.add(key);
    }
    return bucket;
  }

  async #load(key: string, oid: string | undefined): Promise<Map<string, string>> {
    const bucket = oid === undefined ? new Map<string, string>() : await namesOf(this.#history, oid);
    this.#loaded.set(key, bucket);
    return bucket;
  }
}

function bucketOf(sequence: number): string {
  return Math.floor((sequence - 1) / SEQUENCE_BUCKET).toString(16).padStart(BUCKET_DIGITS, '0');
}

async function namesOf(history: LedgerTreeHistory, tree: string): Promise<Map<string, string>> {
  return new Map((await history.readTreeObjectEntries(tree)).map((entry) => [entry.name, entry.oid]));
}
