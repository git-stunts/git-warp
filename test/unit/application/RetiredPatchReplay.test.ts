import { afterEach, describe, expect, it, vi } from 'vitest';
import { ObserverIdentity, Optic, Purpose, type Warp } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import { issuedStrand } from '../../../src/application/WarpStrandRuntime.ts';
import SchemaUnsupportedError from '../../../src/domain/errors/SchemaUnsupportedError.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import type { RuntimeHostProduct } from '../../../src/domain/warp/RuntimeHostProduct.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import { appendSchemas, CURRENT, nodeAt, RETIRED } from '../../helpers/MixedSchemaHistory.ts';
import {
  checkpointed, disposeWarpFixtures, git, GRAPH, open, repository, retained, storedStrand, tip, withStrandHost,
} from '../../helpers/WarpWriteFixture.ts';

/**
 * A retired patch behind a newer tip (#1433). The boundary at open reads only the writer
 * tips, so such a graph opens. The first operation that replays the retired patch must
 * reject with the error class of the tip check, whatever path it takes, and must give no
 * partial answer. A supported history and a current checkpoint keep their behavior.
 */

const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const WRITER = 'bob';
const BEHIND_THE_TIP = [CURRENT, RETIRED, CURRENT];
const SUPPORTED = [CURRENT, CURRENT, CURRENT];

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

type History = Readonly<{ path: string; commits: readonly string[] }>;

/** A graph with one supported writer, and a second writer whose chain holds `schemas`. */
async function history(schemas: readonly number[]): Promise<History> {
  const path = await repository();
  const warp = await open(path);
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'seed' })));
  await warp.close();
  return { path, commits: await appendSchemas(path, { graph: GRAPH, writer: WRITER }, schemas) };
}

function commitAt({ commits }: History, index: number): string {
  const commit = commits.at(index);
  if (commit === undefined) { throw new Error(`No commit at ${String(index)}`); }
  return commit;
}

async function readNode(warp: Warp, node: string): Promise<readonly object[]> {
  const observation = await Optic(warp.forObserver(OBSERVER)).forPurpose(PURPOSE).node(node).read();
  return await Array.fromAsync(observation);
}

async function strandId(path: string): Promise<string> {
  return await storedStrand(path, 'review');
}

/** Every path of the runtime host that replays history, by the operation a caller names. */
const HOST_REPLAYS: ReadonlyArray<readonly [string, (host: RuntimeHostProduct, seeded: History, strand: string) => Promise<unknown>]> = [
  ['materialize', async (host) => await host.materialize()],
  ['materialize below the retired patch', async (host) => await host.materialize({ ceiling: 1 })],
  ['hasNode', async (host) => await host.hasNode(nodeAt(WRITER, 3))],
  ['getWriterPatches', async (host) => await host.getWriterPatches(WRITER)],
  ['processSyncRequest', async (host) => await host.processSyncRequest({ type: 'sync-request', frontier: {} })],
  ['compareCoordinates', async (host) => await host.compareCoordinates({ left: { kind: 'live' }, right: { kind: 'live' } })],
  ['analyzeConflicts', async (host) => await host.analyzeConflicts()],
  ['loadPatchBySha', async (host, seeded) => await host.loadPatchBySha(commitAt(seeded, 1))],
  ['createWormhole', async (host, seeded) => await host.createWormhole(commitAt(seeded, 0), commitAt(seeded, -1))],
  ['materializeStrand', async (host, _seeded, strand) => await host.materializeStrand(strand)],
  ['getStrandPatches', async (host, _seeded, strand) => await host.getStrandPatches(strand)],
  ['patchesForStrand', async (host, _seeded, strand) => await host.patchesForStrand(strand, nodeAt(WRITER, 2))],
];

describe('a runtime host over a retired patch behind a newer tip', () => {
  it('opens, and then refuses each operation that replays the patch', { timeout: 120_000 }, async () => {
    const seeded = await history(BEHIND_THE_TIP);
    const strand = await strandId(seeded.path);
    for (const [name, replay] of HOST_REPLAYS) {
      await withStrandHost(seeded.path, async (host) => {
        await expect(replay(host, seeded, strand), name).rejects.toBeInstanceOf(SchemaUnsupportedError);
      });
    }
  });

  it('answers the same operations over a supported history', { timeout: 120_000 }, async () => {
    const seeded = await history(SUPPORTED);
    const strand = await strandId(seeded.path);
    for (const [name, replay] of HOST_REPLAYS) {
      await withStrandHost(seeded.path, async (host) => {
        await expect(replay(host, seeded, strand), name).resolves.toBeDefined();
      });
    }
  });

  it('keeps no partial state after the refusal and records no checkpoint', async () => {
    const seeded = await history(BEHIND_THE_TIP);
    await withStrandHost(seeded.path, async (host) => {
      await expect(host.materialize()).rejects.toBeInstanceOf(SchemaUnsupportedError);
      await expect(host.hasNode(nodeAt(WRITER, 1))).rejects.toBeInstanceOf(SchemaUnsupportedError);
      await expect(host.getStateSnapshot()).rejects.toMatchObject({ code: 'E_NO_STATE' });
    });
    await expect(checkpointed(seeded.path)).rejects.toBeInstanceOf(SchemaUnsupportedError);
    expect(git(seeded.path, ['for-each-ref', `refs/warp/${GRAPH}/checkpoints/`])).toBe('');
  });

  it('refuses when the patch arrives after the host has a state', async () => {
    const seeded = await history([]);
    await withStrandHost(seeded.path, async (host) => {
      await host.materialize();
      await appendSchemas(seeded.path, { graph: GRAPH, writer: WRITER }, BEHIND_THE_TIP);
      await expect(host.materialize()).rejects.toBeInstanceOf(SchemaUnsupportedError);
    });
  });

  it('names the patch that stopped the replay', async () => {
    const seeded = await history(BEHIND_THE_TIP);
    await withStrandHost(seeded.path, async (host) => {
      await expect(host.materialize()).rejects.toMatchObject({
        code: 'E_SCHEMA_UNSUPPORTED',
        context: { graph: GRAPH, writer: WRITER, lamport: 2, schema: RETIRED },
      });
    });
  });
});

