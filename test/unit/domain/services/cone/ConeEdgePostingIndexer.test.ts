import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

let shas = 0;

function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

async function foldAll(store: InMemoryConeRecordStore, entries: readonly PatchEntry[]): Promise<ConeRoot> {
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  for (const patchEntry of entries) {
    const outcome = await ConeFold.fold(session, patchEntry);
    if (!(outcome instanceof ConeFolded)) {
      throw new TypeError(`fold of ${patchEntry.sha} was obstructed`);
    }
  }
  return await session.commit();
}

const postingRecords = (store: InMemoryConeRecordStore, root: ConeRoot): ConeRecord[] =>
  store.allRecords(root).filter((record) => String(record.key().family) === 'posting');

describe('edge posting substrate (#1437)', () => {
  it('lists a folded edge in the four posting lists that hold it', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldAll(store, [entry('w1', [
      new NodeAdd('a', new Dot('w1', 1)),
      new NodeAdd('b', new Dot('w1', 2)),
      new EdgeAdd({ from: 'a', to: 'b', label: 'links', dot: new Dot('w1', 3) }),
    ])]);

    // (out, a, links), (out, a), (in, b, links) and (in, b): one root record each.
    expect(postingRecords(store, root)).toHaveLength(4);
  });
});
