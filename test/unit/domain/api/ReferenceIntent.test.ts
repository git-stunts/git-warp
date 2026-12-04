import { describe, expect, it } from 'vitest';
import * as root from '../../../../index.ts';
import Intent from '../../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../../src/domain/api/IntentSequence.ts';
import { applyIntentSequenceToPatch, intentSequenceFromPatch } from '../../../../src/domain/api/IntentSequenceRuntime.ts';
import { inspectPublishedIntentSequence } from '../../../../src/domain/api/PublishedIntentSequence.ts';
import GraphReferenceError, { GRAPH_REFERENCE_ERROR_KINDS } from '../../../../src/domain/errors/GraphReferenceError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import EdgeRecord from '../../../../src/domain/graph/EdgeRecord.ts';
import GraphReference from '../../../../src/domain/graph/reference/GraphReference.ts';
import GraphReferenceWireBoundary from '../../../../src/domain/graph/reference/GraphReferenceWireBoundary.ts';
import LiveGraphReference from '../../../../src/domain/graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../../../src/domain/graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceSlotPlurality from '../../../../src/domain/graph/reference/ReferenceSlotPlurality.ts';
import LiveSlotOccupant from '../../../../src/domain/graph/reference/LiveSlotOccupant.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import ReferenceAttach from '../../../../src/domain/types/ops/ReferenceAttach.ts';
import { live, owned, PIN } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, seeded, SLOT, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';

const EDGE = { from: 'user:alice', to: 'user:bob', label: 'follows' };
const CLOSED = OwnedReferenceActivation.forState({ open: false });

describe('the reference.attach intent (#819)', () => {
  it('describes a node or edge slot and the validated reference it attaches', () => {
    const reference = live('team/live');
    const onNode = Intent.attachReference({ subject: 'user:alice', slot: SLOT_NAME, reference });
    expect(onNode.kind).toBe('reference.attach');
    expect(onNode.descriptor).toEqual({ kind: 'reference.attach', subject: 'user:alice', slot: SLOT_NAME, reference: GraphReferenceWireBoundary.wireOf(reference) });
    expect(Object.isFrozen(onNode.descriptor)).toBe(true);
    const onEdge = Intent.attachEdgeReference({ ...EDGE, slot: SLOT_NAME, reference });
    expect(onEdge.descriptor).toEqual({ kind: 'reference.attach', ...EDGE, slot: SLOT_NAME, reference: GraphReferenceWireBoundary.wireOf(reference) });
    expect(new Intent(onEdge.descriptor).descriptor).toEqual(onEdge.descriptor);
    const tampered = { ...onNode.descriptor, reference: { ...GraphReferenceWireBoundary.wireOf(reference), graph: '' } };
    expect(() => new Intent(tampered)).toThrow(expect.objectContaining({ code: 'E_INTENT_REFERENCE' }));
  });

  it('refuses a value that is not a graph reference, and an empty owner or slot', () => {
    const notReference = Object({ graph: 'team/live' });
    expect(() => Intent.attachReference({ subject: 'a', slot: SLOT_NAME, reference: notReference }))
      .toThrow(expect.objectContaining({ code: 'E_INTENT_REFERENCE' }));
    expect(() => Intent.attachReference({ subject: '', slot: SLOT_NAME, reference: live('team/live') })).toThrow(WarpError);
    expect(() => Intent.attachReference({ subject: 'a', slot: '', reference: live('team/live') })).toThrow(WarpError);
    expect(() => Intent.attachEdgeReference({ ...EDGE, label: '', slot: SLOT_NAME, reference: live('team/live') })).toThrow(WarpError);
  });

  it('lowers a live attach into one ReferenceAttach that the publication check accepts, and recovers it from the patch', () => {
    const base = seeded(['user:alice', 'user:bob'], [EdgeRecord.fromLegacyEdge(EDGE)]);
    const sequence = IntentSequence.from([
      Intent.attachReference({ subject: 'user:alice', slot: SLOT_NAME, reference: live('team/live') }),
      Intent.attachEdgeReference({ ...EDGE, slot: 'mirror', reference: live('team/mirror', 'https://example.invalid/repo.git') }),
    ]);
    const builder = writer('carol', base, CLOSED);
    applyIntentSequenceToPatch(sequence, builder);
    const patch = builder.build();
    expect(patch.ops.map((op) => op instanceof ReferenceAttach)).toEqual([true, true]);
    expect(inspectPublishedIntentSequence(sequence, patch)).toEqual([]);
    expect(intentSequenceFromPatch(patch).descriptor).toEqual(sequence.descriptor);
    const state = apply(base, written(builder));
    expect(state.references.slot(node('user:alice'), SLOT)).toBeInstanceOf(LiveSlotOccupant);
  });

  it('refuses a published patch whose attach does not match the requested slot or reference', () => {
    const base = seeded(['user:alice']);
    const requested = IntentSequence.from(Intent.attachReference({ subject: 'user:alice', slot: SLOT_NAME, reference: live('team/live') }));
    const other = writer('carol', base, CLOSED).attachReference(node('user:alice'), 'other', live('team/live')).build();
    expect(() => inspectPublishedIntentSequence(requested, other)).toThrow(expect.objectContaining({ code: 'E_WRITE_INTENT_PUBLICATION' }));
    const otherTarget = writer('carol', base, CLOSED).attachReference(node('user:alice'), SLOT_NAME, live('team/other')).build();
    expect(() => inspectPublishedIntentSequence(requested, otherTarget)).toThrow(expect.objectContaining({ code: 'E_WRITE_INTENT_PUBLICATION' }));
    const notAttach = new Patch({ writer: 'carol', lamport: 1, context: {}, ops: writer('carol', base).addNode('x').build().ops });
    expect(() => inspectPublishedIntentSequence(requested, notAttach)).toThrow(expect.objectContaining({ code: 'E_WRITE_INTENT_PUBLICATION' }));
  });

  it('refuses an owned attach while the activation gate is closed, and records nothing', () => {
    const base = seeded(['user:alice']);
    const builder = writer('carol', base, CLOSED);
    const sequence = IntentSequence.from(Intent.attachReference({ subject: 'user:alice', slot: SLOT_NAME, reference: owned('team/child') }));
    expect(() => applyIntentSequenceToPatch(sequence, builder)).toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED' }));
    expect(builder.ops).toEqual([]);
  });
});

