import { expect, it, vi } from 'vitest';
import BoundedNodeRemovalBasis, { MAX_REMOVAL_BASIS_OPERATIONS, MAX_REMOVAL_BASIS_PATCHES, MAX_REMOVAL_BASIS_WRITERS, MAX_REMOVAL_BASIS_MEMBERS, MAX_REMOVAL_BASIS_TEXT_UNITS } from '../../../../src/domain/services/BoundedNodeRemovalBasis.ts';
import { PatchBuilder } from '../../../../src/domain/services/PatchBuilder.ts';
import NodeRemovalObservation from '../../../../src/domain/services/NodeRemovalObservation.ts';
import { readPatchBuilderCausalBasis } from '../../../../src/domain/services/admission/PatchBuilderCausalBasis.ts';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import DotMint from '../../../../src/domain/crdt/DotMint.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import PropSet from '../../../../src/domain/types/ops/PropSet.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../../src/domain/types/ops/PropertyClear.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import PatchEntry from '../../../../src/domain/artifacts/PatchEntry.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import nullLogger from '../../../../src/domain/utils/nullLogger.ts';
import WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { createPatchBuilderMockPersistence, RecordingPatchJournal } from './PatchBuilderTestHarness.ts';
import NodeRecord from '../../../../src/domain/graph/NodeRecord.ts';
import ReferenceOwnershipError from '../../../../src/domain/errors/ReferenceOwnershipError.ts';
import ReferenceAttach from '../../../../src/domain/types/ops/ReferenceAttach.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import EdgeRecord from '../../../../src/domain/graph/EdgeRecord.ts';
import { OPEN_GATE, seeded, SLOT_NAME, writer } from '../graph/reference/referenceAttachHarness.ts';

const SHA = 'a'.repeat(40);
function entry(ops: readonly PatchOp[], lamport = 3): PatchEntry {
  return new PatchEntry({ sha: SHA, patch: new Patch({ schema: 2, writer: 'alice', lamport, context: { alice: 4 }, ops }) });
}
function fixture(entries: readonly PatchEntry[]) {
  const refs = createPatchBuilderMockPersistence();
  refs.listRefs.mockResolvedValue(['refs/warp/events/writers/alice']);
  refs.readRef.mockResolvedValue(SHA);
  const journal = new RecordingPatchJournal(refs);
  vi.spyOn(journal, 'scanPatchHistory').mockImplementation(() => WarpStream.from(entries));
  return { refs, journal, graphName: 'events', writerId: 'bob', expectedParentSha: null, targets: new Set(['n']) };
}
function builder(fields: ReturnType<typeof fixture>, overrides: Partial<ConstructorParameters<typeof PatchBuilder>[0]> = {}) {
  return new PatchBuilder({ persistence: fields.refs, patchJournal: fields.journal, graphName: 'events',
    writerId: 'bob', lamport: 1, versionVector: VersionVector.empty(), dotMint: DotMint.after(overrides.writerId ?? 'bob', 0), getCurrentState: () => null, ...overrides });
}

it('observes all live additions, respects removals, and captures incident edges without payload values', async () => {
  const fields = fixture([entry([
    new NodeAdd('n', new Dot('alice', 1)), new NodeAdd('unrelated', new Dot('alice', 2)),
    new NodeRemove('n', ['alice:1']), new NodeAdd('n', new Dot('alice', 3)),
    new EdgeAdd({ from: 'n', to: 'm', label: 'live', dot: new Dot('alice', 4) }),
    new EdgeAdd({ from: 'm', to: 'n', label: 'dead', dot: new Dot('alice', 5) }),
    new EdgeRemove({ from: 'm', to: 'n', label: 'dead', observedDots: ['alice:5'] }),
    new EdgeAdd({ from: 'x', to: 'y', label: 'other', dot: new Dot('alice', 6) }),
    new PropSet('n', 'k', 'payload'), new NodePropSet('n', 'j', 'another'), new PropSet('other', 'k', 'irrelevant'),
  ])]);
  const basis = await BoundedNodeRemovalBasis.capture(fields);
  expect(basis.containsNode('n')).toBe(true);
  expect(basis.containsNode('outside')).toBe(false);
  expect(basis.containsEdge('n', 'm', 'live')).toBe(true);
  expect(basis.containsEdge('m', 'n', 'dead')).toBe(false);
  expect(basis.containsEdge('x', 'y', 'other')).toBe(false);
  expect(basis.nodeDots('n')).toEqual(['alice:3']);
  expect(basis.nodeDots('outside')).toEqual([]);
  expect(basis.edgeDots('n', 'm', 'live')).toEqual(['alice:4']);
  expect(basis.edgeDots('m', 'n', 'dead')).toEqual([]);
  const observation = basis.node('n');
  expect(observation.operations('cascade', nullLogger)).toMatchObject([
    { type: 'EdgeRemove', observedDots: ['alice:4'] }, { type: 'NodeRemove', observedDots: ['alice:3'] },
  ]);
  expect(() => observation.operations('reject', nullLogger)).toThrow(expect.objectContaining({ code: 'E_PATCH_DELETE_WITH_DATA' }));
  expect(observation.operations('warn', nullLogger)).toHaveLength(1);
  expect(basis.context().get('alice')).toBe(6);
  expect(basis.lamport).toBe(3);
  expect(() => basis.node('outside')).toThrow();
});

