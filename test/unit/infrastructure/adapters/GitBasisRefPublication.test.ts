import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import DerivedBasisRebuildRequiredError from '../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../../../src/domain/errors/PersistenceError.ts';
import MaterializationCoordinate from '../../../../src/domain/materialization/MaterializationCoordinate.ts';
import { createEmptyState } from '../../../../src/domain/services/JoinReducer.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import { checkpointReplayRequest } from '../../../../src/infrastructure/adapters/CheckpointMaterializationRebuild.ts';
import { CborCheckpointStoreAdapter } from '../../../../src/infrastructure/adapters/CborCheckpointStoreAdapter.ts';
import { CborIndexStoreAdapter } from '../../../../src/infrastructure/adapters/CborIndexStoreAdapter.ts';
import GitBasisRefPublication from '../../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasMaterializationStoreAdapter from '../../../../src/infrastructure/adapters/GitCasMaterializationStoreAdapter.ts';
import GitCheckpointRebuild from '../../../../src/infrastructure/adapters/GitCheckpointRebuild.ts';
import NodeCryptoAdapter from '../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import type PatchJournalPort from '../../../../src/ports/PatchJournalPort.ts';

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);
const OID_C = 'c'.repeat(40);
const GRAPH = 'events';
const HEAD_REF = `refs/warp/${GRAPH}/checkpoints/head`;
const ARCHIVE_REF = `refs/warp-local/${GRAPH}/basis-archive/checkpoint/${OID_A}`;

function createPublicationHistory() {
  const refs = new Map<string, string>();
  const readRef = vi.fn(async (ref: string) => refs.get(ref) ?? null);
  const compareAndSwapRef = vi.fn(async (ref: string, newOid: string, expectedOid: string | null) => {
    const current = refs.get(ref) ?? null;
    if (current !== expectedOid) {
      throw new PersistenceError(`CAS mismatch on ${ref}`, PersistenceError.E_REF_IO);
    }
    refs.set(ref, newOid);
  });
  const plumbing = {
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    execute: vi.fn(async () => OID_B),
    executeStream: vi.fn(),
  };
  return { refs, history: { plumbing, readRef, compareAndSwapRef } };
}

