import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import PatchPublicationConflictError from '../../../../src/domain/errors/PatchPublicationConflictError.ts';
import SyncError from '../../../../src/domain/errors/SyncError.ts';
import AssetHandle from '../../../../src/domain/storage/AssetHandle.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import ObservedWriteFrontier from '../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../src/domain/types/ObservedWriterHead.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import { createGitCasPatchStorage } from '../../../../src/ports/CommitMessageCodecPort.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import PropSet from '../../../../src/domain/types/ops/PropSet.ts';
import EntityAdmissionBoundary from '../../../../src/domain/types/EntityAdmissionBoundary.ts';
import EntityAdmissionOrigin from '../../../../src/domain/types/EntityAdmissionOrigin.ts';
import { CborPatchJournalAdapter } from '../../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import {
  DEFAULT_COMMIT_MESSAGE_CODEC,
} from '../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import PatchJournalPort from '../../../../src/ports/PatchJournalPort.ts';
import InMemoryBlobStorageAdapter from '../../../helpers/InMemoryBlobStorageAdapter.ts';
import InMemoryGitCasFacade from '../../../helpers/InMemoryGitCasFacade.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const TARGET_REF = 'refs/warp/test/writers/alice';

function createFixture() {
  const history = new InMemoryGraphAdapter();
  const assets = new InMemoryBlobStorageAdapter();
  const cas = new InMemoryGitCasFacade({ history, storage: assets });
  const journal = new CborPatchJournalAdapter({
    assetStorage: assets,
    cas,
    codec: new CborCodec(),
    commitReader: history,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    graph: 'test',
  });
  return { history, assets, cas, journal };
}

function createPatch(
  lamport: number,
  nodeId: string,
  writer = 'alice',
): Patch {
  return new Patch({
    schema: 3,
    writer,
    lamport,
    context: { [writer]: lamport - 1 },
    ops: [new NodeAdd(nodeId, new Dot(writer, lamport))],
    reads: [],
    writes: [nodeId],
  });
}

