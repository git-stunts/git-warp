import { describe, expect, it } from 'vitest';

import type {
  ApiRuntimeContext,
  ReceiptProvenance,
} from '../../../src/domain/api/ApiRuntimeContext.ts';
import { intent } from '../../../src/domain/api/IntentBuilders.ts';
import { executeIntentWrite } from '../../../src/domain/api/WriteRuntime.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import WriterError from '../../../src/domain/errors/WriterError.ts';
import MessageCodecError from '../../../src/domain/errors/MessageCodecError.ts';
import SyncError from '../../../src/domain/errors/SyncError.ts';
import CrdtError from '../../../src/domain/errors/CrdtError.ts';
import PatchError from '../../../src/domain/errors/PatchError.ts';
import WarpStream from '../../../src/domain/stream/WarpStream.ts';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import ObservationJournal from '../../helpers/ObservationJournal.ts';
import { vi } from 'vitest';
import { encodeEdgeKey } from '../../../src/domain/services/KeyCodec.ts';
import type { PatchBuilder } from '../../../src/domain/services/PatchBuilder.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import LiveGraphReference from '../../../src/domain/graph/reference/LiveGraphReference.ts';
import WarpWorldline from '../../../src/domain/WarpWorldline.ts';
import { testDerivedIntentAdmissionReceipt } from '../../helpers/intentAdmission.ts';
import {
  createPatchBuilder,
  createPatchBuilderMockPersistence,
  createPatchJournal,
} from './services/PatchBuilderTestHarness.ts';