describe('graph reference values from plain fields (#819)', () => {
  it('builds the same owned and live references as the validated constructors', () => {
    expect(OwnedGraphReference.of({ graph: 'team/child', commitment: PIN }).equals(owned('team/child'))).toBe(true);
    expect(OwnedGraphReference.of({ graph: 'team/child', commitment: PIN, capabilities: ['read'] }).equals(owned('team/child', PIN, ['read']))).toBe(true);
    expect(LiveGraphReference.of({ graph: 'team/live' }).equals(live('team/live'))).toBe(true);
    expect(LiveGraphReference.of({ graph: 'team/live', repository: 'https://example.invalid/r.git', capabilities: ['read'] })
      .equals(live('team/live', 'https://example.invalid/r.git', ['read']))).toBe(true);
    expect(() => OwnedGraphReference.of({ graph: 'team/child', commitment: 'nope' })).toThrow(WarpError);
    expect(() => LiveGraphReference.of({ graph: '' })).toThrow(GraphReferenceError);
  });
});

describe('the root graph-reference exports (#819)', () => {
  it('are the domain value classes, so callers can dispatch with instanceof', () => {
    expect(root.GraphReference).toBe(GraphReference);
    expect(root.OwnedGraphReference).toBe(OwnedGraphReference);
    expect(root.LiveGraphReference).toBe(LiveGraphReference);
    expect(root.ReferenceSlotPlurality).toBe(ReferenceSlotPlurality);
  });

  it('keep the error classes internal; callers dispatch on code and kind (#1285 ruling)', () => {
    expect(Object.keys(root)).not.toContain('GraphReferenceError');
    expect(Object.keys(root)).not.toContain('ReferenceOwnershipError');
  });
});

describe('graph-reference error discriminants (#1285 ruling)', () => {
  it('names each GraphReferenceError code with one stable kind', () => {
    const codes = ['E_GRAPH_REFERENCE_INVALID', 'E_GRAPH_REFERENCE_UNDECODABLE', 'E_GRAPH_REFERENCE_NON_CANONICAL', 'E_GRAPH_REFERENCE_RESOLUTION_MISMATCH',
      'E_GRAPH_REFERENCE_SELF_OWNED', 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED'] satisfies ReadonlyArray<keyof typeof GRAPH_REFERENCE_ERROR_KINDS>;
    const kinds = codes.map((code) => new GraphReferenceError('refused', code)).map((error) => `${error.code} ${error.kind}`);
    expect(kinds).toEqual(['E_GRAPH_REFERENCE_INVALID invalid', 'E_GRAPH_REFERENCE_UNDECODABLE undecodable', 'E_GRAPH_REFERENCE_NON_CANONICAL non-canonical',
      'E_GRAPH_REFERENCE_RESOLUTION_MISMATCH resolution-mismatch', 'E_GRAPH_REFERENCE_SELF_OWNED self-owned', 'E_GRAPH_REFERENCE_ADMISSION_CLOSED admission-closed',
      'E_GRAPH_REFERENCE_OWNER_UNOBSERVED owner-unobserved']);
    expect(Object.keys(GRAPH_REFERENCE_ERROR_KINDS)).toEqual(codes);
    expect(Object.isFrozen(GRAPH_REFERENCE_ERROR_KINDS)).toBe(true);
  });

  it('names a ReferenceOwnershipError kind by its refusal reason', () => {
    const base = seeded(['user:alice']);
    const builder = writer('carol', base);
    builder.attachReference(node('user:alice'), SLOT_NAME, owned('team/child'));
    const refusal = (() => { try { builder.removeNode('user:alice'); return null; } catch (error) { return error; } })();
    expect(refusal).toMatchObject({ code: 'E_REFERENCE_OWNERSHIP_REFUSED', kind: 'owner-removal' });
  });
});
