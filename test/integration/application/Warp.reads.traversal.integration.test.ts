import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  CompleteCoverage, CompletedObservationReceipt, Coordinate, ObserverIdentity, Optic, PageSize, Purpose, ReadBudget,
  RefusedObservationReceipt, TraversalAperture, TraversalDirection, WarpReadGrant, WarpTraversalReadGrant,
} from '../../../index.ts';
import type { OpticEdgeReading, OpticObservation, OpticQuery, OpticReceipt, Warp, WarpReadRequest } from '../../../index.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import CallLatch from '../../helpers/CallLatch.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import { edgeReadingOf } from '../../helpers/opticAnswers.ts';
import { expectPaginationTransparent } from '../../helpers/paginationTransparency.ts';
import { composed, disposeWarpFixtures, git, GRAPH, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

/** #1052, traversal rulings (https://github.com/git-stunts/git-warp/issues/1052#issuecomment-7423771833) through the public Warp. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);
const ROOMY = ReadBudget.of({ records: 10_000, bytes: 4096, work: 1 });

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

/** Records every read request, and authorizes traversals no deeper than `maxDepth`. */
class ApertureAccess extends TestAccess {
  readonly reads: WarpReadRequest[] = [];
  readonly #maxDepth: number;

  constructor(maxDepth: number) {
    super();
    this.#maxDepth = maxDepth;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    this.reads.push(request);
    const fields = { authority: 'reader', budget: request.budget ?? ROOMY };
    const aperture = TraversalAperture.of({ origin: 'epic', maxDepth: this.#maxDepth, direction: TraversalDirection.BOTH });
    return Promise.resolve(request.aperture === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture }));
  }
}

class HeldApertureAccess extends ApertureAccess {
  readonly authorization = new CallLatch('after');

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant> {
    return this.authorization.through(() => super.authorizeRead(request));
  }
}

async function drained(observation: OpticObservation): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

/** Two writers build `epic -> story:1, story:2 -> task:a`, with `task:a -> epic` closing a cycle. */
async function backlog(warp: Warp): Promise<void> {
  retained(await warp.as('alice').execute([
    ...['epic', 'story:1', 'story:2', 'task:a'].map((subject) => intent.node.add({ subject })),
    intent.edge.add({ from: 'epic', to: 'story:1', label: 'has' }),
    intent.edge.add({ from: 'epic', to: 'story:2', label: 'has' }),
  ]));
  retained(await warp.as('bob').execute([
    intent.edge.add({ from: 'story:1', to: 'task:a', label: 'has' }),
    intent.edge.add({ from: 'story:2', to: 'task:a', label: 'has' }),
    intent.edge.add({ from: 'task:a', to: 'epic', label: 'blocks' }),
  ]));
}

function edgeText(reading: OpticEdgeReading): string {
  return `${reading.from}>${reading.to}:${reading.label}@${String(reading.depth)}`;
}

function traverse(warp: Warp, bounds: { readonly maxDepth: number; readonly direction?: TraversalDirection; readonly labels?: readonly string[] }): OpticQuery {
  return Optic(warp.forObserver(READER)).forPurpose(DISPLAY).withBudget(ROOMY).node('epic').traverse(bounds);
}

describe('Optic traversal admission through Warp', () => {
  it('reads positive depth across directions with a label filter without materializing (#1437)', async () => {
    const warp = await open(await repository(), {}, new ApertureAccess(5));
    await backlog(warp);
    const traps = WholeStateTraps.arm();
    try {
      const firstPages: string[][] = [];
      for (const direction of [TraversalDirection.OUT, TraversalDirection.IN, TraversalDirection.BOTH]) {
        const query = traverse(warp, { maxDepth: 5, direction, labels: ['has'] }).page(PageSize.of(2));
        const result = await drained(await query.read());

        expect(result.receipt.status).toBe('completed');
        firstPages.push(result.readings.map(edgeText));
      }
      expect(firstPages).toEqual([
        ['epic>story:1:has@1', 'epic>story:2:has@1'],
        [],
        ['epic>story:1:has@1', 'epic>story:2:has@1'],
      ]);
      expect(traps.hits).toEqual([]);
    } finally {
      traps.disarm();
    }
  });

  it('reads positive depth under a grant restricted to the requested label (#1437)', async () => {
    const access = new ApertureAccess(5);
    vi.spyOn(access, 'authorizeRead').mockImplementation((request) => Promise.resolve(request.aperture === null
      ? new WarpReadGrant({ authority: 'reader', budget: ROOMY })
      : new WarpTraversalReadGrant({ authority: 'reader', budget: ROOMY, aperture: request.aperture })));
    const warp = await open(await repository(), {}, access);
    await backlog(warp);

    const result = await drained(await traverse(warp, { maxDepth: 2, labels: ['has'] }).read());

    // `task:a>epic` has the label `blocks`, which the grant does not authorize and the request does not name.
    expect(result.readings.map(edgeText)).toEqual(['epic>story:1:has@1', 'epic>story:2:has@1', 'story:1>task:a:has@2', 'story:2>task:a:has@2']);
    expect(result.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 1 + 4 + 2 });
  });

  it('authorizes depth zero using the writer tips captured before a concurrent write', async () => {
    const repo = await repository();
    const access = new HeldApertureAccess(2);
    const writer = await open(repo);
    const reader = await open(repo, {}, access);
    await backlog(writer);

    const query = traverse(reader, { maxDepth: 0, labels: ['has'] });
    const reading = query.read();
    try {
      await access.authorization.arrived();
      retained(await writer.as('bob').execute([
        intent.node.add({ subject: 'task:new' }),
        intent.edge.add({ from: 'story:1', to: 'task:new', label: 'has' }),
      ]));
    } finally {
      access.authorization.release();
    }

    const first = await drained(await reading);
    const fresh = await drained(await query.read());
    expect(access.reads).toHaveLength(2);
    const [firstRequest, freshRequest] = access.reads;
    expect(firstRequest?.revision).toMatch(/^[0-9a-f]{64}$/u);
    expect(freshRequest?.revision).toMatch(/^[0-9a-f]{64}$/u);
    expect(freshRequest?.revision).not.toBe(firstRequest?.revision);
    expect(first).toEqual(fresh);
    expect(first.readings).toEqual([]);
    expect(first.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 0 });
  });

  it('retains the authorized traversal basis when the writer moves during authorization', async () => {
    const repo = await repository();
    const writer = await open(repo);
    const access = new HeldApertureAccess(0);
    const reader = await open(repo, {}, access);
    await backlog(writer);
    const head = buildConeHeadRef(GRAPH);
    const original = git(repo, ['rev-parse', head]);
    const pending = traverse(reader, { maxDepth: 0 }).withCoordinate().read();
    try {
      await access.authorization.arrived();
      retained(await writer.as('bob').execute(intent.node.add({ subject: 'late' })));
    } finally {
      access.authorization.release();
    }
    const result = await drained(await pending);
    expect(result.receipt).toMatchObject({ status: 'completed', records: 0, coordinate: expect.any(Coordinate) });
    expect(result.readings).toEqual([]);
    assert(result.receipt instanceof CompletedObservationReceipt, 'Expected a retained traversal');
    assert(result.receipt.coordinate instanceof Coordinate, 'Expected a retained traversal');
    const coordinate = ObservationCoordinate.parse(result.receipt.coordinate.toString());
    assert(coordinate !== null, 'Invalid traversal Coordinate');
    expect(git(repo, ['rev-parse', head])).not.toBe(original);
    const reopened = await composed(repo);
    try {
      const resolved = await (await reopened.openCustody()).resolve(coordinate);
      assert(resolved instanceof ResolvedObservation, 'Missing retained traversal');
      expect(resolved.preparation.bindings.basis).toBe(original);
    } finally {
      await reopened.close();
    }
  });

  it('reads a held positive-depth request at the captured tips and leaves the published basis intact', async () => {
    const repo = await repository();
    const writer = await open(repo);
    const access = new HeldApertureAccess(2);
    const reader = await open(repo, {}, access);
    await backlog(writer);
    const reading = traverse(reader, { maxDepth: 2 }).page(PageSize.of(10)).read();
    const head = buildConeHeadRef(GRAPH);
    let currentBasis = '';
    try {
      await access.authorization.arrived();
      retained(await writer.as('bob').execute([
        intent.node.add({ subject: 'task:new' }),
        intent.edge.add({ from: 'story:1', to: 'task:new', label: 'has' }),
      ]));
      currentBasis = git(repo, ['rev-parse', head]);
    } finally {
      access.authorization.release();
    }
    const held = await drained(await reading);
    expect(held.receipt.status).toBe('completed');
    // The read holds the tips captured before the write: `task:new` is not in it.
    expect(held.readings.map(edgeText)).toEqual(['epic>story:1:has@1', 'epic>story:2:has@1', 'story:1>task:a:has@2', 'story:2>task:a:has@2']);
    expect(git(repo, ['rev-parse', head])).toBe(currentBasis);
  });

  it('authorizes from metadata alone and stops a refused traversal before opening the cone', async () => {
    const repo = await repository();
    const access = new ApertureAccess(1);
    const warp = await open(repo, {}, access);
    const opens = vi.spyOn(GitCasRepositoryAdapter.prototype, 'createRuntimeStorageServices');
    const patches = vi.spyOn(GitConePatchFeedAdapter.prototype, 'patchesAfter');
    const visits = vi.spyOn(GitConePatchFeedAdapter.prototype, 'visitPatchesAfter');
    const basis = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readBasisAt');
    const records = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readRecords');

    const result = await drained(await traverse(warp, { maxDepth: 2 }).read());

    expect(access.reads).toHaveLength(1);
    expect(access.reads[0]?.revision).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(result.readings).toEqual([]);
    for (const boundary of [opens, patches, visits, basis, records]) {
      expect(boundary).not.toHaveBeenCalled();
    }
    expect(git(repo, ['for-each-ref', '--format=%(refname)', `refs/warp/${GRAPH}/`])).toBe('');
  });

  it('opens a bounded number of Git cone records for each reading of a hub (#1437)', async () => {
    const EDGES = 100;
    const warp = await open(await repository(), {}, new ApertureAccess(1));
    const stories = Array.from({ length: EDGES }, (_unused, index) => `story:${String(index).padStart(3, '0')}`);
    retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'epic' }),
      ...stories.map((subject) => intent.node.add({ subject })),
      ...stories.map((to) => intent.edge.add({ from: 'epic', to, label: 'has' })),
    ]));
    const budget = ReadBudget.of({ records: 10_000, bytes: 100_000, work: 1 });
    const query = Optic(warp.forObserver(READER)).forPurpose(DISPLAY).withBudget(budget).node('epic')
      .traverse({ maxDepth: 1, direction: TraversalDirection.OUT }).page(PageSize.of(EDGES));
    const records = vi.spyOn(GitConeRecordStoreAdapter.prototype, 'readRecords');

    const result = await drained(await query.read());

    const opened = records.mock.calls.reduce((total, [, keys]) => total + keys.length, 0);
    console.log(`TRAVERSAL_GIT_READS ${JSON.stringify({ edges: EDGES, logicalRecords: result.receipt.records, logicalBytes: result.receipt.bytes, physicalRecords: opened, readCalls: records.mock.calls.length })}`);
    expect(result.readings.map((reading) => reading.to)).toEqual(stories);
    expect(result.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 1 + EDGES });
    // The origin, an edge record and a node record for each reading, and the records of one posting list.
    expect(opened).toBeGreaterThanOrEqual(1 + 2 * EDGES + 1);
    expect(opened).toBeLessThanOrEqual(1 + 2 * EDGES + EDGES / 4);
  });

  it('obeys the pagination transparency law through the public surface', async () => {
    const warp = await open(await repository(), {}, new ApertureAccess(5));
    await backlog(warp);
    const paged = (maxDepth: number) => async (): Promise<string[]> => (await expectPaginationTransparent((pageSize) => {
      const query = traverse(warp, { maxDepth, direction: TraversalDirection.BOTH }).page(pageSize);
      return { first: async () => await query.read(), resume: async (continuation) => await query.resume(continuation).read() };
    })).map((reading) => edgeText(edgeReadingOf(reading)));

    expect(await paged(0)()).toEqual([]);
    // Breadth first, each edge once: the cycle through `task:a` ends the walk.
    expect(await paged(5)()).toEqual([
      'epic>story:1:has@1', 'epic>story:2:has@1', 'task:a>epic:blocks@1', 'story:1>task:a:has@2', 'story:2>task:a:has@2',
    ]);
  });

  it('shows the port the whole aperture and enforces a fixed policy', async () => {
    const access = new ApertureAccess(2);
    const warp = await open(await repository(), {}, access);
    await backlog(warp);

    const allowed = await drained(await traverse(warp, { maxDepth: 0, labels: ['has'] }).read());
    const refused = await drained(await traverse(warp, { maxDepth: 3 }).read());
    const wrongOrigin = await drained(await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('story:1').traverse({ maxDepth: 0 }).read());

    expect(allowed.readings).toEqual([]);
    expect(allowed.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, records: 0 });
    expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(refused.readings).toEqual([]);
    expect(wrongOrigin.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(wrongOrigin.receipt.cause).toBe('access-denied: the grant authorizes less than the requested traversal aperture');
    expect(wrongOrigin.readings).toEqual([]);
    const traversals = access.reads.filter((request) => request.question === 'node.traverse/v1');
    expect(traversals.map((request) => request.aperture?.maxDepth)).toEqual([0, 3, 0]);
    expect(traversals[0]?.aperture?.labels.labels).toEqual(['has']);
  });
});