describe('CborPatchJournalAdapter semantic publication', () => {
  it('is a PatchJournalPort and rejects missing semantic dependencies', () => {
    const { journal, assets, cas, history } = createFixture();
    expect(journal).toBeInstanceOf(PatchJournalPort);

    // @ts-expect-error Runtime guard for JavaScript callers.
    expect(() => new CborPatchJournalAdapter({ cas, codec: new CborCodec(), commitReader: history }))
      .toThrow(/assetStorage/);
    // @ts-expect-error Runtime guard for JavaScript callers.
    expect(() => new CborPatchJournalAdapter({ assetStorage: assets, codec: new CborCodec(), commitReader: history }))
      .toThrow(/cas/);
    // @ts-expect-error Runtime guard for JavaScript callers.
    expect(() => new CborPatchJournalAdapter({ assetStorage: assets, cas, commitReader: history }))
      .toThrow(/codec/);
  });

  it('streams a patch, bundles every attachment, and publishes retention evidence', async () => {
    const { history, assets, cas, journal } = createFixture();
    const attachment = await assets.store('attachment');
    const patch = createPatch(1, 'node:a');

    const published = await journal.appendPatch({
      patch,
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [attachment, attachment],
    });

    expect(await history.readRef(TARGET_REF)).toBe(published.sha);
    expect(published.retention).toMatchObject({
      policy: 'pinned',
      reachability: 'anchored',
      root: { kind: 'publication', locator: TARGET_REF, generation: published.sha },
    });
    expect(cas.readPublicationRoot(published.sha)).toBe(published.bundleHandle.toString());
    expect(cas.readBundleMembers(published.bundleHandle.toString())).toEqual([
      ['attachments/00000000', attachment.toString()],
      ['patch', published.stagedPatch.handle.toString()],
    ]);
  });

  it('round-trips runtime patch classes through the published commit locator', async () => {
    const { history, journal } = createFixture();
    const original = createPatch(1, 'node:a');
    const published = await journal.appendPatch({
      patch: original,
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const commit = await history.getNodeInfo(published.sha);
    const loaded = await journal.readPatch(DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(commit.message));

    expect(loaded.writer).toBe('alice');
    expect(loaded.lamport).toBe(1);
    expect(loaded.ops[0]).toBeInstanceOf(NodeAdd);
    const operation = loaded.ops[0];
    if (!(operation instanceof NodeAdd)) { throw new Error('Expected decoded NodeAdd'); }
    expect(operation.node).toBe('node:a');
  });

  it('round-trips exact entity admission boundaries with the retained patch', async () => {
    const { history, journal } = createFixture();
    const original = new Patch({
      writer: 'alice',
      lamport: 1,
      context: {},
      ops: [
        new NodeAdd('capture:1', new Dot('alice', 1)),
        new PropSet('capture:1', 'body', 'hello'),
      ],
      writes: ['capture:1'],
      entityAdmissions: [new EntityAdmissionBoundary({
        operationIndex: 0,
        operationCount: 2,
        origin: EntityAdmissionOrigin.suppliedSubject(),
      })],
    });
    const published = await journal.appendPatch({
      patch: original,
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const commit = await history.getNodeInfo(published.sha);

    const loaded = await journal.readPatch(
      DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(commit.message),
    );

    expect(loaded.entityAdmissions).toEqual([
      expect.objectContaining({
        operationIndex: 0,
        operationCount: 2,
        origin: expect.objectContaining({ kind: 'supplied-subject', namespace: null }),
      }),
    ]);
    expect(loaded.entityAdmissions?.[0]).toBeInstanceOf(EntityAdmissionBoundary);
    expect(loaded.entityAdmissions?.[0]?.origin).toBeInstanceOf(EntityAdmissionOrigin);
  });

  it('refuses publication through a journal bound to another graph', async () => {
    const { journal } = createFixture();

    await expect(journal.appendPatch({
      patch: createPatch(1, 'node:foreign'),
      graph: 'other-graph',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    })).rejects.toMatchObject({ code: 'E_PATCH_GRAPH_MISMATCH' });
  });

  it('refuses publication under a writer that contradicts the patch payload', async () => {
    const { journal } = createFixture();

    await expect(journal.appendPatch({
      patch: createPatch(1, 'node:bob', 'bob'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    })).rejects.toMatchObject({ code: 'E_PATCH_WRITER_MISMATCH' });
  });

  it('maps provider publication conflicts to a typed domain error', async () => {
    const { history, assets, cas } = createFixture();
    const providerFailure = Object.assign(new Error('conflict'), {
      code: 'PUBLICATION_CONFLICT',
    });
    const journal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas: {
        bundles: cas.bundles,
        publications: { commit: () => Promise.reject(providerFailure) },
      },
      codec: new CborCodec(),
      commitReader: history,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
      graph: 'test',
    });

    await expect(journal.appendPatch({
      patch: createPatch(1, 'node:a'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    })).rejects.toMatchObject({
      code: PatchPublicationConflictError.CODE,
      cause: providerFailure,
    });
  });

  it('preserves non-conflict provider failure without moving the writer ref', async () => {
    const { history, assets, cas } = createFixture();
    const failure = new Error('publication storage unavailable');
    const journal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas: { bundles: cas.bundles, publications: { commit: () => Promise.reject(failure) } },
      codec: new CborCodec(), commitReader: history, graph: 'test',
    });
    await expect(journal.appendPatch({
      patch: createPatch(1, 'node:a'), graph: 'test', writer: 'alice', targetRef: TARGET_REF,
      expectedHead: null, parent: null, attachments: [],
    })).rejects.toBe(failure);
    expect(await history.readRef(TARGET_REF)).toBeNull();
  });

  it('maps a transport conflict without manufacturing an Error cause', async () => {
    const { history, assets, cas } = createFixture();
    const journal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas: { bundles: cas.bundles, publications: { commit: () => Promise.reject({ code: 'PUBLICATION_CONFLICT' }) } },
      codec: new CborCodec(), commitReader: history, graph: 'test',
    });
    const publication = journal.appendPatch({
      patch: createPatch(1, 'node:a'), graph: 'test', writer: 'alice', targetRef: TARGET_REF,
      expectedHead: null, parent: null, attachments: [],
    });
    await expect(publication).rejects.toMatchObject({ code: PatchPublicationConflictError.CODE });
    await expect(publication).rejects.not.toHaveProperty('cause');
    expect(await history.readRef(TARGET_REF)).toBeNull();
  });

  it('retains observation custody while following an immutable writer history', async () => {
    const { journal } = createFixture();
    const first = await journal.appendPatch({
      patch: createPatch(1, 'node:a'), graph: 'test', writer: 'alice', targetRef: TARGET_REF,
      expectedHead: null, parent: null, attachments: [],
    });
    const observation = new ObservedWriteFrontier('test', [new ObservedWriterHead('alice', first.sha, 1)]);
    const second = await journal.appendPatch({
      patch: new Patch({ writer: 'alice', lamport: 2, context: { alice: 1 },
        ops: [new NodeAdd('node:b', new Dot('alice', 2))], observedFrontier: observation }),
      graph: 'test', writer: 'alice', targetRef: TARGET_REF,
      expectedHead: first.sha, parent: first.sha, attachments: [],
    });
    const entries = await journal.scanPatchHistory('alice', second.sha).collect();
    expect(entries.map(entry => entry.sha)).toEqual([second.sha, first.sha]);
    expect(entries[0]?.patch.observedFrontier?.frontier()).toEqual(new Map([['alice', first.sha]]));
    expect(Object.hasOwn(entries[1]?.patch ?? {}, 'observedFrontier')).toBe(false);
  });

  it('refuses a non-patch history head instead of inventing retained evidence', async () => {
    const { history, journal } = createFixture();
    const nonPatch = await history.commitNode({ message: 'ordinary Git commit' });
    await expect(journal.scanPatchHistory('alice', nonPatch).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });

  it('scans a causal patch range in chronological order and detects divergence', async () => {
    const { history, journal } = createFixture();
    const first = await journal.appendPatch({
      patch: createPatch(1, 'node:a'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const second = await journal.appendPatch({
      patch: createPatch(2, 'node:b'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: first.sha,
      parent: first.sha,
      attachments: [],
    });

    const entries = await journal.scanPatchRange('alice', null, second.sha).collect();
    expect(entries.map((entry) => entry.sha)).toEqual([first.sha, second.sha]);
    expect(entries.map((entry) => entry.patch.lamport)).toEqual([1, 2]);
    await expect(journal.scanPatchRange('alice', 'f'.repeat(40), second.sha).collect())
      .rejects.toBeInstanceOf(SyncError);

    const nonPatch = await history.commitNode({
      message: 'not a patch publication',
      parents: [first.sha],
    });
    await expect(journal.scanPatchRange('alice', first.sha, nonPatch).collect())
      .rejects.toBeInstanceOf(SyncError);
  });

  it('refuses retained history that crosses into another graph', async () => {
    const { history, assets, cas, journal } = createFixture();
    const foreignJournal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas,
      codec: new CborCodec(),
      commitReader: history,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
      graph: 'other-graph',
    });
    const foreign = await foreignJournal.appendPatch({
      patch: createPatch(1, 'node:foreign'),
      graph: 'other-graph',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });

    await expect(journal.scanPatchHistory('alice', foreign.sha).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });

  it('refuses retained patch history with more than one parent', async () => {
    const { history, journal } = createFixture();
    const left = await journal.appendPatch({
      patch: createPatch(1, 'node:left'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const right = await journal.appendPatch({
      patch: createPatch(2, 'node:right'),
      graph: 'test',
      writer: 'alice',
      targetRef: TARGET_REF,
      expectedHead: left.sha,
      parent: left.sha,
      attachments: [],
    });
    const rightCommit = await history.getNodeInfo(right.sha);
    const nonLinear = await history.commitNode({
      message: rightCommit.message,
      parents: [right.sha, left.sha],
    });

    await expect(journal.scanPatchHistory('alice', nonLinear).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });

  it('refuses retained history whose patch payload contradicts its trailer', async () => {
    const { history, journal } = createFixture();
    const mismatched = new Patch({
      schema: 3,
      writer: 'bob',
      lamport: 1,
      context: {},
      ops: [new NodeAdd('node:mismatch', Dot.create('bob', 1))],
      writes: ['node:mismatch'],
    });
    const published = await journal.appendPatch({
      patch: mismatched,
      graph: 'test',
      writer: 'bob',
      targetRef: TARGET_REF,
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const commit = await history.getNodeInfo(published.sha);
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(commit.message);
    const forged = await history.commitNode({
      message: DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
        ...message,
        writer: 'alice',
      }),
      parents: [],
    });

    await expect(journal.scanPatchHistory('alice', forged).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });
  });
});

it('refuses observation metadata for another graph before publication or retained use', async () => {
  const { history, assets, journal } = createFixture();
  const patch = new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [],
    observedFrontier: new ObservedWriteFrontier('other', []) });
  await expect(journal.appendPatch({ patch, graph: 'test', writer: 'alice', targetRef: TARGET_REF,
    expectedHead: null, parent: null, attachments: [] })).rejects.toMatchObject({ code: 'E_PATCH_NO_STATE' });
  expect(await history.readRef(TARGET_REF)).toBeNull();
  const staged = await assets.stage(WarpStream.from([new CborCodec().encode(patch)]), { slug: 'wrong-graph', filename: 'patch.cbor' });
  const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
    kind: 'patch', graph: 'test', writer: 'alice', lamport: 1, schema: 2,
    patchHandle: staged.handle,
    storage: createGitCasPatchStorage({ encrypted: false }),
  });
  await expect(journal.readPatch(DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(message)))
    .rejects.toMatchObject({ code: 'E_PATCH_NO_STATE' });
});

describe('CborPatchJournalAdapter.scanRecoveryRange (fork-compatible checkpoint recovery)', () => {
  it('traverses inherited fork history while preserving sync ingress strictness, non-patch stops, lineage boundaries, and add-dot ownership', async () => {
    const { history, assets, cas } = createFixture();
    const codec = new CborCodec();
    const originalJournal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas,
      codec,
      commitReader: history,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
      graph: 'original',
    });
    const forkedJournal = new CborPatchJournalAdapter({
      assetStorage: assets,
      cas,
      codec,
      commitReader: history,
      commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
      graph: 'forked',
    });

    // Non-patch anchor commit at root to cover the detectKind !== 'patch' break branch.
    const anchorSha = await history.commitNode({ message: 'non-patch anchor', parents: [] });
    const inheritedPatch = new Patch({
      schema: 3,
      writer: 'alice',
      lamport: 1,
      context: {},
      ops: [new NodeAdd('shared', Dot.create('alice', 1))],
      writes: ['shared'],
      observedFrontier: new ObservedWriteFrontier('original', []),
    });
    const inherited = await originalJournal.appendPatch({
      patch: inheritedPatch,
      graph: 'original',
      writer: 'alice',
      targetRef: 'refs/warp/original/writers/alice',
      expectedHead: null,
      parent: anchorSha,
      attachments: [],
    });
    // Also test a root commit without parent (parents[0] ?? null -> null branch).
    const rootInherited = await originalJournal.appendPatch({
      patch: createPatch(1, 'root-only', 'alice'),
      graph: 'original',
      writer: 'alice',
      targetRef: 'refs/warp/original/writers/root-alice',
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    const rootEntries = await forkedJournal.scanRecoveryRange('fork-writer', rootInherited.sha).collect();
    expect(rootEntries.map((entry) => entry.sha)).toEqual([rootInherited.sha]);

    // Fork-local patch built atop inherited commit.
    const forkLocal = await forkedJournal.appendPatch({
      patch: createPatch(2, 'fork-only', 'fork-writer'),
      graph: 'forked',
      writer: 'fork-writer',
      targetRef: 'refs/warp/forked/writers/fork-writer',
      expectedHead: null,
      parent: inherited.sha,
      attachments: [],
    });

    // Recovery scan accepts inherited fork lineage chronologically; sync ingress scanPatchRange remains strict.
    const recovered = await forkedJournal.scanRecoveryRange('fork-writer', forkLocal.sha).collect();
    expect(recovered.map((entry) => entry.sha)).toEqual([inherited.sha, forkLocal.sha]);
    expect(recovered[0]?.patch.writer).toBe('alice');
    expect(recovered[1]?.patch.writer).toBe('fork-writer');
    await expect(forkedJournal.scanPatchRange('fork-writer', null, forkLocal.sha).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });

    // Same-graph writer impersonation (forked/bob under forked/fork-writer) is rejected.
    const bobFork = await forkedJournal.appendPatch({
      patch: createPatch(1, 'bob-node', 'bob'),
      graph: 'forked',
      writer: 'bob',
      targetRef: 'refs/warp/forked/writers/bob',
      expectedHead: null,
      parent: null,
      attachments: [],
    });
    await expect(forkedJournal.scanRecoveryRange('fork-writer', bobFork.sha).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });

    // Graph re-entry cycle (forked -> original -> forked) is rejected.
    const inheritedNode = await history.getNodeInfo(inherited.sha);
    const reenteredOriginal = await history.commitNode({
      message: inheritedNode.message,
      parents: [bobFork.sha],
    });
    const forkNode = await history.getNodeInfo(forkLocal.sha);
    const cyclicFork = await history.commitNode({
      message: forkNode.message,
      parents: [reenteredOriginal],
    });
    await expect(forkedJournal.scanRecoveryRange('fork-writer', cyclicFork).collect())
      .rejects.toMatchObject({ code: 'E_SYNC_PATCH_HISTORY' });

    // Foreign add-dot in an inherited commit is still rejected at hydration boundary.
    const forgedPatch = new Patch({
      schema: 3,
      writer: 'alice',
      lamport: 3,
      context: {},
      ops: [new NodeAdd('forged', Dot.create('mallory', 1))],
      writes: ['forged'],
    });
    const forgedAsset = await assets.stage(WarpStream.from([codec.encode(forgedPatch)]), {
      slug: 'forged-inherited',
      filename: 'patch.cbor',
    });
    const forgedCommit = await history.commitNode({
      message: DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
        kind: 'patch',
        graph: 'original',
        writer: 'alice',
        lamport: 3,
        schema: 3,
        patchHandle: forgedAsset.handle,
        storage: createGitCasPatchStorage({ encrypted: false }),
      }),
      parents: [],
    });
    await expect(forkedJournal.scanRecoveryRange('fork-writer', forgedCommit).collect())
      .rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
  });
});