describe('GitBasisRefPublication (portable single-ref CAS)', () => {
  it('creates a new ref when previous is null without writing an archive', async () => {
    const { refs, history } = createPublicationHistory();
    const publication = new GitBasisRefPublication(history);

    await publication.publish([{ ref: HEAD_REF, previous: null, verified: OID_B, archive: ARCHIVE_REF }]);

    expect(refs.get(HEAD_REF)).toBe(OID_B);
    expect(refs.has(ARCHIVE_REF)).toBe(false);
  });

  it('pins the archive ref before swapping the target ref and tolerates an already-matching archive', async () => {
    const { refs, history } = createPublicationHistory();
    refs.set(HEAD_REF, OID_A);
    const publication = new GitBasisRefPublication(history);

    await publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: ARCHIVE_REF }]);
    expect(refs.get(ARCHIVE_REF)).toBe(OID_A);
    expect(refs.get(HEAD_REF)).toBe(OID_B);

    // Repeating publication when the archive already points to the identical prior revision succeeds.
    refs.set(HEAD_REF, OID_A);
    await publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_C, archive: ARCHIVE_REF }]);
    expect(refs.get(ARCHIVE_REF)).toBe(OID_A);
    expect(refs.get(HEAD_REF)).toBe(OID_C);
  });

  it('succeeds idempotently if another caller archives the identical prior revision concurrently', async () => {
    const { refs, history } = createPublicationHistory();
    refs.set(HEAD_REF, OID_A);
    const originalCas = history.compareAndSwapRef;
    history.compareAndSwapRef = vi.fn(async (ref: string, newOid: string, expectedOid: string | null) => {
      if (ref === ARCHIVE_REF && expectedOid === null) {
        refs.set(ARCHIVE_REF, OID_A);
        throw new Error('concurrent create');
      }
      await originalCas(ref, newOid, expectedOid);
    });
    const publication = new GitBasisRefPublication(history);

    await publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: ARCHIVE_REF }]);

    expect(refs.get(ARCHIVE_REF)).toBe(OID_A);
    expect(refs.get(HEAD_REF)).toBe(OID_B);
  });

  it('refuses when the archive already names a different revision or cannot be created', async () => {
    const { refs, history } = createPublicationHistory();
    refs.set(HEAD_REF, OID_A);
    refs.set(ARCHIVE_REF, OID_C);
    const publication = new GitBasisRefPublication(history);

    await expect(
      publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: ARCHIVE_REF }]),
    ).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    expect(refs.get(HEAD_REF)).toBe(OID_A);

    refs.delete(ARCHIVE_REF);
    history.compareAndSwapRef.mockRejectedValueOnce(new Error('permission denied'));
    await expect(
      publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: ARCHIVE_REF }]),
    ).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    expect(refs.get(HEAD_REF)).toBe(OID_A);
  });

  it('wraps head CAS failures and rejects non-ref names or invalid OIDs', async () => {
    const { refs, history } = createPublicationHistory();
    refs.set(HEAD_REF, OID_C);
    const publication = new GitBasisRefPublication(history);

    await expect(
      publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: ARCHIVE_REF }]),
    ).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });

    await expect(
      publication.publish([{ ref: 'HEAD', previous: null, verified: OID_B, archive: ARCHIVE_REF }]),
    ).rejects.toThrow(AdapterValidationError);
    await expect(
      publication.publish([{ ref: HEAD_REF, previous: null, verified: 'not-a-sha', archive: ARCHIVE_REF }]),
    ).rejects.toThrow(AdapterValidationError);
    await expect(
      publication.publish([{ ref: HEAD_REF, previous: OID_A, verified: OID_B, archive: HEAD_REF }]),
    ).rejects.toThrow(AdapterValidationError);
    // All entries are validated before any ref mutation runs.
    const untouched = createPublicationHistory();
    await expect(
      new GitBasisRefPublication(untouched.history).publish([
        { ref: HEAD_REF, previous: null, verified: OID_B, archive: ARCHIVE_REF },
        { ref: 'HEAD', previous: null, verified: OID_C, archive: ARCHIVE_REF },
      ]),
    ).rejects.toThrow(AdapterValidationError);
    expect(untouched.refs.size).toBe(0);
  });
});

