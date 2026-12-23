import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import type { Warp } from '../../../index.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { gitProcesses } from '../../helpers/GitProcessCount.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/**
 * What the edge posting lists add to one write on real Git (#1437): Git processes, and cone
 * records read and written, for the writes that change a list and for the writes that do not.
 * The hub `a` has 40 edges before the measured writes, more than one bucket of 32, so the two
 * lists at `a` are forked and a liveness flip rewrites a path of two records there.
 *
 * The same file runs on a tree without posting lists, where every posting count is 0, so the
 * process counts of the two trees can be compared. Measured in Docker, this tree against main
 * at `821199547`: every measured write starts 193 Git processes on both trees. The first add
 * makes 9 record read calls for 14 records and writes 16 records (main: 5, 10, 8); the remove
 * 12 calls, 15 records, 9 written (main: 6, 9, 3); the re-add of the removed edge 10 calls,
 * 11 records, 9 written (main: 4, 5, 3). Each write still makes one record write call.
 */
const HUB_EDGES = 40;
const EDGE = { from: 'a', to: 'z', label: 'links' };
const POSTING = 'posting';
const LIST_CHANGES = ['first-add', 'remove', 're-add-removed'];
/** Measured 0. A list change may start at most this many Git processes more than a write of the same edge that changes no list. */
const MAX_ADDED_PROCESSES = 2;
/** A write that makes one record write call, whatever it changes. */
const ONE_WRITE_CALL = 1;

type Cost = {
  readonly processes: number;
  readonly readCalls: number;
  readonly recordsRead: number;
  readonly postingRead: number;
  readonly writeCalls: number;
  readonly recordsWritten: number;
  readonly postingWritten: number;
};

const measured = new Map<string, Cost>();

/** The cost of one retained write of `intents`. */
async function measure(name: string, warp: Warp, intents: Parameters<ReturnType<Warp['as']>['execute']>[0]): Promise<void> {
  const reads = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readRecords');
  const writes = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'writeRecords');
  try {
    const processes = await gitProcesses(async () => {
      retained(await warp.as('alice').execute(intents));
    });
    const read = reads.mock.calls.flatMap(([, keys]) => keys.map((key) => key.family));
    const written = writes.mock.calls.flatMap(([, records]) => records.map((record) => record.key().family));
    measured.set(name, {
      processes,
      readCalls: reads.mock.calls.length, recordsRead: read.length, postingRead: read.filter((family) => String(family) === POSTING).length,
      writeCalls: writes.mock.calls.length, recordsWritten: written.length, postingWritten: written.filter((family) => String(family) === POSTING).length,
    });
  } finally {
    reads.mockRestore();
    writes.mockRestore();
  }
}

function at(name: string): Cost {
  const cost = measured.get(name);
  if (cost === undefined) {
    throw new Error(`No write was measured as ${name}`);
  }
  return cost;
}

beforeAll(async () => {
  const warp = await open(await repository());
  const targets = Array.from({ length: HUB_EDGES }, (_unused, index) => `t${String(index).padStart(2, '0')}`);
  retained(await warp.as('alice').execute([
    ...['a', 'z', ...targets].map((subject) => intent.node.add({ subject })),
    ...targets.map((to) => intent.edge.add({ from: 'a', to, label: 'links' })),
  ]));
  await measure('node-add', warp, intent.node.add({ subject: 'control' }));
  await measure('first-add', warp, intent.edge.add(EDGE));
  await measure('re-add-live', warp, intent.edge.add(EDGE));
  await measure('remove', warp, intent.edge.remove(EDGE));
  await measure('re-add-removed', warp, intent.edge.add(EDGE));
  console.log(`EDGE_POSTING_WRITE_COST ${JSON.stringify(Object.fromEntries(measured))}`);
}, 120_000);

afterAll(async () => {
  await disposeWarpFixtures();
});

it('reads and writes no posting record for a write that moves neither the listing nor the liveness of an edge', () => {
  for (const name of ['node-add', 're-add-live']) {
    expect([name, at(name).postingRead, at(name).postingWritten]).toEqual([name, 0, 0]);
  }
});

it('reads four list roots on a first add, and writes eight records where the new edge leaves the prefix of the hub forks', () => {
  // The lists at `z` are absent: one root read and one bucket written for each. At `a` the edge
  // to `z` leaves the prefix that `t00`..`t39` share, so each forked list gets a new root over
  // the old fork and a new bucket: one read and three records written for each.
  expect([at('first-add').postingRead, at('first-add').postingWritten]).toEqual([4, 8]);
});

it('reads and rewrites one path of each of the four lists of the edge on each liveness flip', () => {
  // Two forked lists at `a` (a root and a bucket each) and two one-bucket lists at `z`: six records.
  for (const name of ['remove', 're-add-removed']) {
    expect([name, at(name).postingWritten, at(name).postingRead]).toEqual([name, 6, 6]);
  }
});

it('starts no more Git processes for a list change than for a write of the same edge that changes no list', () => {
  const unchanged = at('re-add-live').processes;
  for (const name of LIST_CHANGES) {
    // Measured: no process more. The posting reads and writes use the Git processes of the fold.
    expect(at(name).processes - unchanged, `Git processes ${name} adds over a re-add of a live edge`).toBeLessThanOrEqual(MAX_ADDED_PROCESSES);
  }
});

it('makes one record write call for each write, with the posting records in it', () => {
  expect([...measured.values()].map((cost) => cost.writeCalls)).toEqual(Array.from(measured, () => ONE_WRITE_CALL));
});
