import fc from 'fast-check';
import { describe, expect, expectTypeOf, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import NodeId from '../../../../../src/domain/graph/NodeId.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import EmptyReferenceSlot from '../../../../../src/domain/graph/reference/EmptyReferenceSlot.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import LiveSlotOccupant from '../../../../../src/domain/graph/reference/LiveSlotOccupant.ts';
import OwnedReferenceActivation, { OWNED_REFERENCE_ADMISSION_OPEN } from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import OwnedReferenceAdmissionClosed from '../../../../../src/domain/graph/reference/OwnedReferenceAdmissionClosed.ts';
import OwnedSlotOccupant from '../../../../../src/domain/graph/reference/OwnedSlotOccupant.ts';
import OwnerReassertion from '../../../../../src/domain/graph/reference/OwnerReassertion.ts';
import OwnershipChangeAdmitted from '../../../../../src/domain/graph/reference/OwnershipChangeAdmitted.ts';
import OwnershipChangeRefusal, { OWNERSHIP_CHANGE_REFUSALS } from '../../../../../src/domain/graph/reference/OwnershipChangeRefusal.ts';
import type OwnershipFact from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import OwnershipFactSet from '../../../../../src/domain/graph/reference/OwnershipFactSet.ts';
import OwnershipRemovalGuard, { type OwnershipChangeDecision } from '../../../../../src/domain/graph/reference/OwnershipRemovalGuard.ts';
import ReferenceSlotPlurality from '../../../../../src/domain/graph/reference/ReferenceSlotPlurality.ts';
import ReferenceSlotProjection from '../../../../../src/domain/graph/reference/ReferenceSlotProjection.ts';
import { fact, live, NEWER_PIN, NODE, owned, PARENT, PIN, SLOT } from '../../../../helpers/graphReferenceFixtures.ts';

const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });
const SEED = 1200;

function setOf(...facts: OwnershipFact[]): OwnershipFactSet {
  return facts.reduce((set, entry) => set.with(entry), OwnershipFactSet.empty(PARENT));
}

function reasonOf(decision: OwnershipChangeDecision): string | null {
  return decision instanceof OwnershipChangeRefusal ? decision.reason : null;
}

function digestsOf(set: OwnershipFactSet): string[] {
  return set.facts().map((entry) => `${entry.attachment.toString()}=${entry.commitment.toString()}`);
}

describe('OwnershipFactSet', () => {
  it('projects owner, slot and manifest views from the same facts', () => {
    const first = fact(owned('team/a'), { attachment: 'b' });
    const second = fact(owned('team/b', NEWER_PIN), { attachment: 'a', slot: 'other' });
    const third = fact(owned('team/c'), { attachment: 'c', owner: EDGE });
    const set = setOf(first, second, third);

    expect(set.size).toBe(3);
    expect(set.facts()).toEqual([second, first, third]);
    expect(set.ownedBy(NODE)).toEqual([second, first]);
    expect(set.inSlot(NODE, SLOT)).toEqual([first]);
    expect(set.ownedBy(EDGE)).toEqual([third]);
    expect(set.commitments().map(String)).toEqual([PIN, NEWER_PIN]);
  });

  it('has no removal operation (monotonic facts, no release)', () => {
    expectTypeOf<keyof OwnershipFactSet>().toEqualTypeOf<'parent' | 'with' | 'join' | 'facts' | 'ownedBy' | 'inSlot' | 'commitments' | 'size'>();
    const set = setOf(fact(owned('team/a')));
    expect(set.with(fact(owned('team/a'))).size).toBe(1);
  });

  it('joins commutatively, associatively and idempotently over three writers in every order and grouping', () => {
    const writerFacts = fc.array(fc.record({ graph: fc.constantFrom('team/a', 'team/b'), pin: fc.constantFrom(PIN, NEWER_PIN) }), { maxLength: 4 });
    fc.assert(fc.property(writerFacts, writerFacts, writerFacts, (...writers) => {
      const sets = writers.map((entries, writer) => setOf(...entries.map((entry, index) => fact(owned(entry.graph, entry.pin), {
        attachment: `w${String(writer)}-${String(index)}`,
      }))));
      const [a, b, c] = sets;
      const expected = digestsOf(a!.join(b!).join(c!));
      const orders = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
      for (const [x, y, z] of orders) {
        expect(digestsOf(x!.join(y!).join(z!))).toEqual(expected);
        expect(digestsOf(x!.join(y!.join(z!)))).toEqual(expected);
      }
      expect(digestsOf(a!.join(a!))).toEqual(digestsOf(a!));
    }), { seed: SEED, numRuns: 100 });
  });

  it('refuses two different facts under one attachment identity, other parents and non-facts', () => {
    const set = setOf(fact(owned('team/a')));
    expect(() => set.with(fact(owned('team/b')))).toThrow(GraphReferenceError);
    expect(() => set.join(setOf(fact(owned('team/b'))))).toThrow(GraphReferenceError);
    expect(() => set.join(OwnershipFactSet.empty(new GraphIdentity('team/other')))).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => set.with(owned('team/a'))).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => OwnershipFactSet.empty('team/parent')).toThrow(GraphReferenceError);
  });
});

