import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import CheckpointController from '../../../../../src/domain/services/controllers/CheckpointController.ts';
import GCPolicy from '../../../../../src/domain/services/GCPolicy.ts';
import type { WarpState } from '../../../../../src/domain/services/JoinReducer.ts';
import type { ProvenanceIndex } from '../../../../../src/domain/services/provenance/ProvenanceIndex.ts';
import type StateHashService from '../../../../../src/domain/services/state/StateHashService.ts';
import type Patch from '../../../../../src/domain/types/Patch.ts';
import { textEncode } from '../../../../../src/domain/utils/bytes.ts';
import { buildCheckpointRef, buildWriterRef, buildWritersPrefix } from '../../../../../src/domain/utils/RefLayout.ts';
import type GitTimelineHistoryAdapter from '../../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import {
  DEFAULT_COMMIT_MESSAGE_CODEC,
  encodeAnchorMessage,
  encodePatchMessage,
} from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import defaultCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type { PatchCommitMessage } from '../../../../../src/ports/CommitMessageCodecPort.ts';
import type LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import type WarpStateCachePort from '../../../../../src/ports/WarpStateCachePort.ts';
import { gitProcesses } from '../../../../helpers/GitProcessCount.ts';
import InMemoryCheckpointStore from '../../../../helpers/InMemoryCheckpointStore.ts';
import perWriterSchema1Scan from '../../../../helpers/PerWriterSchema1Scan.ts';
import { createGitRepo, type GitRepoFixture } from '../../../../helpers/WarpGraphTestRepositories.ts';

/**
 * Spawn-count law for the schema 1 scan (#1228).
 *
 * A runtime host that opens on a graph with no current checkpoint asks whether any writer tip
 * is a schema 1 patch. The scan must read every tip with TWO Git processes, whatever the
 * number of writers: one listing of the writer refs and one batched read of the tip commits.
 * It used to list the writer refs and then read each ref and each tip commit, which is two
 * Git processes for each writer, plus one.
 *
 * The count is of real Git processes on a real repository, through the Git adapter. The
 * answer must not change, so each case also compares it with the per-writer scan.
 */

const GRAPH = 'events';
const PATCH_OID = 'a'.repeat(40);
const MISSING_OBJECT = 'f'.repeat(40);
/** A message that names itself a patch and carries none of a patch's trailers. */
const MALFORMED_PATCH = 'broken patch\n\neg-kind: patch';

/** The host surface the migration boundary reads, over a real Git repository. */
class MigrationHost {
  _graphName = GRAPH;
  _persistence: GitTimelineHistoryAdapter;
  _cachedState: WarpState | null = null;
  _stateDirty = false;
  _checkpointing = false;
  _checkpointStore = new InMemoryCheckpointStore();
  _stateHashService: StateHashService | null = null;
  _provenanceIndex: ProvenanceIndex | null = null;
  _cachedIndexTree: Record<string, Uint8Array> | null = null;
  _codec = defaultCodec;
  _commitMessageCodec = DEFAULT_COMMIT_MESSAGE_CODEC;
  _crypto = new NodeCryptoAdapter();
  _logger: LoggerPort | null = null;
  _gcPolicy = GCPolicy.DEFAULT;
  _patchesSinceGC = 0;
  _lastGCLamport = 0;
  _maxObservedLamport = 0;
  _lastFrontier: Map<string, string> | null = null;
  _cachedViewHash: string | null = null;
  _stateCache: WarpStateCachePort | null = null;
  /** The scan decodes commit messages only; it never reads a patch. */
  readonly _readPatch = vi.fn<(patchMeta: PatchCommitMessage) => Promise<Patch>>();
  /** The scan reads the writer tips from one listing; it never asks the host for the writers. */
  readonly discoverWriters = vi.fn<() => Promise<string[]>>();

  constructor(persistence: GitTimelineHistoryAdapter) {
    this._persistence = persistence;
  }
}

/** One writer and the message of the commit its ref points at. */
type Tip = readonly [writer: string, message: string];

/** One ref and the message of the commit it points at. */
type RefCommit = readonly [ref: string, message: string];

const repositories: GitRepoFixture[] = [];

