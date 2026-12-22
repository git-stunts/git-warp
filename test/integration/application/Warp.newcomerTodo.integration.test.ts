/** Exercises a multi-writer todo app through the public Warp and Optic entry points (#1045). */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, assert, describe, expect, it } from 'vitest';
import {
  CompletedObservationReceipt,
  ContinuedCoverage,
  GitStorage,
  RetainedWriteReceipt,
  EntityAdmission,
  ObserverIdentity,
  Optic,
  OpticReading,
  OpticEdgeReading,
  PageSize,
  Purpose,
  ReadBudget,
  WarpReadGrant,
  Warp,
  WarpAccessPort,
  WarpAddress,
  WarpWriteGrant,
} from '../../../index.ts';
import type { Intent, OpticQuery, WarpReadRequest, WarpWriteRequest, WriteReceipt } from '../../../index.ts';
import { intent } from '../../../advanced.ts';

const LANE = 'todos';
const TODO = 'todo';
/** Inventory pages a listing may read before it fails; every case here needs far fewer. */
const INVENTORY_PAGE_LIMIT = 100;
const repositories: string[] = [];

/** Read and write grants for the single-principal todo app. */
class TodoAccess extends WarpAccessPort {
  readonly #readBudget: ReadBudget;

  constructor(readBudget = ReadBudget.of({ records: 1024, bytes: 1024 * 1024, work: 50_000 })) {
    super();
    this.#readBudget = readBudget;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant> {
    return Promise.resolve(new WarpReadGrant({
      authority: request.observer.toString(),
      budget: this.#readBudget,
    }));
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({
      authority: `newcomer:${request.writer}`,
      budget: { records: 1024, bytes: 1024 * 1024, work: 50_000 },
    }));
  }
}

async function freshRepository(): Promise<string> {
  const at = await mkdtemp(join(tmpdir(), 'warp-newcomer-todo-'));
  repositories.push(at);
  execFileSync('git', ['init', '-q', at]);
  return at;
}

async function execute(at: string, writer: string, write: Intent | readonly Intent[]): Promise<WriteReceipt> {
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(at), LANE), new TodoAccess());
  try {
    return await warp.as(writer).execute(write);
  } finally {
    await warp.close();
  }
}

async function addTodo(at: string, writer: string, title: string): Promise<string> {
  const receipt = await execute(at, writer, intent.entity.addAuto({ namespace: TODO, properties: { title, done: false } }));
  if (!(receipt instanceof RetainedWriteReceipt)) {
    throw new Error(`an admitted entity write is retained, got ${receipt.constructor.name}`);
  }
  expect(receipt.outcome.kind).toBe('derived');
  const subject = receipt.occurrences[0]?.subject;
  if (subject === undefined) {
    throw new Error('an admitted entity write names its subject');
  }
  return subject;
}

async function asReader<T>(at: string, work: (query: OpticQuery) => Promise<T>, access = new TodoAccess()): Promise<T> {
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(at), LANE), access);
  try {
    return await work(Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')))
      .forPurpose(Purpose.of('todos', 'display', 1)));
  } finally {
    await warp.close();
  }
}

async function listTodoSubjects(query: OpticQuery, pageSize = PageSize.of(100)) {
  const inventory = query.entities().page(pageSize);
  let page = inventory;
  const subjects: string[] = [];
  for (let pages = 0; pages < INVENTORY_PAGE_LIMIT; pages++) {
    const observation = await page.read();
    for await (const entry of observation) {
      assert(entry instanceof EntityAdmission, 'expected an entity admission');
      if (entry.origin.namespace === TODO) { subjects.push(entry.representation.subject); }
    }
    const receipt = await observation.receipt;
    if (!(receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage)) {
      return { status: receipt.status, subjects };
    }
    page = inventory.resume(receipt.coverage.continuation);
  }
  throw new RangeError(`the todo inventory did not finish within ${String(INVENTORY_PAGE_LIMIT)} pages`);
}