describe('WriteRuntime admission classification', () => {
  it('issues the substrate occurrence from the causally published entity patch', async () => {
    const { context, provenance } = createContext();
    const receipt = await executeIntentWrite({
      runtime: createRuntime(),
      context,
      intent: intent.entity.addAuto({
        namespace: 'entry',
        properties: { kind: 'capture', capturedAt: '2026-08-03T20:00:00.000Z' },
      }),
      commit: async (build) => {
        const capture = committableBuilder();
        await build(capture);
        return await capture.commitWithEvidence();
      },
    });

    const occurrence = receipt.occurrence;
    expect(occurrence).toBeDefined();
    if (occurrence === undefined) {
      throw new Error('entity write must return an occurrence');
    }
    expect(occurrence.subject).toMatch(/^entry:[0-9a-f]+$/);
    expect(occurrence.id).toMatch(/^occurrence:[0-9a-f]+$/);
    expect(occurrence.relationTo(occurrence)).toBe('same');
    expect(occurrence.compare(occurrence)).toBe(0);
    expect(provenance).toEqual([]);
  });

  it('rejects an invalid built sequence before publication begins', async () => {
    const persistence = createPatchBuilderMockPersistence();
    const journal = createPatchJournal(persistence);

    await expect(
      executeIntentWrite({
        runtime: createRuntime(),
        context: createContext().context,
        intent: intent.node.add({ subject: 'entry:requested' }),
        commit: async (build) => {
          const capture = builder({ persistence, patchJournal: journal });
          capture.addNode('entry:unrequested');
          await build(capture);
          return await capture.commitWithEvidence();
        },
      }),
    ).rejects.toMatchObject({ code: 'E_WRITE_INTENT_PUBLICATION' });

    expect(journal.requests).toHaveLength(0);
  });

  it('classifies writer CAS races as stale-basis obstructions', async () => {
    const { context, provenance } = createContext();
    const receipt = await executeIntentWrite({
      runtime: createRuntime(),
      context,
      intent: intent.node.add({ subject: 'user:alice' }),
      commit: async (build) => {
        await build(builder({ expectedParentSha: 'old-head' }));
        const error = new WriterError('writer advanced', { code: 'WRITER_CAS_CONFLICT' });
        error.expectedSha = 'old-head';
        error.actualSha = 'new-head';
        throw error;
      },
    });

    expect(receipt.outcome.kind).toBe('obstruction');
    if (receipt.outcome.kind !== 'obstruction') {
      throw new Error('writer CAS race must produce an obstruction');
    }
    expect(receipt.outcome.witness.reason).toMatchObject({
      family: 'stale-basis',
      code: 'git-warp.write.writer-frontier-advanced',
    });
    expect(receipt.outcome.witness.evaluation.sourceBasis.id).toMatch(/^evidence:/);
    expect(receipt.outcome.witness.evaluation.destinationBasis.id).toMatch(/^evidence:/);
    expect(receipt.outcome.witness.evaluation.sourceBasis).not.toEqual(
      receipt.outcome.witness.evaluation.destinationBasis
    );
    expect(receipt.outcome.residual).toMatchObject({
      kind: 'unchanged',
      frontier: receipt.outcome.witness.evaluation.destinationBasis,
    });
    expect(provenance).toEqual([]);
  });

  it('classifies an attached-data deletion as a law obstruction, not conflict', async () => {
    const state = stateWithAttachedEdge();
    const receipt = await executeIntentWrite({
      runtime: createRuntime(),
      context: createContext().context,
      intent: intent.node.remove({ subject: 'user:alice' }),
      commit: async (build) => {
        await build(
          builder({
            getCurrentState: () => state,
            onDeleteWithData: 'reject',
          })
        );
        throw new Error('unreachable publication');
      },
    });

    expect(receipt.outcome.kind).toBe('obstruction');
    if (receipt.outcome.kind !== 'obstruction') {
      throw new Error('attached-data deletion must produce an obstruction');
    }
    expect(receipt.outcome.witness.reason).toMatchObject({
      family: 'law-violation',
      code: 'git-warp.write.delete-with-attached-data',
    });
    expect(receipt.outcome.witness.retry.disposition).toBe('after-change');
  });

  it('classifies a missing write target as a law obstruction, not rejection', async () => {
    const receipt = await executeIntentWrite({
      runtime: createRuntime(),
      context: createContext().context,
      intent: intent.node.remove({ subject: 'user:alice' }),
      commit: async (build) => {
        await build(builder({ getCurrentState: () => WarpState.empty() }));
        throw new Error('unreachable publication');
      },
    });

    expect(receipt.outcome.kind).toBe('obstruction');
    if (receipt.outcome.kind !== 'obstruction') {
      throw new Error('missing write target must produce an obstruction');
    }
    expect(receipt.outcome.witness.reason).toMatchObject({
      family: 'law-violation',
      code: 'git-warp.write.entity-not-found',
    });
  });

  it('reads graph-reference owners as write targets, and obstructs an attach on an unobserved owner (#819)', async () => {
    const reference = LiveGraphReference.of({ graph: 'team/live' });
    const cases: ReadonlyArray<{ readonly request: ReturnType<typeof intent.node.attachReference>; readonly targets: readonly string[] }> = [
      { request: intent.node.attachReference({ subject: 'user:alice', slot: 'child', reference }), targets: ['user:alice'] },
      { request: intent.edge.attachReference({ from: 'user:alice', to: 'user:bob', label: 'follows', slot: 'child', reference }), targets: ['user:alice', 'user:bob'] },
    ];
    for (const { request, targets } of cases) {
      const patch = builder({ getCurrentState: () => WarpState.empty() });
      const prepare = vi.spyOn(patch, 'prepareWriteBasis');
      const receipt = await executeIntentWrite({
        runtime: createRuntime(), context: createContext().context, intent: request,
        commit: async (build) => { await build(patch); throw new Error('unreachable publication'); },
      });
      expect(prepare).toHaveBeenCalledWith(targets);
      expect(receipt.outcome.kind).toBe('obstruction');
      if (receipt.outcome.kind !== 'obstruction') { throw new Error('an unobserved owner must produce an obstruction'); }
      expect(receipt.outcome.witness.reason).toMatchObject({ family: 'law-violation', code: 'git-warp.write.entity-not-found' });
    }
  });

  it('keeps operational failures outside the causal outcome union', async () => {
    await expect(
      executeIntentWrite({
        runtime: createRuntime(),
        context: createContext().context,
        intent: intent.node.add({ subject: 'user:alice' }),
        commit: async (build) => {
          await build(builder());
          throw new Error('storage unavailable');
        },
      })
    ).rejects.toThrow('storage unavailable');
  });

  it('rejects a publication basis owned by another writer', async () => {
    await expect(
      executeIntentWrite({
        runtime: createRuntime(),
        context: createContext().context,
        intent: intent.node.add({ subject: 'user:alice' }),
        commit: async (build) => {
          await build(builder({ writerId: 'agent-2' }));
          throw new Error('unreachable publication');
        },
      })
    ).rejects.toMatchObject({
      code: 'E_WRITE_ADMISSION_BASIS',
    });
  });
});

function builder(overrides: Parameters<typeof createPatchBuilder>[0] = {}): PatchBuilder {
  return createPatchBuilder({
    graphName: 'events',
    writerId: 'agent-1',
    evaluationCoordinateRef: 'warp:test-coordinate:events',
    ...overrides,
  });
}

function committableBuilder(): PatchBuilder {
  const persistence = createPatchBuilderMockPersistence();
  return builder({ persistence, patchJournal: createPatchJournal(persistence) });
}