it('binds the captured coordinate, causal context and Lamport before lowering a removal', async () => {
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1))])]);
  const patch = builder(fields);
  await patch.prepareWriteBasis(['n']);
  patch.removeNode('n');
  expect(patch.build()).toMatchObject({ lamport: 4, context: { alice: 4 }, reads: ['n'] });
  expect(readPatchBuilderCausalBasis(patch).evaluationCoordinateRef).toContain(SHA);
  expect(patch.build().ops).toMatchObject([{ type: 'NodeRemove', observedDots: ['alice:1'] }]);
});

it('does not fabricate a membership observation for an absent target', async () => {
  const fields = fixture([entry([new NodeAdd('other', new Dot('alice', 1))])]);
  const patch = builder(fields);
  await patch.prepareWriteBasis(['n']);
  expect(() => patch.removeNode('n')).toThrow(expect.objectContaining({ code: 'E_PATCH_ENTITY_NOT_FOUND' }));
  expect(patch.ops).toHaveLength(0);
});

it('restores a reopened writer counter from its persisted parent', async () => {
  const fields = fixture([entry([])]);
  const patch = builder(fields, { writerId: 'alice', expectedParentSha: SHA });
  await patch.prepareWriteBasis([]);
  patch.addNode('new');
  expect(patch.build().ops).toMatchObject([{ dot: { writerId: 'alice', counter: 5 } }]);
});

it('refuses missing parent evidence and preparations after lowering', async () => {
  const fields = fixture([]);
  await expect(builder(fields, { expectedParentSha: SHA }).prepareWriteBasis([])).rejects.toThrow();
  const patch = builder(fields);
  patch.addNode('n');
  await expect(patch.prepareWriteBasis(['n'])).rejects.toThrow();
  await expect(builder(fields, { targetRefPath: 'refs/warp/events/strands/s' }).prepareWriteBasis(['n'])).rejects.toThrow();
});

it.each(['writers', 'patches', 'operations'])('refuses an oversized %s observation', async (bound) => {
  const fields = fixture(bound === 'patches'
    ? Array.from({ length: MAX_REMOVAL_BASIS_PATCHES + 1 }, () => entry([]))
    : [entry(Array.from({ length: bound === 'operations' ? MAX_REMOVAL_BASIS_OPERATIONS + 1 : 1 }, () => new NodeAdd('n', new Dot('alice', 1))))]);
  if (bound === 'writers') fields.refs.listRefs.mockResolvedValue(Array.from({ length: MAX_REMOVAL_BASIS_WRITERS + 1 }, (_, i) => `refs/warp/events/writers/w${i}`));
  const patch = builder(fields);
  await expect(patch.prepareWriteBasis(['n'])).rejects.toThrow(expect.objectContaining({ code: 'E_PATCH_NO_STATE' }));
  expect(patch.ops).toHaveLength(0);
});

it('rejects invalid removal observations', () => {
  expect(() => new NodeRemovalObservation(new NodeRemove('n', []), [], -1)).toThrow();
  expect(() => new NodeRemovalObservation(new NodeRemove('n', []), [new EdgeRemove({ from: 'a', to: 'b', label: 'x', observedDots: [] })], 0)).toThrow();
});