describe('GitCheckpointRebuild unit branches', () => {
  function createRebuildHarness() {
    const history = new InMemoryGraphAdapter();
    const assets = new InMemoryBlobStorageAdapter();
    const cas = new InMemoryGitCasFacade({ history, storage: assets });
    const crypto = new NodeCryptoAdapter();
    const checkpoints = new CborCheckpointStoreAdapter({
      codec: defaultCodec,
      crypto,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
      history,
      cas,
    });
    const materializations = new GitCasMaterializationStoreAdapter({
      cas,
      codec: defaultCodec,
      crypto,
      laneName: GRAPH,
    });
    const indexes = new CborIndexStoreAdapter({ codec: defaultCodec, assetStorage: assets, cas });
    const entries = new Map<string, PatchEntry[]>();
    const patchJournal: PatchJournalPort = {
      appendPatch: vi.fn(),
      readPatch: vi.fn(),
      scanPatchRange(writerId: string) {
        return WarpStream.from(entries.get(writerId) ?? []);
      },
      scanPatchHistory: vi.fn(),
    };
    const publication = {
      prepareCommit: vi.fn(async ({ treeOid, parentOids, message }: {
        readonly treeOid: string;
        readonly parentOids: string[];
        readonly message: string;
      }) => await history.commitNodeWithTree({ treeOid, parents: parentOids, message })),
      publish: vi.fn(async (replacements: readonly { readonly ref: string; readonly verified: string }[]) => {
        for (const { ref, verified } of replacements) {
          await history.updateRef(ref, verified);
        }
      }),
    };
    const rebuild = new GitCheckpointRebuild({
      storage: { checkpoints, indexes, materializations, patchJournal },
      codec: defaultCodec,
      crypto,
      publication,
    });
    return { history, checkpoints, materializations, entries, publication, rebuild };
  }

  it('rebuilds when previous is null, reuses verified matching checkpoints, and rebuilds on epoch refusal', async () => {
    const { checkpoints, materializations, entries, publication, rebuild } = createRebuildHarness();
    const entryA = new PatchEntry({
      sha: OID_A,
      patch: new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('n1', new Dot('alice', 1))] }),
    });
    const entryB = new PatchEntry({
      sha: OID_B,
      patch: new Patch({ writer: 'bob', lamport: 2, context: {}, ops: [new NodeAdd('n2', new Dot('bob', 1))] }),
    });
    entries.set('alice', [entryA]);
    entries.set('bob', [entryB]);
    // Insert bob before alice so multi-writer canonical sorting executes compareStrings.
    const frontier = new Map([['bob', OID_B], ['alice', OID_A]]);

    const first = await rebuild.ensureCurrent({ graph: GRAPH, frontier, previous: null });
    expect(publication.publish).toHaveBeenCalledTimes(1);

    // Identical verified frontier returns previous without re-publishing.
    const reused = await rebuild.ensureCurrent({ graph: GRAPH, frontier, previous: first });
    expect(reused).toBe(first);
    expect(publication.publish).toHaveBeenCalledTimes(1);

    // A current-epoch previous checkpoint at a stale frontier triggers a rebuild.
    const singleFrontier = new Map([['alice', OID_A]]);
    const advanced = await rebuild.ensureCurrent({ graph: GRAPH, frontier: singleFrontier, previous: first });
    expect(publication.publish).toHaveBeenCalledTimes(2);
    expect(advanced).not.toBe(first);

    // A pre-epoch DerivedBasisRebuildRequiredError triggers a verified rebuild.
    vi.spyOn(checkpoints, 'loadBasis').mockRejectedValueOnce(new DerivedBasisRebuildRequiredError(first));
    const rebuilt = await rebuild.ensureCurrent({ graph: GRAPH, frontier, previous: first });
    expect(publication.publish).toHaveBeenCalledTimes(3);
    expect(rebuilt).toBeTruthy();

    // Non-epoch errors from loadBasis propagate unchanged.
    const ioError = new PersistenceError('disk full', PersistenceError.E_REF_IO);
    vi.spyOn(checkpoints, 'loadBasis').mockRejectedValueOnce(ioError);
    await expect(rebuild.ensureCurrent({ graph: GRAPH, frontier, previous: first })).rejects.toBe(ioError);

    // Mismatched verified basis throws E_CHECKPOINT_REBUILD_VERIFICATION.
    const loadBasis = checkpoints.loadBasis.bind(checkpoints);
    vi.spyOn(checkpoints, 'loadBasis').mockImplementationOnce(async (sha, graph) => {
      const loaded = await loadBasis(sha, graph);
      return { ...loaded, stateHash: '0'.repeat(64) };
    });
    await expect(rebuild.run({ graph: GRAPH, frontier, previous: null })).rejects.toMatchObject({
      code: 'E_CHECKPOINT_REBUILD_VERIFICATION',
    });

    // Incomplete writer scan throws E_CHECKPOINT_REBUILD_VERIFICATION.
    await expect(rebuild.run({ graph: GRAPH, frontier: new Map([['alice', OID_B]]), previous: null })).rejects.toMatchObject({
      code: 'E_CHECKPOINT_REBUILD_VERIFICATION',
    });

    // checkpointReplayRequest omits provenanceSupport when provenanceIndex is undefined.
    const req = checkpointReplayRequest({
      coordinate: new MaterializationCoordinate({ frontier, ceiling: null }),
      state: createEmptyState(),
      stateHash: '1'.repeat(64),
    });
    expect('provenanceSupport' in req).toBe(false);

    await materializations.close();
  });
});
