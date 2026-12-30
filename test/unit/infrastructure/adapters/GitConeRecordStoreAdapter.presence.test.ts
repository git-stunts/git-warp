import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import SelectionIndex from '../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../../../src/domain/types/ops/PropertyClear.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import GitConeRecordStoreAdapter from '../../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import PresenceSelectionReader from '../../../helpers/retained/PresenceSelectionReader.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';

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

type Git = { readonly plumbing: Plumbing; readonly open: () => GitConeRecordStoreAdapter };

/** A repository whose `open` gives a new adapter, with no cache of the last one. */
async function repository(): Promise<Git> {
  const directory = await mkdtemp(join(tmpdir(), 'cone-presence-'));
  directories.push(directory);
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const open = (): GitConeRecordStoreAdapter => {
    const history = new GitTimelineHistoryAdapter({ plumbing });
    histories.push(history);
    return new GitConeRecordStoreAdapter({ history, codec: new CborCodec(), random: new SequenceRandomPort() });
  };
  return { plumbing, open };
}

/** The patch at one Lamport tick. Its SHA follows the tick, so it is the same patch in every fold order. */
const patch = (writer: string, lamport: number, ops: PatchOp[]): PatchEntry =>
  new PatchEntry({ patch: new Patch({ writer, lamport, context: {}, ops }), sha: lamport.toString(16).padStart(40, '0') });

/** Folds each patch in its own session of a reopened store. */
async function fold(git: Git, patches: readonly PatchEntry[]): Promise<ConeRoot> {
  let root = ConeRoot.empty();
  for (const entry of patches) {
    const session = new ConeFoldSession({ store: git.open(), root });
    expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
  }
  return root;
}

/** Every record file under a root: its path and the object id of its bytes. */
async function records({ plumbing }: Git, root: ConeRoot): Promise<string[]> {
  return (await plumbing.execute({ args: ['ls-tree', '-r', root.revision()] })).trim().split('\n');
}

const TITLE = SelectionIndex.property('title');
const add = new Dot('w1', 1);
const ADDED = patch('w1', 1, [new NodeAdd('a', add)]);

/** Histories whose last two patches come from two writers, so both orders are legal. The higher Lamport tick wins. */
const RACES: ReadonlyArray<{ readonly name: string; readonly prefix: readonly PatchEntry[]; readonly pair: readonly [PatchEntry, PatchEntry]; readonly shown: readonly string[] }> = [
  { name: 'a set and a clear that wins', prefix: [ADDED],
    pair: [patch('w1', 2, [new NodePropSet('a', 'title', 'x')]), patch('w2', 3, [new PropertyClear('a', 'title')])], shown: [] },
  { name: 'a clear and a set that wins', prefix: [ADDED],
    pair: [patch('w1', 2, [new PropertyClear('a', 'title')]), patch('w2', 3, [new NodePropSet('a', 'title', 'x')])], shown: ['a'] },
  { name: 'a set and a clear that wins, where another key already marks the position', prefix: [patch('w1', 1, [new NodeAdd('a', add), new NodePropSet('a', 'score', 1)])],
    pair: [patch('w1', 2, [new NodePropSet('a', 'title', 'x')]), patch('w2', 3, [new PropertyClear('a', 'title')])], shown: [] },
  { name: 'a property and the add of its node', prefix: [],
    pair: [ADDED, patch('w2', 2, [new NodePropSet('a', 'title', 'x')])], shown: ['a'] },
  { name: 'a property and the removal of its node', prefix: [ADDED],
    pair: [patch('w1', 2, [new NodePropSet('a', 'title', 'x')]), patch('w2', 3, [new NodeRemove('a', [Dot.encode(add)])])], shown: [] },
];

describe('presence records in Git (#816 S3, #1293)', () => {
  for (const { name, prefix, pair: [first, second], shown } of RACES) {
    it(`writes the same keys, bytes and root in both fold orders: ${name}`, async () => {
      const git = await repository();
      const forward = await fold(git, [...prefix, first, second]);
      const backward = await fold(git, [...prefix, second, first]);
      expect(await records(git, backward)).toEqual(await records(git, forward));
      expect(backward.revision()).toBe(forward.revision());
      expect((await new PresenceSelectionReader(git.open()).select(forward, 'node', TITLE)).owners).toEqual(shown);
    });
  }

  it('writes the same keys, bytes and root in both fold orders: an edge property and a re-add of the edge that makes it stale', async () => {
    const git = await repository();
    const first = new Dot('w1', 3);
    const prefix = [
      patch('w1', 1, [new NodeAdd('a', add), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ from: 'a', to: 'b', label: 'l', dot: first })]),
    ];
    const set = patch('w1', 2, [new EdgePropSet({ from: 'a', to: 'b', label: 'l', key: 'title', value: 'x' })]);
    const readded = [
      patch('w2', 3, [new EdgeRemove({ from: 'a', to: 'b', label: 'l', observedDots: [Dot.encode(first)] })]),
      patch('w2', 4, [new EdgeAdd({ from: 'a', to: 'b', label: 'l', dot: new Dot('w2', 1) })]),
    ];
    const forward = await fold(git, [...prefix, set, ...readded]);
    const backward = await fold(git, [...prefix, ...readded, set]);
    expect(await records(git, backward)).toEqual(await records(git, forward));
    expect(backward.revision()).toBe(forward.revision());
    expect((await new PresenceSelectionReader(git.open()).select(forward, 'edge', TITLE)).owners).toEqual([]);
  });
});