it('reports edge-only attached data and leaves incident membership intact for a warning', () => {
  const removal = new NodeRemove('n', ['alice:1']);
  const edge = new EdgeRemove({ from: 'n', to: 'm', label: 'rel', observedDots: ['alice:2'] });
  const observation = new NodeRemovalObservation(removal, [edge], 0);
  expect(() => observation.operations('reject', nullLogger)).toThrow('attached data (1 edge(s))');
  expect(observation.operations('warn', nullLogger)).toEqual([removal]);
  expect(observation.operations('cascade', nullLogger)).toEqual([edge, removal]);
});

it('keeps an addition outside the captured frontier concurrent with the removal', async () => {
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1))])]);
  const patch = builder(fields);
  await patch.prepareWriteBasis(['n']);
  // A foreign writer now publishes another addition; the captured observation is immutable.
  fields.refs.listRefs.mockResolvedValue(['refs/warp/events/writers/alice', 'refs/warp/events/writers/carol']);
  patch.removeNode('n');
  expect(patch.build().ops).toMatchObject([{ type: 'NodeRemove', observedDots: ['alice:1'] }]);
});

it('bounds removal-dot payloads and retained text independently of operation count', async () => {
  for (const op of [
    new NodeRemove('n', Array.from({ length: MAX_REMOVAL_BASIS_MEMBERS + 1 }, (_, i) => `alice:${i + 1}`)),
    new PropSet('n', 'x'.repeat(MAX_REMOVAL_BASIS_TEXT_UNITS + 1), 'ignored-value'),
  ]) {
    await expect(BoundedNodeRemovalBasis.capture(fixture([entry([op])]))).rejects.toThrow();
  }
});

it('uses its own immutable parent and observes reverse incident edges', async () => {
  const fields = fixture([new PatchEntry({ sha: SHA, patch: new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [
    new NodeAdd('n', new Dot('alice', 1)), new EdgeAdd({ from: 'm', to: 'n', label: 'in', dot: new Dot('alice', 2) }),
  ] }) })]);
  const basis = await BoundedNodeRemovalBasis.capture({ ...fields, writerId: 'alice', expectedParentSha: SHA });
  expect(basis.node('n').operations('cascade', nullLogger)).toMatchObject([
    { type: 'EdgeRemove', from: 'm', to: 'n' }, { type: 'NodeRemove', observedDots: ['alice:1'] },
  ]);
  fields.refs.readRef.mockResolvedValue(null);
  const empty = await BoundedNodeRemovalBasis.capture(fields);
  expect(() => empty.node('n').operations('warn', nullLogger)).toThrow();
});

it('refuses mutation during asynchronous membership capture', async () => {
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1))])]);
  const patch = builder(fields);
  fields.refs.listRefs.mockImplementation(async () => {
    patch.addNode('racing');
    return ['refs/warp/events/writers/alice'];
  });
  await expect(patch.prepareWriteBasis(['n'])).rejects.toThrow();
});

it('keeps effect publication and content access on the builder unchanged', () => {
  const patch = builder(fixture([]));
  expect(patch.emitEffect('log')).toContain('effect:');
  expect(patch.emitEffect('log', { message: 'x' }, { effectId: 'effect:explicit' })).toBe('effect:explicit');
  expect(patch.contentAssets).toEqual([]);
  // @ts-expect-error malformed origin at the runtime boundary
  expect(() => patch.addRetainedEntity('bad', {}, null)).toThrow();
  patch.ops.push(new PropSet('effect:explicit', 'raw', 'legacy'));
  expect(patch.build().ops.at(-1)).toBeInstanceOf(PropSet);
});

it('keeps cached membership and durable observation at the selected frontier', async () => {
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1))])]);
  fields.refs.readRef.mockResolvedValue('later-tip');
  const state = WarpState.empty();
  state.nodeAlive.add('n', new Dot('alice', 1));
  const snapshotFrontier = new Map([['alice', SHA]]);
  const patch = builder(fields, {
    getCurrentState: () => state, getSnapshotFrontier: () => snapshotFrontier,
    versionVector: VersionVector.from({ alice: 4 }),
  });
  await patch.prepareWriteBasis(['n']);
  snapshotFrontier.set('alice', 'mutated-by-caller');
  patch.removeNode('n');
  expect(patch.build().observedFrontier?.frontier()).toEqual(new Map([['alice', SHA]]));
  expect(readPatchBuilderCausalBasis(patch).evaluationCoordinateRef).toContain(SHA);
  expect(readPatchBuilderCausalBasis(patch).evaluationCoordinateRef).not.toContain('later-tip');
  expect(patch.build().ops).toMatchObject([{ type: 'NodeRemove', observedDots: ['alice:1'] }]);
  expect(fields.refs.listRefs).not.toHaveBeenCalled();
});

