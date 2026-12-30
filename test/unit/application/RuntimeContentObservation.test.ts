import { expect, it, vi } from 'vitest';
import RuntimeActivity from '../../../src/application/RuntimeActivity.ts';
import { startContentObservation } from '../../../src/application/RuntimeContentObservation.ts';
import WarpWorldline from '../../../src/domain/WarpWorldline.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import ContentOwner from '../../../src/domain/api/ContentOwner.ts';
import { createNodeContentObserver } from '../../../src/domain/api/ContentObserverRuntime.ts';
import { createTimeline } from '../../../src/domain/api/TimelineRuntime.ts';
import { bindContentReadRuntime, captureContentReadBasis, projectContent } from '../../../src/domain/services/ContentReadRuntime.ts';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import ContentReadBasis from '../../../src/domain/services/ContentReadBasis.ts';
import ReferenceAdmissionPolicy from '../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import WarpStream from '../../../src/domain/stream/WarpStream.ts';
import { owned } from '../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written } from '../domain/graph/reference/referenceAttachHarness.ts';
import { createPatchBuilderMockPersistence, RecordingPatchJournal } from '../domain/services/PatchBuilderTestHarness.ts';

function fixture() {
  const refs = createPatchBuilderMockPersistence();
  refs.listRefs.mockResolvedValue([]);
  const journal = new RecordingPatchJournal(refs);
  const prepareStrandOptic = vi.fn<WarpWorldline['prepareStrandOptic']>();
  const runtime = new WarpWorldline({
    worldlineName: 'documents', writerId: 'alice', commitPatch: vi.fn(), createWorldline: vi.fn(),
    admitIntent: vi.fn(), createDraft: vi.fn(), loadDraftPatchEntries: vi.fn(async () => []), prepareStrandOptic,
  });
  const context = { createOpaqueId: vi.fn(async () => 'evidence:test'), reserveRecoveryNonce: () => 'nonce', bindReceipt: vi.fn() };
  const timeline = createTimeline(runtime, context);
  const activity = new RuntimeActivity();
  const observer = createNodeContentObserver({ subject: 'n' });
  const owner = new ContentOwner({ kind: 'node', subject: 'n' });
  return { runtime, context, timeline, activity, observer, owner, refs, journal, admission: OPEN_ADMISSION, prepareStrandOptic };
}

it('refuses absent and duplicate content bindings', async () => {
  const fields = fixture();
  await expect(captureContentReadBasis(fields.runtime)).rejects.toMatchObject({ code: 'E_CONTENT_READ_BINDING' });
  bindContentReadRuntime(fields.runtime, fields);
  expect(() => bindContentReadRuntime(fields.runtime, fields)).toThrow();
});

it('reports unavailable storage as an obstruction and releases observation activity', async () => {
  const fields = fixture();
  bindContentReadRuntime(fields.runtime, fields);
  const execution = await startContentObservation(fields);
  expect(await execution.receipt).toMatchObject({ status: 'obstructed', reason: 'E_CONTENT_STORAGE' });
  expect(await execution.readings[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
  const released = vi.fn(async () => undefined);
  await fields.activity.close(released);
  expect(released).toHaveBeenCalledOnce();
});

it('preserves unexpected storage failures and reports typed refusal without claiming absence', async () => {
  const fields = fixture();
  bindContentReadRuntime(fields.runtime, fields);
  const failure = new Error('backend failed');
  fields.refs.listRefs.mockRejectedValueOnce(failure);
  await expect(startContentObservation(fields)).rejects.toBe(failure);
  fields.refs.listRefs.mockRejectedValueOnce(new WarpError('bounded refusal', 'E_CONTENT_READ_LIMIT'));
  expect(await (await startContentObservation(fields)).receipt)
    .toMatchObject({ status: 'obstructed', reason: 'E_CONTENT_READ_LIMIT' });
});

it('reads content under the admission policy of the binding (#1313)', async () => {
  const added = written(writer('alice', WarpState.empty()).addNode('n'));
  const attach = written(writer('alice', apply(WarpState.empty(), added)).attachReference(node('n'), SLOT_NAME, owned('team/child')));
  const project = async (admission: ReferenceAdmissionPolicy) => {
    const fields = fixture();
    vi.spyOn(fields.journal, 'scanPatchHistory').mockImplementation(() => WarpStream.from([new PatchEntry(attach), new PatchEntry(added)]));
    bindContentReadRuntime(fields.runtime, { ...fields, admission });
    return await projectContent(fields.runtime, fields.owner, new ContentReadBasis(new Map([['alice', attach.sha]])));
  };

  await expect(project(ReferenceAdmissionPolicy.CURRENT)).rejects.toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' });
  expect(await project(OPEN_ADMISSION)).toBeNull();
});
