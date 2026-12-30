import { describe, expect, it } from 'vitest';

import { buildStrandWriterRef, buildWriterRef } from '../../../../../src/domain/utils/RefLayout.ts';
import HistoryOnlyKernel from '../../../../helpers/HistoryOnlyKernel.ts';
import InMemoryGraphAdapter from '../../../../helpers/InMemoryGraphAdapter.ts';
import ManualClock from '../../../../helpers/ManualClock.ts';
import { createMemoryRuntimeStorage, openMemoryRuntimeHostProduct } from '../../../../helpers/MemoryRuntimeHost.ts';

/**
 * Strands of a writer without history (#1434).
 *
 * A port may answer a missing writer ref with null or with an empty string. Strand creation reads
 * the writer's lane chain and a strand patch reads the writer's strand chain, so both must take
 * the two replies as `createPatch` does: no history.
 */

const GRAPH = 'strand-missing-ref';
const WRITER = 'alice';
const LANE_REF = buildWriterRef(GRAPH, WRITER);

/**
 * The runtime's port onto a history: answers `reply` for a missing writer ref, on the lane or on a
 * strand. Storage keeps the plain history, as git-cas reads its refs from Git and not from this port.
 */
class MissingWriterRefPort extends HistoryOnlyKernel {
  readonly #reply: string | null;

  constructor(history: InMemoryGraphAdapter, reply: string | null) {
    super(history);
    this.#reply = reply;
  }

  override async readRef(ref: string): Promise<string | null> {
    const tip = await super.readRef(ref);
    return tip === null && ref.includes('/writers/') ? this.#reply : tip;
  }
}

describe.each([
  { label: 'a null reply', reply: null },
  { label: 'an empty reply', reply: '' },
])('strands of a writer without history: $label', ({ reply }) => {
  async function open() {
    const clock = new ManualClock();
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
    const graph = await openMemoryRuntimeHostProduct({
      persistence: new MissingWriterRefPort(history, reply),
      runtimeStorage: createMemoryRuntimeStorage(history, clock),
      clock,
      graphName: GRAPH,
      writerId: WRITER,
    });
    return { history, graph };
  }

  it('creates a strand with the first occurrence and no overlay head', async () => {
    const { graph } = await open();

    const strand = await graph.createStrand({ name: 'draft' });

    expect(strand.genesis.occurrence).toBe(1);
    expect(strand.overlay).toMatchObject({ headPatchSha: null, patchCount: 0 });
    expect((await graph.getStrand('draft'))?.overlay).toMatchObject({ headPatchSha: null, patchCount: 0 });
  });

  it('commits the first strand patch and the first lane patch onto no parent', async () => {
    const { history, graph } = await open();
    const strand = await graph.createStrand({ name: 'draft' });

    const strandSha = await graph.patchStrand('draft', (patch) => { patch.addNode('node:strand'); });
    const lanePatch = await graph.createPatch();
    lanePatch.addNode('node:lane');
    const laneSha = await lanePatch.commit();

    expect(await history.readRef(buildStrandWriterRef(GRAPH, strand.strandId, WRITER))).toBe(strandSha);
    expect(await history.readRef(LANE_REF)).toBe(laneSha);
    expect((await history.getNodeInfo(strandSha)).parents).toEqual([]);
    expect((await history.getNodeInfo(laneSha)).parents).toEqual([]);
  });

  it('commits the second strand patch and the second lane patch onto the first', async () => {
    const { history, graph } = await open();
    await graph.createStrand({ name: 'draft' });
    const firstStrandSha = await graph.patchStrand('draft', (patch) => { patch.addNode('node:strand-1'); });
    const firstLaneSha = await (await graph.createPatch()).addNode('node:lane-1').commit();

    const strandSha = await graph.patchStrand('draft', (patch) => { patch.addNode('node:strand-2'); });
    const laneSha = await (await graph.createPatch()).addNode('node:lane-2').commit();

    expect((await history.getNodeInfo(strandSha)).parents).toEqual([firstStrandSha]);
    expect((await history.getNodeInfo(laneSha)).parents).toEqual([firstLaneSha]);
    expect((await graph.getStrand('draft'))?.overlay).toMatchObject({ headPatchSha: strandSha, patchCount: 2 });
  });
});
