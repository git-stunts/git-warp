/**
 * #1324, F-36: the runtime host holds its owned-reference admission once, in
 * the checkpoint-tail binding. `_referenceAdmission`, which the sync and
 * checkpoint controllers and the entity inventory read, is derived from that
 * binding and cannot be set, so tail reads and the controllers cannot use
 * different policies.
 */

import { describe, expect, it } from 'vitest';
import RuntimeHost from '../../../../src/domain/RuntimeHost.ts';
import CheckpointTailAdmissionBinding from '../../../../src/domain/services/optic/CheckpointTailAdmissionBinding.ts';
import ReferenceAdmissionPolicy from '../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import type { SyncRequest, SyncResponse } from '../../../../src/domain/services/sync/SyncProtocol.ts';
import { owned } from '../../../helpers/graphReferenceFixtures.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryRuntimeHostProduct } from '../../../helpers/MemoryRuntimeHost.ts';
import { apply, node, OPEN_ADMISSION, SLOT_NAME, writer, written, type Written } from '../graph/reference/referenceAttachHarness.ts';

const ADMISSION_CLOSED = { code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' };

async function open(graphName: string, referenceAdmission?: ReferenceAdmissionPolicy): Promise<RuntimeHost> {
  const runtime = await openMemoryRuntimeHostProduct({
    persistence: new InMemoryGraphAdapter(), graphName, writerId: 'client',
    ...(referenceAdmission === undefined ? {} : { referenceAdmission }),
  });
  if (!(runtime instanceof RuntimeHost)) {
    throw new Error('expected the runtime host');
  }
  return runtime;
}

/** A peer whose response holds a seed patch and a patch with an owned attach. */
function peerWithOwnedAttach(): { processSyncRequest(request: SyncRequest): Promise<SyncResponse> } {
  const seed = written(writer('seed', WarpState.empty()).addNode('user:alice'));
  const entries: Written[] = [seed, written(writer('bob', apply(WarpState.empty(), seed)).attachReference(node('user:alice'), SLOT_NAME, owned('team/child')))];
  const response: SyncResponse = {
    type: 'sync-response',
    frontier: Object.fromEntries(entries.map((entry) => [entry.patch.writer, entry.sha])),
    patches: entries.map((entry) => ({ writerId: entry.patch.writer, sha: entry.sha, patch: entry.patch })),
  };
  return { processSyncRequest: () => Promise.resolve(response) };
}

describe('RuntimeHost reference admission holder (#1324, F-36)', () => {
  it('keeps the injected policy in the tail binding and holds no second copy', async () => {
    const runtime = await open('admission-holder-open', OPEN_ADMISSION);

    expect(CheckpointTailAdmissionBinding.of(runtime)).toBe(OPEN_ADMISSION);
    expect(runtime._referenceAdmission).toBe(OPEN_ADMISSION);
    expect(Object.hasOwn(runtime, '_referenceAdmission')).toBe(false);
  });

  it('refuses to set the host field to another policy', async () => {
    const runtime = await open('admission-holder-fixed', OPEN_ADMISSION);

    expect(Reflect.set(runtime, '_referenceAdmission', ReferenceAdmissionPolicy.CURRENT)).toBe(false);
    expect(runtime._referenceAdmission).toBe(OPEN_ADMISSION);
    expect(CheckpointTailAdmissionBinding.of(runtime)).toBe(OPEN_ADMISSION);
  });

  it('holds the closed production policy by default', async () => {
    const runtime = await open('admission-holder-closed');

    expect(CheckpointTailAdmissionBinding.of(runtime)).toBe(ReferenceAdmissionPolicy.CURRENT);
    expect(runtime._referenceAdmission).toBe(ReferenceAdmissionPolicy.CURRENT);
    expect(Object.hasOwn(runtime, '_referenceAdmission')).toBe(false);
  });

  it('gives the sync and checkpoint controllers the host itself, so they read the bound policy', async () => {
    const opened = await open('admission-holder-controllers-open', OPEN_ADMISSION);
    const closed = await open('admission-holder-controllers-closed');

    expect(opened._syncController._host).toBe(opened);
    expect(opened._checkpointController._host).toBe(opened);
    expect((await opened._syncController.syncWith(peerWithOwnedAttach())).applied).toBe(2);
    await expect(closed._syncController.syncWith(peerWithOwnedAttach())).rejects.toMatchObject(ADMISSION_CLOSED);
  });
});
