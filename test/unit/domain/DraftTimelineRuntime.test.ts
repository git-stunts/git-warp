import { describe, expect, it } from 'vitest';

import WarpWorldline, {
  WarpDraftPatchEntry,
  type WarpWorldlinePatchBuild,
} from '../../../src/domain/WarpWorldline.ts';
import AssetHandle from '../../../src/domain/storage/AssetHandle.ts';
import BundleHandle from '../../../src/domain/storage/BundleHandle.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import type {
  ApiRuntimeContext,
  ReceiptProvenance,
} from '../../../src/domain/api/ApiRuntimeContext.ts';
import {
  createDraftTimeline,
  joinDraftTimeline,
  previewDraftJoin,
} from '../../../src/domain/api/DraftTimelineRuntime.ts';
import { intent } from '../../../src/domain/api/IntentBuilders.ts';
import { CANONICAL_INTENT_SCHEMA } from '../../../src/domain/api/UnsetMarker.ts';
import type { PatchCommitResult } from '../../../src/domain/types/PatchCommitResult.ts';
import { testDerivedIntentAdmissionReceipt } from '../../helpers/intentAdmission.ts';
import { testRetentionWitness } from '../../helpers/storageRetention.ts';
import { createPatchBuilder } from './services/PatchBuilderTestHarness.ts';

type RuntimeOptions = {
  readonly commitPatch?: (build: WarpWorldlinePatchBuild) => Promise<string>;
  readonly patchDraft?: (name: string, build: WarpWorldlinePatchBuild) => Promise<string>;
  readonly previewDraftJoin?: (name: string) => Promise<readonly string[]>;
};

type RuntimeContextOptions = {
  readonly createOpaqueId?: ApiRuntimeContext['createOpaqueId'];
};

function createRuntimeContext(options: RuntimeContextOptions = {}): {
  readonly context: ApiRuntimeContext;
  readonly provenance: ReceiptProvenance[];
} {
  const provenance: ReceiptProvenance[] = [];
  let recoverySequence = 0;
  return {
    context: {
      createOpaqueId:
        options.createOpaqueId ?? (async (namespace, payload) => `${namespace}:${payload.length}`),
      reserveRecoveryNonce: () => `test-runtime:${(recoverySequence += 1)}`,
      bindReceipt: (_receipt, record) => provenance.push(record),
    },
    provenance,
  };
}

function createRuntime(options: RuntimeOptions = {}): WarpWorldline {
  const commitPatch = options.commitPatch ?? (async () => 'commit-1');
  const patchDraft = options.patchDraft ?? (async (name) => `${name}-draft-patch`);
  let liveHead: string | null = null;
  const draftHeads = new Map<string, string>();
  const draftEntries = new Map<string, PatchCommitResult[]>();
  const commitLive = async (build: WarpWorldlinePatchBuild): Promise<PatchCommitResult> => {
    const builder = createPatchBuilder({
      graphName: 'events',
      writerId: 'agent-1',
      expectedParentSha: liveHead,
      evaluationCoordinateRef: `warp:test-coordinate:live:${liveHead ?? 'empty'}`,
    });
    await build(builder);
    const sha = await commitPatch(build);
    liveHead = sha;
    return testPatchPublication(sha, builder.build());
  };
  const commitDraft = async (
    name: string,
    build: WarpWorldlinePatchBuild
  ): Promise<PatchCommitResult> => {
    const expectedHead = draftHeads.get(name) ?? null;
    const builder = createPatchBuilder({
      graphName: 'events',
      writerId: name,
      admissionParticipantId: 'agent-1',
      expectedParentSha: expectedHead,
      evaluationCoordinateRef: `warp:test-coordinate:${name}:${expectedHead ?? 'empty'}`,
    });
    await build(builder);
    const sha = await patchDraft(name, build);
    draftHeads.set(name, sha);
    const publication = testPatchPublication(sha, builder.build());
    const entries = draftEntries.get(name) ?? [];
    entries.push(publication);
    draftEntries.set(name, entries);
    return publication;
  };
  return new WarpWorldline({
    worldlineName: 'events',
    writerId: 'agent-1',
    commitPatch: async (build) => (await commitLive(build)).sha,
    commitPatchWithEvidence: commitLive,
    createDraft: async () => undefined,
    loadDraftPatchEntries: async (name) =>
      (draftEntries.get(name) ?? []).map(({ patch, sha }) => ({ patch, sha })),
    createWorldline: () => {
      throw new Error('ProjectionHandle is not used by DraftTimelineRuntime tests');
    },
    patchDraft: async (name, build) => (await commitDraft(name, build)).sha,
    patchDraftWithEvidence: commitDraft,
    previewDraftJoin: options.previewDraftJoin ?? (async (name) => [`${name}-preview-patch`]),
    admitIntent: async (descriptor) => testDerivedIntentAdmissionReceipt(descriptor.intentId),
  });
}