async function readTitle(query: OpticQuery, subject: string) {
  const observation = await query.node(subject).prop('title').read();
  const values: OpticReading['value'][] = [];
  for await (const entry of observation) {
    assert(entry instanceof OpticReading, 'expected a property reading');
    values.push(entry.value);
  }
  return { status: (await observation.receipt).status, values };
}

async function readMembership(query: OpticQuery, list: string, item: string): Promise<boolean[]> {
  const observation = await query.edge(list, item, 'contains').read();
  const presence: boolean[] = [];
  for await (const reading of observation) {
    assert(reading instanceof OpticEdgeReading, 'expected an edge reading');
    presence.push(reading.present);
  }
  expect((await observation.receipt).status).toBe('completed');
  return presence;
}

afterEach(async () => {
  await Promise.all(repositories.splice(0).map(async (at) => await rm(at, { recursive: true, force: true })));
});

describe('newcomer todo app: paths that work today', () => {
  it('admits todos from three writers through Warp and lists them all through the entity inventory', async () => {
    const at = await freshRepository();
    const added: string[] = [];
    for (const writer of ['alice', 'bob', 'carol']) {
      added.push(await addTodo(at, writer, `from ${writer}`));
    }
    expect(await execute(at, 'alice', intent.entity.addAuto({ namespace: 'note', properties: { title: 'unrelated' } }))).toBeInstanceOf(RetainedWriteReceipt);

    const listed = await asReader(at, (query) => listTodoSubjects(query, PageSize.of(2)));

    expect(listed.status).toBe('completed');
    expect([...listed.subjects].sort()).toEqual([...added].sort());
  });

  it('returns a budget-exhausted status when an inventory page cannot emit its first item', async () => {
    const at = await freshRepository();
    await addTodo(at, 'alice', 'buy milk');
    const budget = ReadBudget.of({ records: 64, bytes: 1, work: 50_000 });
    const listed = await asReader(at, listTodoSubjects, new TodoAccess(budget));
    expect(listed).toEqual({ status: 'budget-exhausted', subjects: [] });
  });

  it('adds and then removes an edge through Warp', async () => {
    const at = await freshRepository();
    const list = await addTodo(at, 'alice', 'inbox');
    const item = await addTodo(at, 'alice', 'buy milk');
    const membership = (query: OpticQuery) => readMembership(query, list, item);
    const edge = { from: list, to: item, label: 'contains' };
    expect(await execute(at, 'alice', intent.edge.add(edge))).toBeInstanceOf(RetainedWriteReceipt);
    expect(await asReader(at, membership)).toEqual([true]);
    expect(await execute(at, 'alice', intent.edge.remove(edge))).toBeInstanceOf(RetainedWriteReceipt);
    expect(await asReader(at, membership)).toEqual([false]);
  });
});

describe('newcomer public Optic reads', () => {
  it('reads the first written title after reopening', async () => {
    const at = await freshRepository();
    const subject = await addTodo(at, 'alice', 'buy milk');
    const read = await asReader(at, async (query) => await readTitle(query, subject));

    expect(read).toEqual({ status: 'completed', values: ['buy milk'] });
  });

  it('completes inventory with zero readings in an empty repository', async () => {
    const at = await freshRepository();
    expect(await asReader(at, listTodoSubjects)).toEqual({ status: 'completed', subjects: [] });
  });

  it('lists 64 retained writes from a newly opened reader', async () => {
    const at = await freshRepository();
    const warp = await Warp.open(WarpAddress.of(GitStorage.at(at), LANE), new TodoAccess());
    const subjects: string[] = [];
    try {
      const writer = warp.as('alice');
      for (let index = 0; index < 64; index++) {
        const receipt = await writer.execute(intent.entity.addAuto({ namespace: TODO, properties: { title: String(index) } }));
        assert(receipt instanceof RetainedWriteReceipt, 'expected a retained write');
        const occurrence = receipt.occurrences[0];
        assert(occurrence !== undefined, 'expected a todo occurrence');
        subjects.push(occurrence.subject);
      }
    } finally {
      await warp.close();
    }
    const listed = await asReader(at, listTodoSubjects);
    expect(listed.status).toBe('completed');
    expect(listed.subjects.sort()).toEqual(subjects.sort());
  }, 120_000);
});
