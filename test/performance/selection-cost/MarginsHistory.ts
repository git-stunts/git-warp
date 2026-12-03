import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import PatchMint from './PatchMint.ts';
import itemAt from './ListItem.ts';
import SeededPicker from './SeededPicker.ts';

/** The cone-showcase margins shape (`benchmarks/cone-showcase/MarginCorpus.ts`), as cone fold patches. */
const WRITERS = ['alice', 'bob', 'carol'];
const DOCUMENTS = 200;
const THREADS_PER_DOCUMENT = 10;
const BULK_THREADS_PER_PATCH = 50;
const REPLY_SHARE = 0.5;
const OPEN_SHARE = 0.2;

type Thread = { readonly id: string; readonly document: string; readonly owner: number; readonly comments: string[] };
type MarginsDocument = { readonly id: string; readonly threads: Thread[] };

/**
 * The margins history: 200 documents of 10 threads; each thread is opened by
 * one writer (a thread node, its quote, a `has_thread` edge and a first
 * comment) and answered once by each other writer, loaded in patches of 50
 * threads. A history yields its patches once. Then `saves` one-action
 * patches follow, with the showcase shares: half replies, 30% comment
 * edits, 20% new threads.
 */
export default class MarginsHistory {
  readonly #seed: number;
  readonly #saves: number;
  readonly #mint = new PatchMint();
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
    const picker = new SeededPicker(this.#seed);
    const documents: MarginsDocument[] = Array.from({ length: DOCUMENTS }, (_unused, index) => ({ id: `document:d${String(index)}`, threads: [] }));
    yield this.#mint.patch('alice', documents.map((document) => new NodeAdd(document.id, this.#mint.dot('alice'))));
    const loaded = documents.flatMap((document) => Array.from({ length: THREADS_PER_DOCUMENT }, () => this.#reserve(document, this.#threads % WRITERS.length)));
    for (const [writerIndex, writer] of WRITERS.entries()) {
      yield* this.#bulk(writer, loaded.filter((thread) => thread.owner === writerIndex).map((thread) => this.#open(writer, thread)));
    }
    for (const [writerIndex, writer] of WRITERS.entries()) {
      yield* this.#bulk(writer, loaded.filter((thread) => thread.owner !== writerIndex).map((thread) => this.#reply(writer, thread)));
    }
    for (let save = 0; save < this.#saves; save += 1) {
      const writerIndex = save % WRITERS.length;
      const writer = itemAt(WRITERS, writerIndex);
      const roll = picker.next();
      const document = picker.pick(documents);
      const thread = picker.pick(document.threads);
      if (roll < REPLY_SHARE) {
        yield this.#mint.patch(writer, this.#reply(writer, thread));
      } else if (roll < 1 - OPEN_SHARE) {
        const comment = picker.pick(thread.comments);
        yield this.#mint.patch(writer, [new NodePropSet(`comment:${comment}`, 'body', `edited ${comment}`)]);
      } else {
        yield this.#mint.patch(writer, this.#open(writer, this.#reserve(document, writerIndex)));
      }
    }
  }

  *#bulk(writer: string, actions: ReadonlyArray<readonly PatchOp[]>): Generator<PatchEntry> {
    for (let start = 0; start < actions.length; start += BULK_THREADS_PER_PATCH) {
      yield this.#mint.patch(writer, actions.slice(start, start + BULK_THREADS_PER_PATCH).flat());
    }
  }

  #reserve(document: MarginsDocument, owner: number): Thread {
    const thread: Thread = { id: `t${String(this.#threads++)}`, document: document.id, owner, comments: [] };
    document.threads.push(thread);
    return thread;
  }

  #open(writer: string, thread: Thread): PatchOp[] {
    const node = `thread:${thread.id}`;
    return [
      new NodeAdd(node, this.#mint.dot(writer)),
      new NodePropSet(node, 'quote', `passage ${thread.id}`),
      new EdgeAdd({ from: thread.document, to: node, label: 'has_thread', dot: this.#mint.dot(writer) }),
      ...this.#reply(writer, thread),
    ];
  }

  #reply(writer: string, thread: Thread): PatchOp[] {
    const comment = `c${String(this.#comments++)}`;
    thread.comments.push(comment);
    const node = `comment:${comment}`;
    return [
      new NodeAdd(node, this.#mint.dot(writer)),
      new NodePropSet(node, 'author', writer),
      new NodePropSet(node, 'body', `note ${comment}`),
      new EdgeAdd({ from: `thread:${thread.id}`, to: node, label: 'has_comment', dot: this.#mint.dot(writer) }),
    ];
  }
}