function testPatchPublication(sha: string, patch: Patch): PatchCommitResult {
  const retention = testRetentionWitness(sha);
  return Object.freeze({
    sha,
    bundleHandle: new BundleHandle(`test-bundle:${sha}`),
    stagedPatch: Object.freeze({
      handle: new AssetHandle(`test-asset:${sha}`),
      size: 0,
      observedAt: retention.observedAt,
      retention: Object.freeze({
        reachability: 'unanchored',
        protection: 'not-established',
      }),
    }),
    retention,
    patch,
  });
}

describe('DraftTimelineRuntime', () => {
  it('hydrates immutable validated draft patch entries', async () => {
    const worldline = createRuntime();
    await worldline.patchDraft('review', (patch) => {
      patch.addNode('user:alice');
    });

    const entries = await worldline.loadDraftPatchEntries('review');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toBeInstanceOf(WarpDraftPatchEntry);
    expect(Object.isFrozen(entries[0])).toBe(true);
    expect(() => new WarpDraftPatchEntry({
      patch: entries[0]!.patch,
      sha: '',
    })).toThrowError(expect.objectContaining({
      code: 'E_WARP_WORLDLINE_DRAFT_PATCH',
    }));
  });

  it('rejects concurrent joins without double-committing draft intents', async () => {
    let commitAttempts = 0;
    let releaseFirstCommit = (): void => undefined;
    let markFirstCommitStarted = (): void => undefined;
    const firstCommitStarted = new Promise<void>((resolve) => {
      markFirstCommitStarted = resolve;
    });
    const firstCommitRelease = new Promise<void>((resolve) => {
      releaseFirstCommit = resolve;
    });
    const runtime = createRuntime({
      commitPatch: async () => {
        commitAttempts += 1;
        if (commitAttempts === 1) {
          markFirstCommitStarted();
          await firstCommitRelease;
        }
        return `join-patch-${commitAttempts}`;
      },
    });
    const { context } = createRuntimeContext();
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'try-admin-role',
    });

    await draft.write(intent.node.add({ subject: 'user:alice' }));
    const firstJoin = joinDraftTimeline(runtime, draft, { policy: 'deterministic' });
    const secondJoinPending = joinDraftTimeline(runtime, draft, { policy: 'deterministic' });
    await firstCommitStarted;
    const secondJoin = await secondJoinPending;
    releaseFirstCommit();
    const firstResult = await firstJoin;

    expect(firstResult.receipt.outcome).toBe('accepted');
    expect(secondJoin.receipt.outcome).toBe('rejected');
    expect(secondJoin.receipt.reason).toBe('Draft join is already in progress');
    expect(commitAttempts).toBe(1);
  });

  it('returns a derived draft-write receipt when canonical evidence hashing fails', async () => {
    let draftCommitted = false;
    let draftCommits = 0;
    const runtime = createRuntime({
      patchDraft: async () => {
        draftCommits += 1;
        draftCommitted = true;
        return 'committed-draft-patch';
      },
    });
    const { context, provenance } = createRuntimeContext({
      createOpaqueId: async (namespace, parts) => {
        if (draftCommitted && parts[0] !== 'recovery') {
          throw new Error('canonical evidence hashing failed after commit');
        }
        return `${namespace}:opaque-${parts.length}`;
      },
    });
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'try-admin-role',
    });

    const receipt = await draft.write(intent.node.add({ subject: 'user:alice' }));

    expect(receipt.outcome.kind).toBe('derived');
    if (receipt.outcome.kind !== 'derived') {
      throw new Error('published draft write must remain derived');
    }
    expect(receipt.evidence?.support).toEqual([]);
    expect(
      receipt.outcome.witness.evaluation.sourceBasis.id.startsWith(
        `${receipt.evidence.basis.id}/admission/`
      )
    ).toBe(true);
    expect(draftCommits).toBe(1);
    expect(provenance).toEqual([]);
  });

  it('returns an accepted join receipt when canonical evidence hashing fails after commit', async () => {
    let joinCommitted = false;
    const runtime = createRuntime({
      commitPatch: async () => {
        joinCommitted = true;
        return 'committed-join-patch';
      },
    });
    const { context, provenance } = createRuntimeContext({
      createOpaqueId: async (namespace, parts) => {
        if (joinCommitted && parts[0] !== 'recovery') {
          throw new Error('canonical join evidence hashing failed after commit');
        }
        return `${namespace}:opaque-${parts.length}`;
      },
    });
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'try-admin-role',
    });
    await draft.write(intent.node.add({ subject: 'user:alice' }));

    const result = await joinDraftTimeline(runtime, draft, { policy: 'deterministic' });

    expect(result.receipt.outcome).toBe('accepted');
    expect(result.receipt.evidence?.support).toEqual([]);
    expect(provenance).toEqual([]);
  });

  it('keeps preview object identities behind opaque evidence handles', async () => {
    const runtime = createRuntime({
      previewDraftJoin: async () => ['materialized-preview-patch'],
    });
    const { context, provenance } = createRuntimeContext();
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'try-admin-role',
    });

    await draft.write(intent.node.add({ subject: 'user:alice' }));
    const preview = await previewDraftJoin(runtime, draft, { policy: 'deterministic' });

    expect(preview.receipt.outcome).toBe('accepted');
    expect(preview.receipt.evidence?.support).toHaveLength(1);
    expect('patchShas' in preview.receipt).toBe(false);
    expect(provenance).toEqual([]);
  });

  it('does not replay committed draft intents after a partial join failure', async () => {
    let commitAttempts = 0;
    const runtime = createRuntime({
      commitPatch: async () => {
        commitAttempts += 1;
        if (commitAttempts === 2) {
          throw new Error('deterministic commit failure');
        }
        return `join-patch-${commitAttempts}`;
      },
    });
    const { context, provenance } = createRuntimeContext();
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'try-admin-role',
    });

    await draft.write(intent.node.add({ subject: 'user:alice' }));
    await draft.write(intent.node.add({ subject: 'team:ops' }));

    const failedJoin = await joinDraftTimeline(runtime, draft, { policy: 'deterministic' });
    const retryJoin = await joinDraftTimeline(runtime, draft, { policy: 'deterministic' });

    expect(failedJoin.receipt.outcome).toBe('rejected');
    expect(failedJoin.receipt.evidence?.support).toHaveLength(1);
    expect(failedJoin.receipt.reason).toBe('Draft join failed while committing intents');
    expect(retryJoin.receipt.outcome).toBe('rejected');
    expect(retryJoin.receipt.evidence?.support).toHaveLength(1);
    expect(retryJoin.receipt.reason).toBe('Draft join already has a failed commit attempt');
    expect(commitAttempts).toBe(2);
    expect(provenance).toEqual([]);
  });

  it('admits a single plain canonical IntentDescriptor on DraftTimeline.write (#1451, F-6)', async () => {
    const runtime = createRuntime();
    const { context } = createRuntimeContext();
    const draft = await createDraftTimeline({
      runtime,
      context,
      timelineName: 'events',
      draftName: 'canonical-draft',
    });

    const linked = await draft.write({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'edge.link',
      from: 'task:draft',
      label: 'rel',
      to: 'task:other',
    });
    expect(linked.outcome.kind).toBe('derived');

    // Canonical node.create and edge.unlink also pass DraftTimeline.write's guard into WriteRuntime
    const created = await draft.write({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:draft',
      props: { title: 'Draft task' },
    });
    expect(created.outcome.kind).toBe('obstruction');

    const unlinked = await draft.write({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'edge.unlink',
      from: 'task:draft',
      label: 'rel',
      to: 'task:other',
    });
    expect(unlinked.outcome.kind).toBe('obstruction');

    await expect(draft.write({ kind: 'node.add', subject: 'x' })).rejects.toMatchObject({
      code: 'E_DRAFT_WRITE_INTENT',
    });
  });
});
