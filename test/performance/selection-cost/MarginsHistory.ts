import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import { createRng } from '../../helpers/seededRng.ts';
import PatchMint from './PatchMint.ts';

/** The cone-showcase margins shape (`benchmarks/cone-showcase/MarginCorpus.ts`), as cone fold patches. */
const WRITERS = ['alice', 'bob', 'carol'];
const THREADS = 2_000;
const THREADS_PER_DOCUMENT = 10;
const BULK_THREADS_PER_PATCH = 50;
const REPLY_SHARE = 0.5;
const OPEN_SHARE = 0.2;

/**
 * The margins history: 200 documents of 10 threads; each thread is opened by
 * one writer (a thread node, its quote, a `has_thread` edge and a first
 * comment) and answered once by each other writer, loaded in patches of 50
 * threads. A history yields its patches once. Then `saves` one-action patches follow, with the showcase shares:
 * half replies, 30% comment edits, 20% new threads.
 */
export default class MarginsHistory {
  readonly #seed: number;
  readonly #saves: number;
  readonly #mint = new PatchMint();
  readonly #threadsOf = new Map<string, string[]>();
  readonly #commentsOf = new Map<string, string[]>();
  readonly #documentOf = new Map<string, string>();
  #used = false;
  #threads = 0;
  #comments = 0;

  constructor(seed: number, saves: number) {
    this.#seed = seed;
    this.#saves = saves;
  }

  *patches(): Generator<PatchEntry> {
    if (this.#used) {
      throw new RangeError('A margins history yields its patches once');
    }
    this.#used = true;
    const rng = createRng(this.#seed);
    const documents = Array.from({ length: THREADS / THREADS_PER_DOCUMENT }, (_unused, index) => `document:d${String(index)}`);
    yield this.#mint.patch('alice', documents.map((id) => new NodeAdd(id, this.#mint.dot('alice'))));
    const owners: Array<{ readonly thread: string; readonly owner: number }> = [];
    for (let index = 0; index < THREADS; index += 1) {
      owners.push({ thread: this.#reserveThread(documents[Math.floor(index / THREADS_PER_DOCUMENT)] ?? ''), owner: index % WRITERS.length });
    }
    for (const [writerIndex, writer] of WRITERS.entries()) {
      yield* this.#bulk(writer, owners.filter(({ owner }) => owner === writerIndex).map(({ thread }) => this.#open(writer, thread)));
    }
    for (const [writerIndex, writer] of WRITERS.entries()) {
      yield* this.#bulk(writer, owners.filter(({ owner }) => owner !== writerIndex).map(({ thread }) => this.#reply(writer, thread)));
    }
    for (let save = 0; save < this.#saves; save += 1) {
      const writer = WRITERS[save % WRITERS.length] ?? 'alice';
      const roll = rng.next();
      const document = documents[rng.nextInt(0, documents.length)] ?? '';
      const threads = this.#threadsOf.get(document) ?? [];
      const thread = threads[rng.nextInt(0, threads.length)] ?? '';
      if (roll < REPLY_SHARE) {
        yield this.#mint.patch(writer, this.#reply(writer, thread));
      } else if (roll < 1 - OPEN_SHARE) {
        const comments = this.#commentsOf.get(thread) ?? [];
        const comment = comments[rng.nextInt(0, comments.length)] ?? '';
        yield this.#mint.patch(writer, [new NodePropSet(`comment:${comment}`, 'body', `edited ${comment}`)]);
      } else {
        yield this.#mint.patch(writer, this.#open(writer, this.#reserveThread(document)));
      }
    }
  }

  *#bulk(writer: string, actions: ReadonlyArray<readonly PatchOp[]>): Generator<PatchEntry> {
    for (let start = 0; start < actions.length; start += BULK_THREADS_PER_PATCH) {
      yield this.#mint.patch(writer, actions.slice(start, start + BULK_THREADS_PER_PATCH).flat());
    }
  }

  #reserveThread(document: string): string {
    const thread = `t${String(this.#threads++)}`;
    this.#threadsOf.set(document, [...(this.#threadsOf.get(document) ?? []), thread]);
    this.#commentsOf.set(thread, []);
    this.#documentOf.set(thread, document);
    return thread;
  }

  #open(writer: string, thread: string): PatchOp[] {
    const node = `thread:${thread}`;
    return [
      new NodeAdd(node, this.#mint.dot(writer)),
      new NodePropSet(node, 'quote', `passage ${thread}`),
      new EdgeAdd({ from: this.#documentOf.get(thread) ?? '', to: node, label: 'has_thread', dot: this.#mint.dot(writer) }),
      ...this.#reply(writer, thread),
    ];
  }

  #reply(writer: string, thread: string): PatchOp[] {
    const comment = `c${String(this.#comments++)}`;
    this.#commentsOf.set(thread, [...(this.#commentsOf.get(thread) ?? []), comment]);
    const node = `comment:${comment}`;
    return [
      new NodeAdd(node, this.#mint.dot(writer)),
      new NodePropSet(node, 'author', writer),
      new NodePropSet(node, 'body', `note ${comment}`),
      new EdgeAdd({ from: `thread:${thread}`, to: node, label: 'has_comment', dot: this.#mint.dot(writer) }),
    ];
  }
}