afterEach(async () => {
  for (const repository of repositories.splice(0)) {
    await repository.cleanup();
  }
});

function writerId(index: number): string {
  return `writer-${String(index).padStart(4, '0')}`;
}

function patchOf(writer: string, schema: number): string {
  return encodePatchMessage({ graph: GRAPH, writer, lamport: 1, patchOid: PATCH_OID, schema });
}

/** `writers` writers of {@link GRAPH}, each with a patch of the current schema at its tip. */
function currentTips(writers: number): Tip[] {
  return Array.from({ length: writers }, (_unused, index): Tip => [writerId(index), patchOf(writerId(index), 2)]);
}

/**
 * A repository whose writer refs of {@link GRAPH} point at one new root commit each. `elsewhere`
 * names other refs the same way. One `fast-import` creates every commit and ref.
 */
async function repositoryOf(tips: readonly Tip[], elsewhere: readonly RefCommit[] = []): Promise<GitRepoFixture> {
  const repository = await createGitRepo('schema-scan-batched');
  repositories.push(repository);
  const refCommits = [...tips.map(([writer, message]): RefCommit => [buildWriterRef(GRAPH, writer), message]), ...elsewhere];
  const commits = refCommits.map(([ref, message]) => [
    `commit ${ref}`,
    'committer Fixture <fixture@example.invalid> 1700000000 +0000',
    `data ${textEncode(message).byteLength}`,
    `${message}\n`,
  ].join('\n'));
  await repository.plumbing.execute({ args: ['fast-import', '--quiet', '--done'], input: `${commits.join('')}done\n` });
  return repository;
}

