import { describe, expect, it } from 'vitest';
import readWriterTips from '../../../../src/domain/services/readWriterTips.ts';
import { buildCheckpointRef, buildWriterRef, buildWritersPrefix } from '../../../../src/domain/utils/RefLayout.ts';
import HistoryOnlyKernel from '../../../helpers/HistoryOnlyKernel.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import perWriterFrontierLoop from '../../../helpers/PerWriterFrontierLoop.ts';

/**
 * `readWriterTips` reads a graph's writer tips with one ref listing (#1228). It replaces a loop
 * that listed the writer refs and then read each one, so every rule of that loop is a rule here:
 * which refs count as writers, which tips are left out, and the order of the answer.
 */

const GRAPH = 'events';
const PREFIX = buildWritersPrefix(GRAPH);
const TIP_A = 'a'.repeat(40);
const TIP_B = 'b'.repeat(40);
const TIP_C = 'c'.repeat(40);

type RefTarget = readonly [ref: string, target: string];

function writer(id: string): string {
  return buildWriterRef(GRAPH, id);
}

/** A ref store that answers only the one listing, in the order it was given, and records each prefix asked for. */
class ListingOnly {
  readonly asked: string[] = [];
  readonly #targets: readonly RefTarget[];

  constructor(targets: readonly RefTarget[]) {
    this.#targets = targets;
  }

  readRefTargets(prefix: string): Promise<ReadonlyMap<string, string>> {
    this.asked.push(prefix);
    return Promise.resolve(new Map(this.#targets.filter(([ref]) => ref.startsWith(prefix))));
  }
}

/** A ref store whose listing fails. */
class FailingListing {
  readonly failure = new Error('fatal: not a git repository');

  readRefTargets(): Promise<ReadonlyMap<string, string>> {
    return Promise.reject(this.failure);
  }
}

async function adapterWith(targets: readonly RefTarget[]): Promise<InMemoryGraphAdapter> {
  const adapter = new InMemoryGraphAdapter();
  for (const [ref, target] of targets) {
    await adapter.updateRef(ref, target);
  }
  return adapter;
}

describe('readWriterTips', () => {
  it('reads every writer tip of the graph with one listing of its writers prefix', async () => {
    const refs = new ListingOnly([[writer('alice'), TIP_A], [writer('bob'), TIP_B]]);

    const tips = await readWriterTips(refs, GRAPH);

    expect([...tips]).toEqual([['alice', TIP_A], ['bob', TIP_B]]);
    expect(refs.asked).toEqual([PREFIX]);
  });

  it('answers in sorted writer id order, whatever the order of the listing', async () => {
    const refs = new ListingOnly([
      [writer('zed'), TIP_A], [writer('writer-9'), TIP_B], [writer('alice'), TIP_C],
      [writer('writer-10'), TIP_A], [writer('Bob'), TIP_B],
    ]);

    expect([...(await readWriterTips(refs, GRAPH)).keys()]).toEqual(['Bob', 'alice', 'writer-10', 'writer-9', 'zed']);
  });

  it('leaves out a ref under the writers prefix that is not a writer ref', async () => {
    const refs = new ListingOnly([
      [writer('alice'), TIP_A], [`${PREFIX}nested/deep`, TIP_B], [`${PREFIX}bad~id`, TIP_C],
    ]);

    expect([...await readWriterTips(refs, GRAPH)]).toEqual([['alice', TIP_A]]);
  });

  it('leaves out a writer whose ref has no target', async () => {
    const refs = new ListingOnly([[writer('alice'), ''], [writer('bob'), TIP_B]]);

    expect([...await readWriterTips(refs, GRAPH)]).toEqual([['bob', TIP_B]]);
  });

  it('answers an empty map for a graph without writers', async () => {
    const refs = new ListingOnly([[buildWriterRef('other', 'alice'), TIP_A]]);

    expect((await readWriterTips(refs, GRAPH)).size).toBe(0);
    expect(refs.asked).toEqual([PREFIX]);
  });

  it('refuses an invalid graph name before it reads anything', async () => {
    const refs = new ListingOnly([[writer('alice'), TIP_A]]);

    await expect(readWriterTips(refs, 'bad name')).rejects.toMatchObject({ code: 'E_INVALID_GRAPH_NAME' });
    expect(refs.asked).toEqual([]);
  });

  it('passes a failure of the listing to the caller unchanged', async () => {
    const refs = new FailingListing();

    await expect(readWriterTips(refs, GRAPH)).rejects.toBe(refs.failure);
  });

  describe('against the per-writer loop it replaces', () => {
    const cases: ReadonlyArray<readonly [name: string, targets: readonly RefTarget[], writers: number]> = [
      ['no ref at all', [], 0],
      ['one writer', [[writer('alice'), TIP_A]], 1],
      ['writers created out of id order', [
        [writer('zed'), TIP_A], [writer('writer-9'), TIP_B], [writer('alice'), TIP_C],
        [writer('writer-10'), TIP_A], [writer('Bob'), TIP_B],
      ], 5],
      ['a nested ref under the writers prefix', [[writer('alice'), TIP_A], [`${PREFIX}nested/deep`, TIP_B]], 1],
      ['writers of other graphs, one with a name this graph name starts', [
        [writer('alice'), TIP_A], [buildWriterRef('events-archive', 'carol'), TIP_B], [buildWriterRef('event', 'dave'), TIP_C],
      ], 1],
      ['other refs of the same graph', [[writer('alice'), TIP_A], [buildCheckpointRef(GRAPH), TIP_B]], 1],
      ['two writers at the same tip', [[writer('alice'), TIP_A], [writer('bob'), TIP_A]], 2],
    ];

    it.each(cases)('answers the same entries in the same order: %s', async (_name, targets, writers) => {
      const adapter = await adapterWith(targets);

      const tips = await readWriterTips(adapter, GRAPH);

      expect([...tips]).toEqual([...await perWriterFrontierLoop(adapter, GRAPH)]);
      expect(tips.size).toBe(writers);
    });

    it('answers the same entries through a kernel that exposes only commits and refs', async () => {
      const kernel = new HistoryOnlyKernel(await adapterWith([[writer('zed'), TIP_A], [writer('alice'), TIP_B]]));

      const tips = await readWriterTips(kernel, GRAPH);

      expect([...tips]).toEqual([...await perWriterFrontierLoop(kernel, GRAPH)]);
      expect([...tips]).toEqual([['alice', TIP_B], ['zed', TIP_A]]);
    });
  });
});