it('gives an attach its owner visibility and closure dots when there is no snapshot (#819)', async () => {
  const fields = fixture([entry([
    new NodeAdd('n', new Dot('alice', 1)), new NodeAdd('m', new Dot('alice', 2)),
    new EdgeAdd({ from: 'n', to: 'm', label: 'link', dot: new Dot('alice', 3) }),
  ])]);
  const patch = builder(fields, { referenceActivation: OPEN_GATE });
  await patch.prepareWriteBasis(['n', 'm']);
  const edge = EdgeRecord.fromLegacyEdge({ from: 'n', to: 'm', label: 'link' });
  patch.attachReference(NodeRecord.fromLegacyNodeId('n'), SLOT_NAME, live('team/live'));
  patch.attachReference(edge, 'owned', owned('team/child'));
  const [onNode, onEdge] = patch.build().ops;
  expect(onNode instanceof ReferenceAttach ? onNode.observed : null).toEqual(['alice:1']);
  expect(onEdge instanceof ReferenceAttach ? onEdge.observed : null).toEqual(['alice:1', 'alice:2', 'alice:3']);
  expect(() => patch.attachReference(EdgeRecord.fromLegacyEdge({ from: 'n', to: 'm', label: 'other' }), SLOT_NAME, live('team/live')))
    .toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED' }));
  patch.addEdge('n', 'm', 'fresh');
  patch.attachReference(EdgeRecord.fromLegacyEdge({ from: 'n', to: 'm', label: 'fresh' }), 'fresh', owned('team/fresh'));
  const { ops } = patch.build();
  const onFresh = ops.at(-1);
  const addFresh = ops.find((op) => op instanceof EdgeAdd);
  const freshDot = addFresh instanceof EdgeAdd ? encodeDot(addFresh.dot) : 'no edge add';
  expect(onFresh instanceof ReferenceAttach ? onFresh.observed : null).toEqual(['alice:1', 'alice:2', freshDot].sort());
});

it('refuses an attach with neither a snapshot nor a write basis (#819)', () => {
  const patch = builder(fixture([]), { referenceActivation: OPEN_GATE });
  expect(() => patch.attachReference(NodeRecord.fromLegacyNodeId('n'), SLOT_NAME, live('team/live')))
    .toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED' }));
});

it('loads the ownership facts of its history and refuses a removal that would invalidate one, with no snapshot (#819)', async () => {
  const owner = NodeRecord.fromLegacyNodeId('n');
  const [attach] = writer('carol', seeded(['n'])).attachReference(owner, SLOT_NAME, owned('team/child')).build().ops;
  if (!(attach instanceof ReferenceAttach)) { throw new Error('expected a ReferenceAttach'); }
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1)), attach])]);
  const basis = await BoundedNodeRemovalBasis.capture(fields);
  expect(basis.ownershipFacts().facts()).toEqual([attach.fact]);
  const patch = builder(fields, { onDeleteWithData: 'cascade' });
  await patch.prepareWriteBasis(['n']);
  expect(() => patch.removeNode('n')).toThrow(ReferenceOwnershipError);
  expect(patch.ops).toEqual([]);
});

it('tracks PropertyClear tombstones in BoundedNodeRemovalBasis and omits cleared keys from visibleNodeKeys (#1451)', async () => {
  const fields = fixture([
    entry([new PropertyClear('n', 'gone')], 4),
    entry([new NodeAdd('n', new Dot('alice', 1)), new NodePropSet('n', 'gone', 'v'), new NodePropSet('n', 'keep', 'v')], 2),
  ]);
  const basis = await BoundedNodeRemovalBasis.capture(fields);
  expect(basis.visibleNodeKeys('n')).toEqual(['keep']);
});

it.each([null, ''])('reads no history for a writer whose ref answers %j (#1434)', async (reply) => {
  const fields = fixture([entry([new NodeAdd('n', new Dot('alice', 1))])]);
  fields.refs.readRef.mockResolvedValue(reply);

  const basis = await BoundedNodeRemovalBasis.capture(fields);

  expect(basis.containsNode('n')).toBe(false);
  expect(fields.journal.scanPatchHistory).not.toHaveBeenCalled();
});