function stateWithAttachedEdge(): WarpState {
  const state = WarpState.empty();
  state.nodeAlive.add('user:alice', Dot.create('agent-1', 1));
  state.nodeAlive.add('team:ops', Dot.create('agent-1', 2));
  state.edgeAlive.add(
    encodeEdgeKey('user:alice', 'team:ops', 'memberOf'),
    Dot.create('agent-1', 3)
  );
  return state;
}

function createRuntime(): WarpWorldline {
  return new WarpWorldline({
    worldlineName: 'events',
    writerId: 'agent-1',
    commitPatch: async () => {
      throw new Error('unused commit');
    },
    createWorldline: () => {
      throw new Error('unused worldline');
    },
    admitIntent: async (descriptor) => testDerivedIntentAdmissionReceipt(descriptor.intentId),
  });
}

function createContext(): {
  readonly context: ApiRuntimeContext;
  readonly provenance: ReceiptProvenance[];
} {
  const provenance: ReceiptProvenance[] = [];
  return {
    context: {
      createOpaqueId: async (namespace, parts) => `${namespace}:${parts.join(':')}`,
      reserveRecoveryNonce: () => 'write-runtime:1',
      bindReceipt: (_receipt, receiptProvenance) => provenance.push(receiptProvenance),
    },
    provenance,
  };
}

it.each([
  new MessageCodecError('malformed trailer'),
  new SyncError('wrong identity', { code: 'E_SYNC_PATCH_HISTORY' }),
  new CrdtError('invalid context'),
  new PatchError('invalid metadata', { code: 'E_PATCH_LAMPORT' }),
])('returns typed malformed-observation refusal without publication: %s', async error => {
  const persistence = createPatchBuilderMockPersistence();
  persistence.listRefs.mockResolvedValue(['refs/warp/events/writers/other']);
  persistence.readRef.mockResolvedValue('other-tip');
  const journal = createPatchJournal(persistence);
  vi.spyOn(journal, 'scanPatchHistory').mockImplementation(() => WarpStream.from((async function* (): AsyncGenerator<PatchEntry> {
    yield await Promise.reject<PatchEntry>(error);
  })()));
  const receipt = await executeIntentWrite({
    runtime: createRuntime(), context: createContext().context, intent: intent.node.add({ subject: 'new' }),
    commit: async build => {
      const patch = builder({ persistence, patchJournal: journal });
      await build(patch);
      return await patch.commitWithEvidence();
    },
  });
  expect(receipt.outcome.kind).toBe('obstruction');
  expect(journal.requests).toHaveLength(0);
  expect(persistence.compareAndSwapRef).not.toHaveBeenCalled();
});

it('refuses an unsafe observed clock with no ref change', async () => {
  const persistence = createPatchBuilderMockPersistence();
  persistence.listRefs.mockResolvedValue(['refs/warp/events/writers/other']);
  persistence.readRef.mockResolvedValue('other-tip');
  const journal = new ObservationJournal(new Map([['other-tip', new PatchEntry({
    sha: 'other-tip', patch: new Patch({ writer: 'other', lamport: Number.MAX_SAFE_INTEGER,
      context: {}, ops: [] }),
  })]]));
  const receipt = await executeIntentWrite({
    runtime: createRuntime(), context: createContext().context, intent: intent.node.add({ subject: 'new' }),
    commit: async build => {
      const patch = builder({ persistence, patchJournal: journal });
      await build(patch);
      return await patch.commitWithEvidence();
    },
  });
  expect(receipt.outcome.kind).toBe('obstruction');
  expect(persistence.compareAndSwapRef).not.toHaveBeenCalled();
});

it('refuses clock exhaustion before journal publication with a typed outcome', async () => {
  const persistence = createPatchBuilderMockPersistence();
  persistence.listRefs.mockResolvedValue(['refs/warp/events/writers/other']);
  persistence.readRef.mockImplementation(async ref => ref.endsWith('/other') ? 'other-tip' : null);
  const journal = createPatchJournal(persistence);
  vi.spyOn(journal, 'scanPatchHistory').mockImplementation(() => WarpStream.from([new PatchEntry({
    sha: 'other-tip', patch: new Patch({ writer: 'other', lamport: Number.MAX_SAFE_INTEGER - 1,
      context: {}, ops: [] }),
  })]));
  const receipt = await executeIntentWrite({
    runtime: createRuntime(), context: createContext().context, intent: intent.node.add({ subject: 'new' }),
    commit: async build => {
      const patch = builder({ persistence, patchJournal: journal });
      await build(patch);
      return await patch.commitWithEvidence();
    },
  });
  expect(receipt.outcome.kind).toBe('obstruction');
  expect(journal.requests).toHaveLength(0);
  expect(persistence.compareAndSwapRef).not.toHaveBeenCalled();
});
