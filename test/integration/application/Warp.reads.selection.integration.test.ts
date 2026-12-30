import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompleteCoverage, CompletedObservationReceipt, ContinuedCoverage, Coordinate, ObserverIdentity, Optic, PageSize, Purpose, WarpAccessDenied } from '../../../index.ts';
import type { OpticObservation, OpticQuery, OpticReceipt, Warp } from '../../../index.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import { CONTENT_PROPERTY_KEY } from '../../../src/domain/graph/LegacyContentPropertyKeys.ts';
import GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import { LAYOUT_9_MARKER } from '../../helpers/coneLayoutMarkers.ts';
import { edgeReadingOf, nodeReadingOf } from '../../helpers/opticAnswers.ts';
import { disposeWarpFixtures, git, GRAPH, open, repository, retained, storedStrand } from '../../helpers/WarpWriteFixture.ts';

/** #816 S4: `nodesWith` and `edgesWith` read the stored selection blocks of a Git repository, in pages. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

async function drained(observation: OpticObservation): Promise<{ readonly ids: string[]; readonly receipt: OpticReceipt }> {
  const ids: string[] = [];
  for await (const answer of observation) {
    ids.push(nodeReadingOf(answer).subject);
  }
  return { ids, receipt: await observation.receipt };
}

/** Tasks a to e with a title; b and d also have an owner, and d has a content attachment. */
async function tasks(warp: Warp): Promise<void> {
  const alice = warp.as('alice');
  const asset = await alice.stage('notes');
  assert(!(asset instanceof WarpAccessDenied), 'The fixture writer must be authorized to stage the attachment');
  retained(await alice.execute([
    intent.node.add({ subject: 'project' }),
    ...['a', 'b', 'c', 'd', 'e'].flatMap((subject) => [intent.node.add({ subject }), intent.property.set({ subject, key: 'title', value: subject })]),
    ...['b', 'd'].map((subject) => intent.property.set({ subject, key: 'owner', value: 'alice' })),
    intent.node.attachContent({ subject: 'd', content: asset }),
  ]));
}

const reading = (warp: Warp): OpticQuery => Optic(warp.forObserver(READER)).forPurpose(DISPLAY);

describe('Optic nodesWith selects through Warp (#816 S4)', () => {
  it('selects by properties and content after a reopen, with no whole-state materialization', async () => {
    const path = await repository();
    await tasks(await open(path));
    const warp = await open(path);
    const traps = WholeStateTraps.arm();
    try {
      const query = reading(warp);
      for (const [criteria, ids] of [
        [{ properties: ['title', 'owner'] }, ['b', 'd']],
        [{ properties: ['title'], content: true }, ['d']],
        [{ properties: ['absent'] }, []],
      ] as const) {
        expect(await drained(await query.nodesWith(criteria).read())).toMatchObject({ ids, receipt: { status: 'completed', coverage: CompleteCoverage.INSTANCE, records: ids.length } });
      }
      expect(traps.hits).toEqual([]);
    } finally {
      traps.disarm();
    }
  });

  it('pages with Coordinates at one basis while the lane advances', async () => {
    const warp = await open(await repository());
    await tasks(warp);
    const query = reading(warp).nodesWith({ properties: ['title'] }).page(PageSize.of(3)).withCoordinate();
    const first = await drained(await query.read());
    assert(first.receipt instanceof CompletedObservationReceipt && first.receipt.coverage instanceof ContinuedCoverage, 'expected a continued page');
    expect(first.receipt.coordinate).toBeInstanceOf(Coordinate);
    retained(await warp.as('alice').execute(intent.node.remove({ subject: 'e' })));
    const second = await drained(await query.resume(first.receipt.coverage.continuation).read());
    expect([first.ids, second.ids]).toEqual([['a', 'b', 'c'], ['d', 'e']]);
    expect(second.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, coordinate: expect.any(Coordinate), aggregate: { pages: 2, records: 5 } });
  });

  it('selects in a strand at its pinned parent frontier', async () => {
    const path = await repository();
    const warp = await open(path);
    await tasks(warp);
    const strandId = await storedStrand(path, 'review');
    retained(await warp.as('alice').execute(intent.node.remove({ subject: 'b' })));
    const query = Optic(issuedStrand(warp, strandId).forObserver(READER)).forPurpose(DISPLAY).nodesWith({ properties: ['owner'] });
    expect(await drained(await query.read())).toMatchObject({ ids: ['b', 'd'], receipt: { status: 'completed' } });
  });
});

