import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import UnsupportedWriteAttemptLayoutError from '../../domain/errors/UnsupportedWriteAttemptLayoutError.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';
import WriteOutcomeLedgerEntry from './WriteOutcomeLedgerEntry.ts';

/** Finalized outcomes per by-sequence bucket, so one finalization rewrites one small tree and the root. */
export const SEQUENCE_BUCKET = 64;
/** 1: the root holds `layout.1` and one tree per bucket of 64 sequences. Any other layout is refused, never rewritten. */
export const LEDGER_LAYOUT = 1;
const BUCKET_DIGITS = 12;
const BUCKET_PATTERN = /^[0-9a-f]{12}$/u;
const LAYOUT_PATTERN = /^layout\.(\d+)$/u;
const BLOB_MODE = '100644';
const TREE_MODE = '040000';
const EMPTY = new Uint8Array(0);

/** The object reads and writes one ledger revision needs. */
export type LedgerTreeHistory = {
  writeBlob(content: Uint8Array): Promise<string>;
  writeTree(entries: string[]): Promise<string>;
  readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]>;
};

/** What a ledger holds, derived from its entries: held sequences are contiguous, since eviction takes the lowest. */
export type LedgerCounters = { readonly last: number; readonly records: number; readonly bytes: number; readonly evicted: number };

/**
 * A working copy of one ledger revision (#1074 decision A). The root names its layout and one tree
 * per bucket of sequences; each bucket entry names its record blob, and its name carries its sequence,
 * attempt, record size and writer. Nothing else is stored: the counters follow from the entries, and
 * the by-attempt view is built in memory, so a finalization writes its record blob, one bucket and the
 * root (#1074 review F-2). Only changed buckets are written again.
 */
export default class WriteOutcomeLedgerTree {
  readonly #buckets: Map<string, string>;
  readonly #bySequence: Map<number, WriteOutcomeLedgerEntry>;
  readonly #byAttempt: Map<string, WriteOutcomeLedgerEntry>;
  readonly #changed: Set<string>;

  private constructor(buckets: Map<string, string>, entries: Iterable<WriteOutcomeLedgerEntry>) {
    this.#buckets = buckets;
    this.#bySequence = new Map();
    this.#byAttempt = new Map();
    this.#changed = new Set();
    for (const entry of entries) {
      if (this.#bySequence.has(entry.sequence) || this.#byAttempt.has(entry.attempt)) {
        throw new AdapterValidationError(`The write outcome ledger holds sequence ${String(entry.sequence)} or attempt ${entry.attempt} twice`);
      }
      this.#bySequence.set(entry.sequence, entry);
      this.#byAttempt.set(entry.attempt, entry);
    }
  }

  static empty(): WriteOutcomeLedgerTree {
    return new WriteOutcomeLedgerTree(new Map(), []);
  }

  /** Reads one revision: its root and every bucket. A root in another layout refuses, naming `ref`. */
  static async read(history: LedgerTreeHistory, root: string, ref: string): Promise<WriteOutcomeLedgerTree> {
    const top = await history.readTreeObjectEntries(root);
    requireLayout(top, ref);
    const buckets = new Map<string, string>();
    const entries: WriteOutcomeLedgerEntry[] = [];
    for (const { name, oid, type } of top) {
      if (LAYOUT_PATTERN.test(name)) {
        continue;
      }
      if (!BUCKET_PATTERN.test(name) || type !== 'tree') {
        throw new AdapterValidationError(`The write outcome ledger at ${ref} holds an unknown entry ${name}`);
      }
      buckets.set(name, oid);
      entries.push(...await bucketEntries(history, name, oid));
    }
    return new WriteOutcomeLedgerTree(buckets, entries);
  }

  /** An independent working copy, so a cached revision is never changed by a finalization built on it. */
  copy(): WriteOutcomeLedgerTree {
    return new WriteOutcomeLedgerTree(new Map(this.#buckets), this.#bySequence.values());
  }

  recordOf(attempt: string): WriteOutcomeLedgerEntry | null {
    return this.#byAttempt.get(attempt) ?? null;
  }

  /** Every held entry, in finalization order. */
  entries(): readonly WriteOutcomeLedgerEntry[] {
    return [...this.#bySequence.values()].sort((left, right) => left.sequence - right.sequence);
  }

  get counters(): LedgerCounters {
    const sequences = [...this.#bySequence.keys()];
    const bytes = [...this.#bySequence.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    if (sequences.length === 0) {
      return { last: 0, records: 0, bytes: 0, evicted: 0 };
    }
    return { last: Math.max(...sequences), records: sequences.length, bytes, evicted: Math.min(...sequences) - 1 };
  }

  add(entry: WriteOutcomeLedgerEntry): void {
    this.#bySequence.set(entry.sequence, entry);
    this.#byAttempt.set(entry.attempt, entry);
    this.#changed.add(bucketOf(entry.sequence));
  }

  /** Removes and returns the lowest finalization sequence, or null when none is held. */
  evictLowest(): WriteOutcomeLedgerEntry | null {
    const [lowest] = this.entries();
    if (lowest === undefined) {
      return null;
    }
    this.#bySequence.delete(lowest.sequence);
    this.#byAttempt.delete(lowest.attempt);
    this.#changed.add(bucketOf(lowest.sequence));
    return lowest;
  }

  /** Writes the changed buckets and a new root. The layout blob is empty, so it is one object however often it is written. */
  async write(history: LedgerTreeHistory): Promise<string> {
    for (const name of this.#changed) {
      const held = this.entries().filter((entry) => bucketOf(entry.sequence) === name);
      if (held.length === 0) {
        this.#buckets.delete(name);
      } else {
        this.#buckets.set(name, await history.writeTree(held.map((entry) => `${BLOB_MODE} blob ${entry.oid}\t${entry.name}`)));
      }
    }
    this.#changed.clear();
    const layout = await history.writeBlob(EMPTY);
    return await history.writeTree([
      `${BLOB_MODE} blob ${layout}\tlayout.${String(LEDGER_LAYOUT)}`,
      ...[...this.#buckets].map(([name, oid]) => `${TREE_MODE} tree ${oid}\t${name}`),
    ]);
  }
}

function requireLayout(top: readonly GitTreeObjectEntry[], ref: string): void {
  const layouts = top.map(({ name }) => LAYOUT_PATTERN.exec(name)).filter((match) => match !== null);
  const [layout] = layouts;
  if (layouts.length !== 1 || layout === undefined) {
    throw new AdapterValidationError(`The write outcome ledger at ${ref} names no single layout`);
  }
  const version = Number(layout[1]);
  if (version !== LEDGER_LAYOUT) {
    throw new UnsupportedWriteAttemptLayoutError({ ref, version, writer: null, readable: LEDGER_LAYOUT });
  }
}

async function bucketEntries(history: LedgerTreeHistory, bucket: string, oid: string): Promise<WriteOutcomeLedgerEntry[]> {
  const entries = (await history.readTreeObjectEntries(oid)).map(({ name, oid: blob }) => WriteOutcomeLedgerEntry.named(name, blob));
  if (entries.some((entry) => bucketOf(entry.sequence) !== bucket)) {
    throw new AdapterValidationError(`The write outcome ledger bucket ${bucket} holds a sequence outside it`);
  }
  return entries;
}

function bucketOf(sequence: number): string {
  return Math.floor((sequence - 1) / SEQUENCE_BUCKET).toString(16).padStart(BUCKET_DIGITS, '0');
}