describe('ReferenceSlotProjection (ruling M2)', () => {
  it('owned X + owned Y: both facts survive and the singular read is a plurality obstruction', () => {
    const x = fact(owned('team/x'), { attachment: 'x' });
    const y = fact(owned('team/y'), { attachment: 'y' });
    const reading = ReferenceSlotProjection.read({ facts: [x, y], live: null });
    expect(reading).toBeInstanceOf(ReferenceSlotPlurality);
    expect(reading instanceof ReferenceSlotPlurality ? reading.candidates : []).toEqual([x, y]);
  });

  it('owned X + owned X: both facts survive and the read deduplicates the target', () => {
    const first = fact(owned('team/x'), { attachment: 'x1' });
    const second = fact(owned('team/x'), { attachment: 'x2' });
    const reading = ReferenceSlotProjection.read({ facts: [first, second], live: null });
    expect(reading).toBeInstanceOf(OwnedSlotOccupant);
    expect(reading instanceof OwnedSlotOccupant ? reading.facts : []).toEqual([first, second]);
    expect(reading instanceof OwnedSlotOccupant ? reading.reference.equals(first.reference) : false).toBe(true);
  });

  it('owned X + live Y: ownership takes precedence and the live value is disclosed', () => {
    const x = fact(owned('team/x'));
    const reading = ReferenceSlotProjection.read({ facts: [x], live: live('team/y') });
    expect(reading).toBeInstanceOf(OwnedSlotOccupant);
    expect(reading instanceof OwnedSlotOccupant ? reading.shadowedLive?.graph.toString() : null).toBe('team/y');
    const plural = ReferenceSlotProjection.read({ facts: [x, fact(owned('team/z'), { attachment: 'z' })], live: live('team/y') });
    expect(plural instanceof ReferenceSlotPlurality ? plural.shadowedLive?.graph.toString() : null).toBe('team/y');
  });

  it('live only: the LWW value; empty slot: empty', () => {
    const reading = ReferenceSlotProjection.read({ facts: [], live: live('team/y') });
    expect(reading).toBeInstanceOf(LiveSlotOccupant);
    expect(reading instanceof LiveSlotOccupant ? reading.reference.graph.toString() : null).toBe('team/y');
    expect(ReferenceSlotProjection.read({ facts: [], live: null })).toBe(EmptyReferenceSlot.INSTANCE);
  });

  it('refuses malformed slot contents', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => ReferenceSlotProjection.read({ facts: [], live: owned('team/x') })).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new LiveSlotOccupant(owned('team/x'))).toThrow(GraphReferenceError);
    expect(() => new OwnedSlotOccupant([], null)).toThrow(GraphReferenceError);
    expect(() => new OwnedSlotOccupant([fact(owned('team/x')), fact(owned('team/y'), { attachment: 'y' })], null)).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnedSlotOccupant([fact(owned('team/x'))], 'live')).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnedSlotOccupant('x', null)).toThrow(GraphReferenceError);
  });
});