async function drainedEdges(observation: OpticObservation): Promise<{ readonly edges: string[]; readonly receipt: OpticReceipt }> {
  const edges: string[] = [];
  for await (const answer of observation) {
    const { from, to, label } = edgeReadingOf(answer);
    edges.push(`${from} ${label} ${to}`);
  }
  return { edges, receipt: await observation.receipt };
}

/** The tasks, where the project owns a, b and c, and a blocks b and c. Three edges have an attachment, which gives them its properties. */
async function linkedTasks(warp: Warp): Promise<void> {
  await tasks(warp);
  const alice = warp.as('alice');
  const asset = await alice.stage('why');
  assert(!(asset instanceof WarpAccessDenied), 'The fixture writer must be authorized to stage the attachment');
  const owns = (to: string) => ({ from: 'project', to, label: 'owns' });
  const blocks = (to: string) => ({ from: 'a', to, label: 'blocks' });
  retained(await alice.execute([
    ...['a', 'b', 'c'].map((to) => intent.edge.add(owns(to))), ...['b', 'c'].map((to) => intent.edge.add(blocks(to))),
    ...[owns('a'), owns('b'), blocks('b')].map((edge) => intent.edge.attachContent({ ...edge, content: asset })),
  ]));
}

describe('Optic edgesWith selects through Warp (#816 S4)', () => {
  it('selects by label, properties and content after a reopen, with no whole-state materialization', async () => {
    const path = await repository();
    await linkedTasks(await open(path));
    const warp = await open(path);
    const traps = WholeStateTraps.arm();
    try {
      const query = reading(warp);
      for (const [criteria, edges] of [
        [{ label: 'owns' }, ['project owns a', 'project owns b', 'project owns c']],
        [{ label: 'owns', properties: [CONTENT_PROPERTY_KEY] }, ['project owns a', 'project owns b']],
        [{ label: 'blocks', properties: [CONTENT_PROPERTY_KEY], content: true }, ['a blocks b']],
        [{ content: true }, ['project owns a', 'project owns b', 'a blocks b']],
        [{ label: 'absent' }, []],
      ] as const) {
        expect(await drainedEdges(await query.edgesWith(criteria).read())).toMatchObject({ edges, receipt: { status: 'completed', coverage: CompleteCoverage.INSTANCE, records: edges.length } });
      }
      expect(traps.hits).toEqual([]);
    } finally {
      traps.disarm();
    }
  });

  it('pages with Coordinates at one basis while the lane advances, and omits an edge that lost a node', async () => {
    const warp = await open(await repository());
    await linkedTasks(warp);
    const query = reading(warp).edgesWith({ label: 'owns' }).page(PageSize.of(2)).withCoordinate();
    const first = await drainedEdges(await query.read());
    assert(first.receipt instanceof CompletedObservationReceipt && first.receipt.coverage instanceof ContinuedCoverage, 'expected a continued page');
    expect(first.receipt.coordinate).toBeInstanceOf(Coordinate);
    retained(await warp.as('alice').execute(intent.node.remove({ subject: 'c' })));
    const second = await drainedEdges(await query.resume(first.receipt.coverage.continuation).read());
    expect([first.edges, second.edges]).toEqual([['project owns a', 'project owns b'], ['project owns c']]);
    expect(second.receipt).toMatchObject({ status: 'completed', coverage: CompleteCoverage.INSTANCE, coordinate: expect.any(Coordinate) });
    expect((await drainedEdges(await reading(warp).edgesWith({ label: 'owns' }).read())).edges).toEqual(['project owns a', 'project owns b']);
  });
});