describe('a Warp over a retired patch behind a newer tip', () => {
  it('refuses a read and a write, and publishes nothing', async () => {
    const { path } = await history(BEHIND_THE_TIP);
    const heads = [tip(path, 'alice'), tip(path, WRITER)];
    const warp = await open(path);
    await expect(Optic(warp.forObserver(OBSERVER)).forPurpose(PURPOSE).node(nodeAt(WRITER, 1)).read())
      .rejects.toBeInstanceOf(SchemaUnsupportedError);
    await expect(warp.as('alice').execute(intent.node.add({ subject: 'more' }))).rejects.toBeInstanceOf(SchemaUnsupportedError);
    await expect(warp.as(WRITER).execute(intent.node.add({ subject: 'more' }))).rejects.toBeInstanceOf(SchemaUnsupportedError);
    expect([tip(path, 'alice'), tip(path, WRITER)]).toEqual(heads);
  });

  it('refuses a strand read', async () => {
    const { path } = await history(BEHIND_THE_TIP);
    const view = issuedStrand(await open(path), await strandId(path)).forObserver(OBSERVER);
    await expect(Optic(view).forPurpose(PURPOSE).entities().read()).rejects.toBeInstanceOf(SchemaUnsupportedError);
  });

  it('refuses a read when the retired patch is the tip, which no host opens', async () => {
    const { path } = await history([CURRENT, RETIRED]);
    const warp = await open(path);
    await expect(Optic(warp.forObserver(OBSERVER)).forPurpose(PURPOSE).entities().read())
      .rejects.toBeInstanceOf(SchemaUnsupportedError);
  });
});

describe('a current checkpoint that covers a retired patch', () => {
  /** Runs `work` as a release that still read schema 1 patches did. */
  async function asAnEarlierRelease(work: () => Promise<void>): Promise<void> {
    const read = CborPatchJournalAdapter.prototype.readPatch;
    const earlier = vi.spyOn(CborPatchJournalAdapter.prototype, 'readPatch').mockImplementation(
      async function (this: CborPatchJournalAdapter, message) {
        return await read.call(this, { ...message, schema: CURRENT });
      },
    );
    await work();
    earlier.mockRestore();
  }

  it('answers from the checkpoint, and folds only the supported patches after it', async () => {
    const { path } = await history(BEHIND_THE_TIP);
    await asAnEarlierRelease(async () => { await checkpointed(path); });
    await withStrandHost(path, async (host) => {
      await host.materialize();
      expect((await host.getNodes()).toSorted()).toEqual(['bob-1', 'bob-2', 'bob-3', 'seed']);
      await host.patch((patch) => { patch.addNode('later'); });
      await host.materialize();
      expect((await host.getNodes()).toSorted()).toEqual(['bob-1', 'bob-2', 'bob-3', 'later', 'seed']);
    });
  });

  it('does not serve a Warp read, which folds its own basis from the first patch', async () => {
    const { path } = await history(BEHIND_THE_TIP);
    await asAnEarlierRelease(async () => { await checkpointed(path); });
    await expect(readNode(await open(path), nodeAt(WRITER, 2))).rejects.toBeInstanceOf(SchemaUnsupportedError);
  });

  it('is not needed by a Warp whose basis already covers the patch', async () => {
    const { path } = await history(BEHIND_THE_TIP);
    await asAnEarlierRelease(async () => {
      retained(await (await open(path)).as('alice').execute(intent.node.add({ subject: 'fold' })));
    });
    expect(await readNode(await open(path), nodeAt(WRITER, 2))).toMatchObject([{ present: true }]);
  });
});

describe('a sync response that carries a schema 1 patch', () => {
  it('is refused at admission as a malformed patch, as before', async () => {
    const { path } = await history([]);
    await withStrandHost(path, async (host) => {
      await host.materialize();
      const response = await host.processSyncRequest({ type: 'sync-request', frontier: {} });
      const [entry] = response.patches;
      if (entry === undefined) { throw new Error('The response holds no patch'); }
      const patch = Object.assign(Object.create(Patch.prototype) as Patch, entry.patch, { schema: RETIRED });
      await expect(host.applySyncResponse({ ...response, patches: [{ ...entry, patch }] })).rejects.toMatchObject({ code: 'E_PATCH_SCHEMA' });
    });
  });
});
