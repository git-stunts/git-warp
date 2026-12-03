import { expect, it } from 'vitest';
import {
  GitStorage,
  LiveGraphReference,
  OwnedGraphReference,
  Warp,
  WarpAccessPort,
  WarpAddress,
  WarpWriteGrant,
} from '../../../index.ts';
import type { WarpWriteRequest } from '../../../index.ts';
import { intent } from '../../../advanced.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import AttachmentKey from '../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../src/domain/graph/NodeRecord.ts';
import LiveSlotOccupant from '../../../src/domain/graph/reference/LiveSlotOccupant.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { reducePatches } from '../../../src/domain/services/JoinReducer.ts';
import { writeThroughWarp } from '../../helpers/WarpSeed.ts';
import { createTestRepo } from '../api/helpers/setup.ts';

const GRAPH = 'events';
const SLOT = 'child';
const BUDGET = { records: 4096, bytes: 16 * 1024 * 1024, work: 1_000_000 };

class GrantAll extends WarpAccessPort {
  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({ authority: `test:${request.writer}`, budget: BUDGET }));
  }
}

/** The state that a freshly opened runtime reduces from the persisted patches of the named writers. */
async function reopened(repository: Awaited<ReturnType<typeof createTestRepo>>, writers: readonly string[]): Promise<WarpState> {
  const graph = await repository.openGraph(GRAPH, 'reader');
  const entries: Array<Awaited<ReturnType<typeof graph.getWriterPatches>>[number]> = [];
  for (const writer of writers) {
    entries.push(...await graph.getWriterPatches(writer));
  }
  return reducePatches(entries, WarpState.empty());
}

function liveTarget(state: WarpState, owner: NodeRecord | EdgeRecord): string {
  const reading = state.references.slot(owner, new AttachmentKey(SLOT));
  return reading instanceof LiveSlotOccupant ? reading.reference.graph.toString() : reading.constructor.name;
}

it('publishes a live graph reference through the public Warp, then reads the slot after reopen (#819)', async () => {
  const repository = await createTestRepo('graph-reference-live');
  try {
    await writeThroughWarp(repository.tempDir, GRAPH, 'alice', [
      Intent.addNode({ subject: 'user:alice' }), Intent.addNode({ subject: 'user:bob' }),
      Intent.addEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' }),
    ]);
    const first = await writeThroughWarp(repository.tempDir, GRAPH, 'bob',
      intent.node.attachReference({ subject: 'user:alice', slot: SLOT, reference: LiveGraphReference.of({ graph: 'team/live' }) }));
    expect(first.outcome.kind).toBe('derived');
    await writeThroughWarp(repository.tempDir, GRAPH, 'carol', intent.edge.attachReference({
      from: 'user:alice', to: 'user:bob', label: 'follows', slot: SLOT,
      reference: LiveGraphReference.of({ graph: 'team/mirror', repository: 'https://example.invalid/mirror.git' }),
    }));
    // A later write on a reopened Warp reads the cone records that the earlier writes folded.
    await writeThroughWarp(repository.tempDir, GRAPH, 'dave',
      intent.node.attachReference({ subject: 'user:alice', slot: SLOT, reference: LiveGraphReference.of({ graph: 'team/newer' }) }));
    const state = await reopened(repository, ['alice', 'bob', 'carol', 'dave']);
    expect(liveTarget(state, NodeRecord.fromLegacyNodeId('user:alice'))).toBe('team/newer');
    expect(liveTarget(state, EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' }))).toBe('team/mirror');
  } finally {
    await repository.cleanup();
  }
});

it('refuses an owned graph reference on the public Warp while owned admission is closed, and publishes nothing (#819)', async () => {
  const repository = await createTestRepo('graph-reference-owned-closed');
  try {
    await writeThroughWarp(repository.tempDir, GRAPH, 'alice', Intent.addNode({ subject: 'user:alice' }));
    const warp = await Warp.open(WarpAddress.of(GitStorage.at(repository.tempDir), GRAPH), new GrantAll());
    try {
      const reference = OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) });
      await expect(warp.as('bob').execute(intent.node.attachReference({ subject: 'user:alice', slot: SLOT, reference })))
        .rejects.toMatchObject({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', kind: 'admission-closed' });
    } finally {
      await warp.close();
    }
    const graph = await repository.openGraph(GRAPH, 'reader');
    expect(await graph.getWriterPatches('bob')).toEqual([]);
  } finally {
    await repository.cleanup();
  }
});