describe('OwnershipRemovalGuard (ruling amendment 5, M3)', () => {
  const nodeFact = fact(owned('team/x'), { attachment: 'n' });
  const edgeFact = fact(owned('team/y'), { attachment: 'e', owner: EDGE });
  const guard = new OwnershipRemovalGuard(setOf(nodeFact, edgeFact));
  const bob = new NodeId('user:bob');

  it('refuses a removal of an observed owner node or owner edge', () => {
    const nodeRemoval = guard.removal({ nodes: [NODE.id], edges: [] });
    expect(reasonOf(nodeRemoval)).toBe(OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL);
    expect(nodeRemoval instanceof OwnershipChangeRefusal ? nodeRemoval.protecting : null).toBe(edgeFact);
    expect(reasonOf(new OwnershipRemovalGuard(setOf(nodeFact)).removal({ nodes: [NODE.id], edges: [] }))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
    expect(reasonOf(guard.removal({ nodes: [], edges: [EDGE] }))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
  });

  it('refuses an endpoint removal under an owned edge', () => {
    const decision = guard.removal({ nodes: [bob], edges: [] });
    expect(reasonOf(decision)).toBe(OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL);
    expect(decision instanceof OwnershipChangeRefusal ? decision.protecting : null).toBe(edgeFact);
  });

  it('refuses cascading and bulk removals that reach protected structure', () => {
    const unrelated = EdgeRecord.fromLegacyEdge({ from: 'user:carol', to: 'user:dave', label: 'knows' });
    const bulk = guard.removal({ nodes: [new NodeId('user:carol'), new NodeId('user:dave'), bob], edges: [unrelated] });
    expect(reasonOf(bulk)).toBe(OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL);
  });

  it('admits removals of unprotected structure', () => {
    const unrelated = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:carol', label: 'knows' });
    expect(guard.removal({ nodes: [new NodeId('user:carol')], edges: [unrelated] })).toBe(OwnershipChangeAdmitted.INSTANCE);
  });

  it('refuses a clear or replace of a slot that holds an owned reference', () => {
    const decision = guard.slotChange(NODE, SLOT);
    expect(reasonOf(decision)).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNED_SLOT_CHANGE);
    expect(guard.slotChange(NODE, new AttachmentKey('other'))).toBe(OwnershipChangeAdmitted.INSTANCE);
    expect(guard.slotChange(NodeRecord.fromLegacyNodeId('user:bob'), SLOT)).toBe(OwnershipChangeAdmitted.INSTANCE);
  });

  it('refuses malformed guard inputs', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnershipRemovalGuard([])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => guard.removal({ nodes: ['user:alice'], edges: [] })).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => guard.removal({ nodes: [], edges: ['e'] })).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnershipChangeRefusal('nope', nodeFact)).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnershipChangeRefusal(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL, null)).toThrow(GraphReferenceError);
  });
});

describe('OwnerReassertion (ruling amendment 2, M3)', () => {
  it('reasserts the owner node only, for a node owner', () => {
    const closure = OwnerReassertion.of(NODE);
    expect(closure.nodes.map(String)).toEqual(['user:alice']);
    expect(closure.edge).toBeNull();
  });

  it('reasserts the edge with its exact endpoints and both endpoint nodes, for an edge owner', () => {
    const closure = OwnerReassertion.of(EDGE);
    expect(closure.edge).toBe(EDGE);
    expect(closure.nodes.map(String)).toEqual(['user:alice', 'user:bob']);
    const loop = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:alice', label: 'self' });
    expect(OwnerReassertion.of(loop).nodes.map(String)).toEqual(['user:alice']);
  });

  it('refuses an owner that is not a node or edge record', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => OwnerReassertion.of('user:alice')).toThrow(GraphReferenceError);
  });
});

describe('OwnedReferenceActivation (ruling amendment 9, M6)', () => {
  it('keeps owned admission closed until #821 opens it, and admits live references', () => {
    expect(OWNED_REFERENCE_ADMISSION_OPEN).toBe(false);
    expect(OwnedReferenceActivation.CURRENT.isOpen).toBe(false);
    const refused = OwnedReferenceActivation.CURRENT.admit(owned('team/x'));
    expect(refused).toBeInstanceOf(OwnedReferenceAdmissionClosed);
    const link = live('team/y');
    expect(OwnedReferenceActivation.CURRENT.admit(link)).toBe(link);
  });

  it('admits owned references once the gate is open', () => {
    const reference = owned('team/x');
    expect(OwnedReferenceActivation.forState({ open: true }).admit(reference)).toBe(reference);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new OwnedReferenceAdmissionClosed(live('team/y'))).toThrow(GraphReferenceError);
  });
});
