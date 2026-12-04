import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeFold from '../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import GitConeRecordStoreAdapter from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';
import { counterOfChunk } from '../../../helpers/selectionLeafChunks.ts';
import { createRng } from '../../../helpers/seededRng.ts';

const directories: string[] = [];
const histories: GitTimelineHistoryAdapter[] = [];

afterEach(async () => {
  for (const history of histories.splice(0)) {
    await history.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function replica(): Promise<{ plumbing: Plumbing; store: GitConeRecordStoreAdapter }> {
  const directory = await mkdtemp(join(tmpdir(), 'spike-1344-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  histories.push(history);
  return { plumbing, store: new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() }) };
}

/** Three writers with gapped counters (some near the integer limit) and removes of their own nodes. */
function chains(): PatchEntry[][] {
  const rng = createRng(1344);
  let sha = 0;
  return Array.from({ length: 3 }, (_unused, writer) => {
    const writerId = `writer-${String(writer)}`;
    const live: Array<{ id: string; dot: string }> = [];
    return Array.from({ length: 25 }, (_patch, lamport) => {
      const ops: PatchOp[] = [];
      for (let op = 0; op < 4; op += 1) {
        const segment = rng.next() < 0.2 ? 2 ** 21 - 1 : Math.floor(rng.next() * 3);
        const counter = counterOfChunk(segment, Math.floor(rng.next() * 65_536)) + op;
        const id = `n-${writerId}-${String(counter)}`;
        ops.push(new NodeAdd(id, new Dot(writerId, counter)));
        live.push({ id, dot: Dot.encode(new Dot(writerId, counter)) });
      }
      if (lamport % 4 === 3) {
        const victim = live.splice(0, 1)[0];
        if (victim !== undefined) {
          ops.push(new NodeRemove(victim.id, [victim.dot]));
        }
      }
      sha += 1;
      return new PatchEntry({ patch: new Patch({ writer: writerId, lamport: lamport + 1, context: {}, ops }), sha: `${String(writer)}${sha.toString(16).padStart(39, '0')}` });
    });
  });
}

function interleave(all: readonly PatchEntry[][], seed: number): PatchEntry[] {
  const rng = createRng(seed);
  const cursors = all.map(() => 0);
  const order: PatchEntry[] = [];
  for (;;) {
    const open = all.flatMap((chain, writer) => ((cursors[writer] ?? 0) < chain.length ? [writer] : []));
    if (open.length === 0) {
      return order;
    }
    const writer = open[Math.floor(rng.next() * open.length)] ?? 0;
    order.push(all[writer]?.[cursors[writer] ?? 0] as PatchEntry);
    cursors[writer] = (cursors[writer] ?? 0) + 1;
  }
}

describe('SPIKE #1344: replicas of the recursively bounded directory', () => {
  it('give the same Git tree id for every fold order, batch and flush split', async () => {
    const layout = new SelectionDirectoryLayout({ bucketCapacity: 4 });
    const history = chains();
    const trees: string[] = [];
    for (const plan of [{ seed: 1, batch: 1, flush: 4096 }, { seed: 2, batch: 9, flush: 5 }, { seed: 3, batch: 1_000, flush: 2 }]) {
      const { plumbing, store } = await replica();
      let root = ConeRoot.empty();
      const order = interleave(history, plan.seed);
      for (let start = 0; start < order.length; start += plan.batch) {
        const session = new ConeFoldSession({ store, root, flushRecords: plan.flush, directory: layout });
        for (const patch of order.slice(start, start + plan.batch)) {
          expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
        }
        root = await session.commit();
      }
      trees.push((await plumbing.execute({ args: ['rev-parse', `${root.revision()}^{tree}`] })).trim());
    }
    console.log('SPIKE_GIT_TREES', JSON.stringify(trees));
    expect(new Set(trees).size).toBe(1);
  }, 300_000);
});
