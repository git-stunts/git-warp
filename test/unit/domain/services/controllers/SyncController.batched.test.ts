import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import SyncController from '../../../../../src/domain/services/controllers/SyncController.ts';
import type { SyncHost } from '../../../../../src/domain/services/controllers/SyncControllerTypes.ts';
import type { WarpState } from '../../../../../src/domain/services/JoinReducer.ts';
import type SnapshotWarpState from '../../../../../src/domain/services/snapshot/SnapshotWarpState.ts';
import { buildCheckpointRef, buildWriterRef, buildWritersPrefix } from '../../../../../src/domain/utils/RefLayout.ts';
import GitTimelineHistoryAdapter from '../../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { gitProcesses } from '../../../../helpers/GitProcessCount.ts';
import ManualClock from '../../../../helpers/ManualClock.ts';
import perWriterFrontierLoop, { listedWriterIds } from '../../../../helpers/PerWriterFrontierLoop.ts';
import SequenceRandomPort from '../../../../helpers/SequenceRandomPort.ts';

/**
 * Spawn-count law for the writer frontier (#1228).
 *
 * `getFrontier` must read every writer tip with ONE Git process, whatever the number of
 * writers. It used to list the writer refs and then read each ref, which is one Git process
 * for the listing and one for each writer: every materialize, status and sync request paid
 * that for each writer chain in the repository.
 *
 * The count is of real Git processes on a real repository, through the Git adapter. The
 * answer must not change, so each case also compares it with the per-writer loop.
 */

const GRAPH = 'events';
const MISSING_OBJECT = 'f'.repeat(40);

/** The host surface `getFrontier` reads, over a real Git repository. */
class FrontierHost implements SyncHost {
  _cachedState: WarpState | null = null;
  _lastFrontier: Map<string, string> | null = null;
  _stateDirty = false;
  _patchesSinceGC = 0;
  _graphName = GRAPH;
  _persistence: GitTimelineHistoryAdapter;
  _codec = defaultCodec;
  _crypto = new NodeCryptoAdapter();
  _random = new SequenceRandomPort();
  _clock = new ManualClock();
  _logger = null;
  _syncReplayProtection = null;
  _patchesSinceCheckpoint = 0;
  _maxObservedLamport = 0;

  constructor(persistence: GitTimelineHistoryAdapter) {
    this._persistence = persistence;
  }

  materialize(): Promise<SnapshotWarpState> {
    return Promise.reject(new Error('reading the frontier never materializes'));
  }

  _setMaterializedState(): Promise<object> {
    return Promise.reject(new Error('reading the frontier never replaces the state'));
  }

  /** As the runtime lists writers: one listing of ref names, parsed and sorted. */
  async discoverWriters(): Promise<string[]> {
    return await listedWriterIds(this._persistence, this._graphName);
  }
}

type Repository = Readonly<{
  directory: string;
  plumbing: Awaited<ReturnType<typeof Plumbing.createDefault>>;
  history: GitTimelineHistoryAdapter;
  tips: readonly string[];
}>;

const repositories: Repository[] = [];

afterEach(async () => {
  for (const repository of repositories.splice(0)) {
    await repository.history.close();
    await rm(repository.directory, { recursive: true, force: true });
  }
});

function writerId(index: number): string {
  return `writer-${String(index).padStart(4, '0')}`;
}

/** A repository with `writers` writer refs of {@link GRAPH}, created with one `update-ref`, over three distinct tips. */
async function repositoryOf(writers: number): Promise<Repository> {
  const directory = await mkdtemp(join(tmpdir(), 'frontier-batched-'));
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  const tips = [await history.writeBlob('tip-0'), await history.writeBlob('tip-1'), await history.writeBlob('tip-2')];
  const repository = { directory, plumbing, history, tips };
  repositories.push(repository);
  const creations: string[] = [];
  for (let index = 0; index < writers; index += 1) {
    creations.push(`create ${buildWriterRef(GRAPH, writerId(index))} ${tips[index % tips.length] ?? ''}\n`);
  }
  await plumbing.execute({ args: ['update-ref', '--stdin'], input: creations.join('') });
  return repository;
}

/** Writes a loose ref file directly, for refs that `update-ref` refuses to create. */
async function writeLooseRef(repository: Repository, ref: string, content: string): Promise<void> {
  const path = join(repository.directory, '.git', ref);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${content}\n`);
}

describe('SyncController.getFrontier spawn-count law (#1228)', () => {
  it('starts one Git process at 10 writers and at 1,000 writers', async () => {
    const processes: number[] = [];
    for (const writers of [10, 1_000]) {
      const repository = await repositoryOf(writers);
      const controller = new SyncController(new FrontierHost(repository.history));
      let frontier = new Map<string, string>();

      processes.push(await gitProcesses(async () => {
        frontier = await controller.getFrontier();
      }));

      expect(frontier.size).toBe(writers);
    }

    expect(processes).toEqual([1, 1]);
  });

  it('answers what the per-writer loop answers over the same repository, in the same order', async () => {
    const repository = await repositoryOf(10);
    const [tip = ''] = repository.tips;
    await repository.plumbing.execute({
      args: ['update-ref', '--stdin'],
      input: [
        `create ${buildWritersPrefix(GRAPH)}nested/deep ${tip}`,
        `create ${buildWriterRef('events-archive', 'carol')} ${tip}`,
        `create ${buildCheckpointRef(GRAPH)} ${tip}`,
        '',
      ].join('\n'),
    });

    const frontier = await new SyncController(new FrontierHost(repository.history)).getFrontier();

    expect([...frontier]).toEqual([...await perWriterFrontierLoop(repository.history, GRAPH)]);
    expect([...frontier.keys()]).toEqual(Array.from({ length: 10 }, (_unused, index) => writerId(index)));
    expect(frontier.get(writerId(4))).toBe(repository.tips[1]);
  });

  it('answers what the per-writer loop answers for writer refs that Git cannot read whole', async () => {
    const repository = await repositoryOf(2);
    await writeLooseRef(repository, buildWriterRef(GRAPH, 'ghost'), MISSING_OBJECT);
    await writeLooseRef(repository, buildWriterRef(GRAPH, 'torn'), 'not-an-object-id');
    await writeLooseRef(repository, buildWriterRef(GRAPH, 'symbolic-nowhere'), `ref: ${buildWriterRef(GRAPH, 'absent')}`);
    await writeLooseRef(repository, buildWriterRef(GRAPH, 'symbolic-zero'), `ref: ${buildWriterRef(GRAPH, writerId(0))}`);

    const frontier = await new SyncController(new FrontierHost(repository.history)).getFrontier();

    expect([...frontier]).toEqual([...await perWriterFrontierLoop(repository.history, GRAPH)]);
    expect(frontier.get('ghost')).toBe(MISSING_OBJECT);
    expect(frontier.get('symbolic-zero')).toBe(repository.tips[0]);
    expect(frontier.has('torn')).toBe(false);
    expect(frontier.has('symbolic-nowhere')).toBe(false);
    expect(frontier.size).toBe(4);
  });
});