describe('Optic nodesWith and edgesWith fail closed on a damaged or old store (#816 S4)', () => {
  const HEAD = `refs/warp/${GRAPH}/cone/head`;

  /** Points the cone head at a tree that holds `content` at the path that ends with `name`. */
  function replaceEntry(path: string, name: string, content: string): void {
    const run = (args: readonly string[], input = ''): string => execFileSync('git', [...args], {
      cwd: path, input, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(path, '.git', 'damage-index') },
    }).trim();
    run(['read-tree', HEAD]);
    const entry = run(['ls-files']).split('\n').find((file) => file === name || file.endsWith(`/${name}`));
    assert(entry !== undefined, `the cone head has an entry ${name}`);
    run(['update-index', '--cacheinfo', `100644,${run(['hash-object', '-w', '--stdin'], content)},${entry}`]);
    run(['update-ref', HEAD, run(['write-tree'])]);
  }

  /** Moves every pack aside and unpacks it, so each object is a loose file. */
  function loosen(path: string): void {
    const packs = join(path, '.git', 'objects', 'pack');
    const held = join(path, 'held-packs');
    mkdirSync(held);
    readdirSync(packs).forEach((name) => { renameSync(join(packs, name), join(held, name)); });
    readdirSync(held).filter((name) => name.endsWith('.pack')).forEach((name) => {
      execFileSync('git', ['unpack-objects', '-q'], { cwd: path, input: readFileSync(join(held, name)) });
    });
  }

  /** The file name of the block that holds alice's first nodes or edges in `index`. */
  function blockName(index: SelectionIndex, kind: 'node' | 'edge' = 'node'): string {
    return OrdinalBitmapBlock.emptyOfOrdinal(index, GraphOrdinal.fromDot(kind, new Dot('alice', 1)), SelectionGeometry.chunks()).key().route;
  }

  it('settles as failed, as a node read does, when the tree of the records root is ruined', async () => {
    const path = await repository();
    const first = await open(path);
    await tasks(first);
    await first.close();
    const root = git(path, ['rev-parse', `${HEAD}:records`]);
    const file = join(path, '.git', 'objects', root.slice(0, 2), root.slice(2));
    loosen(path);
    chmodSync(file, 0o644);
    writeFileSync(file, 'ruin');
    const warp = await open(path);
    const selection = await drained(await reading(warp).nodesWith({ properties: ['title'] }).read());
    expect(selection).toMatchObject({ ids: [], receipt: { status: 'failed', cause: 'E_CONE_RECORD_CORRUPT', records: 0 } });
    expect(await (await reading(warp).node('a').read()).receipt).toMatchObject({ status: 'failed' });
  });

  it.each([
    { name: 'a ruined block of the first key', entry: blockName(SelectionIndex.property('owner')), content: 'ruin', cause: 'E_CONE_RECORD_CORRUPT' },
    { name: 'a ruined block of the second key', entry: blockName(SelectionIndex.property('title')), content: 'ruin', cause: 'E_CONE_RECORD_CORRUPT' },
    { name: 'a ruined liveness block', entry: blockName(LIVENESS_INDEX), content: 'ruin', cause: 'E_CONE_RECORD_CORRUPT' },
    { name: 'an older record layout', entry: 'layout', content: LAYOUT_9_MARKER, cause: 'E_CONE_LAYOUT_UNSUPPORTED' },
  ])('settles as failed, with no reading, on $name', async ({ entry, content, cause }) => {
    const path = await repository();
    const first = await open(path);
    await tasks(first);
    await first.close();
    replaceEntry(path, entry, content);
    const { ids, receipt } = await drained(await reading(await open(path)).nodesWith({ properties: ['title', 'owner'] }).read());
    expect(ids).toEqual([]);
    expect(receipt).toMatchObject({ status: 'failed', cause, records: 0 });
  });

  it.each([
    { name: 'a ruined label block', entry: blockName(SelectionIndex.label('owns'), 'edge'), content: 'ruin', cause: 'E_CONE_RECORD_CORRUPT' },
    { name: 'a ruined property block', entry: blockName(SelectionIndex.property(CONTENT_PROPERTY_KEY), 'edge'), content: 'ruin', cause: 'E_CONE_RECORD_CORRUPT' },
    { name: 'an older record layout', entry: 'layout', content: LAYOUT_9_MARKER, cause: 'E_CONE_LAYOUT_UNSUPPORTED' },
  ])('settles an edge selection as failed, with no reading, on $name', async ({ entry, content, cause }) => {
    const path = await repository();
    const first = await open(path);
    await linkedTasks(first);
    await first.close();
    replaceEntry(path, entry, content);
    const { edges, receipt } = await drainedEdges(await reading(await open(path)).edgesWith({ label: 'owns', properties: [CONTENT_PROPERTY_KEY] }).read());
    expect(edges).toEqual([]);
    expect(receipt).toMatchObject({ status: 'failed', cause, records: 0 });
  });
});