/** Writes a loose ref file directly, for refs that `update-ref` refuses to create. */
async function writeLooseRef(repository: GitRepoFixture, ref: string, content: string): Promise<void> {
  const path = join(repository.tempDir, '.git', ref);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${content}\n`);
}

/** What a scan answered: its answer, or the error it raised. */
type Outcome =
  | Readonly<{ answer: boolean }>
  | Readonly<{ error: string; message: string; code: string | null; context: WarpError['context'] | null }>;

async function outcomeOf(scan: () => Promise<boolean>): Promise<Outcome> {
  try {
    return { answer: await scan() };
  } catch (error) {
    assert(error instanceof Error, 'a scan raises an Error');
    return {
      error: error.constructor.name,
      message: error.message,
      code: error instanceof WarpError ? error.code : null,
      context: error instanceof WarpError ? error.context : null,
    };
  }
}

/** The outcome of the controller's scan and of the per-writer scan over the same repository. */
async function bothOutcomes(repository: GitRepoFixture): Promise<{ batched: Outcome; perWriter: Outcome }> {
  const controller = new CheckpointController(new MigrationHost(repository.persistence));
  return {
    batched: await outcomeOf(async () => await controller._hasSchema1Patches()),
    perWriter: await outcomeOf(
      async () => await perWriterSchema1Scan(repository.persistence, GRAPH, DEFAULT_COMMIT_MESSAGE_CODEC),
    ),
  };
}

describe('CheckpointController._hasSchema1Patches spawn-count law (#1228)', () => {
  it('starts two Git processes at 10 writers and at 1,000 writers', async () => {
    const processes: number[] = [];
    for (const writers of [10, 1_000]) {
      const repository = await repositoryOf(currentTips(writers));
      const host = new MigrationHost(repository.persistence);
      const controller = new CheckpointController(host);
      let answer = true;

      processes.push(await gitProcesses(async () => {
        answer = await controller._hasSchema1Patches();
      }));

      expect(answer).toBe(false);
      expect(await repository.persistence.listRefs(buildWritersPrefix(GRAPH))).toHaveLength(writers);
      expect(host._readPatch).not.toHaveBeenCalled();
      expect(host.discoverWriters).not.toHaveBeenCalled();
    }

    expect(processes).toEqual([2, 2]);
  });

  it('starts one Git process for a graph with no writers', async () => {
    const repository = await repositoryOf([]);
    const controller = new CheckpointController(new MigrationHost(repository.persistence));
    let answer = true;

    const processes = await gitProcesses(async () => {
      answer = await controller._hasSchema1Patches();
    });

    expect(answer).toBe(false);
    expect(processes).toBe(1);
  });
});

describe('CheckpointController._hasSchema1Patches against the per-writer scan it replaces (#1228)', () => {
  it('answers false for a graph with no writers', async () => {
    const { batched, perWriter } = await bothOutcomes(await repositoryOf([]));

    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: false });
  });

  it('answers false when every tip is a patch of the current schema', async () => {
    const { batched, perWriter } = await bothOutcomes(await repositoryOf(currentTips(10)));

    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: false });
  });

  it('answers true when the last writer in writer id order has a schema 1 patch at its tip', async () => {
    const tips: Tip[] = [...currentTips(9), [writerId(9), patchOf(writerId(9), 1)]];

    const { batched, perWriter } = await bothOutcomes(await repositoryOf(tips));

    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: true });
  });

  it('reads only the writer tips of its own graph, and does not take a tip that is not a patch for one', async () => {
    const retired = patchOf('carol', 1);
    const repository = await repositoryOf(
      [[writerId(0), encodeAnchorMessage({ graph: GRAPH })], ...currentTips(3).slice(1)],
      [
        [buildWriterRef('events-archive', 'carol'), retired],
        [buildCheckpointRef(GRAPH), retired],
        [`${buildWritersPrefix(GRAPH)}nested/deep`, retired],
      ],
    );

    const { batched, perWriter } = await bothOutcomes(repository);

    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: false });
  });

  it('answers once for two writers that share one tip', async () => {
    const repository = await repositoryOf([...currentTips(2), ['writer-8000', patchOf('shared', 1)]]);
    const retired = await repository.persistence.readRef(buildWriterRef(GRAPH, 'writer-8000'));
    await repository.plumbing.execute({
      args: ['update-ref', '--stdin'],
      input: `create ${buildWriterRef(GRAPH, 'writer-9000')} ${retired ?? ''}\n`,
    });

    const { batched, perWriter } = await bothOutcomes(repository);

    expect(await repository.persistence.readRef(buildWriterRef(GRAPH, 'writer-9000'))).toBe(retired);
    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: true });
  });

  it('raises the error of the first unreadable tip when no earlier writer has a schema 1 patch', async () => {
    const repository = await repositoryOf([[writerId(0), patchOf(writerId(0), 2)], [writerId(2), patchOf(writerId(2), 1)]]);
    await writeLooseRef(repository, buildWriterRef(GRAPH, writerId(1)), MISSING_OBJECT);

    const { batched, perWriter } = await bothOutcomes(repository);

    expect(batched).toEqual(perWriter);
    expect(batched).toMatchObject({ error: 'PersistenceError', code: 'E_MISSING_OBJECT', context: { oid: MISSING_OBJECT } });
  });

  it('answers true at a schema 1 patch that comes before an unreadable tip', async () => {
    const repository = await repositoryOf([[writerId(0), patchOf(writerId(0), 1)]]);
    await writeLooseRef(repository, buildWriterRef(GRAPH, writerId(1)), MISSING_OBJECT);

    const { batched, perWriter } = await bothOutcomes(repository);

    expect(batched).toEqual(perWriter);
    expect(batched).toEqual({ answer: true });
  });

  it('raises the same error for a tip that is not a commit', async () => {
    const repository = await repositoryOf(currentTips(2));
    const blob = await repository.persistence.writeBlob('not a commit');
    await writeLooseRef(repository, buildWriterRef(GRAPH, writerId(1)), blob);

    const { batched, perWriter } = await bothOutcomes(repository);

    expect(batched).toEqual(perWriter);
    expect(batched).toMatchObject({ error: 'PersistenceError' });
  });

  it('raises the decoding error of a tip that names itself a patch and is not one', async () => {
    expect(DEFAULT_COMMIT_MESSAGE_CODEC.detectKind(MALFORMED_PATCH)).toBe('patch');
    const tips: Tip[] = [[writerId(0), MALFORMED_PATCH], [writerId(1), patchOf(writerId(1), 1)]];

    const { batched, perWriter } = await bothOutcomes(await repositoryOf(tips));

    expect(batched).toEqual(perWriter);
    expect(batched).toHaveProperty('error');
  });
});
