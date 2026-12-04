import { describe, expect, it } from 'vitest';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import { encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import ReferenceOwnershipError from '../../../../../src/domain/errors/ReferenceOwnershipError.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import { OWNERSHIP_CHANGE_REFUSALS } from '../../../../../src/domain/graph/reference/OwnershipChangeRefusal.ts';
import type { ReferenceOwner } from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { applyWithReceipt } from '../../../../../src/domain/services/JoinReducer.ts';
import { live, NEWER_PIN, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, OPEN_GATE, seeded, SLOT_NAME, summary, writer, written, type Written } from './referenceAttachHarness.ts';

const ALICE = node('user:alice');
const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });

/** Every order of `items`. */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) {
    return [[...items]];
  }
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

/** The summary after every order of `patches` on `base`; all orders must agree. */
function convergedSummary(base: ReturnType<typeof seeded>, patches: readonly Written[], owners: readonly ReferenceOwner[] = [ALICE]): string[] {
  const results = permutations(patches).map((order) => summary(apply(base, ...order), owners));
  for (const result of results) {
    expect(result).toEqual(results[0]);
  }
  return results[0]!;
}

function refusalOf(action: () => unknown): string | null {
  try {
    action();
  } catch (error) {
    return error instanceof ReferenceOwnershipError ? error.refusal.reason : 'other';
  }
  return null;
}

function unobservedCodeOf(action: () => unknown): string | null {
  try {
    action();
  } catch (error) {
    return error instanceof GraphReferenceError ? error.code : 'other';
  }
  return null;
}

describe('ReferenceAttach M7 convergence matrix (#1200 ruling)', () => {
  it('attach x concurrent owner removal: the owner and its ownership survive (membership)', () => {
    const base = seeded(['user:alice']);
    const removal = written(writer('bob', base).removeNode('user:alice'));
    const attach = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
    const result = convergedSummary(base, [removal, attach]);
    expect(result).toContain('node user:alice');
    expect(result).toContain('slot owned team/child x1 shadow undefined');
  });

  it('attach x concurrent endpoint removal: the edge, its exact endpoints and both nodes survive (structural closure)', () => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const removal = written(writer('bob', base).removeNode('user:bob'));
    const attach = written(writer('carol', base).attachReference(EDGE, SLOT_NAME, owned('team/child')));
    const result = convergedSummary(base, [removal, attach], [EDGE]);
    expect(result).toEqual(expect.arrayContaining(['node user:alice', 'node user:bob', `edge ${EDGE.id.toString()}`]));
    expect(result).toContain('slot owned team/child x1 shadow undefined');
  });

  it('attach x concurrent property clear: ownership survives, the cleared property stays cleared (reclamation)', () => {
    const withProp = apply(seeded(['user:alice']), written(writer('seed', seeded(['user:alice'])).setProperty('user:alice', 'name', 'Alice')));
    const removal = written(writer('bob', withProp).removeNode('user:alice'));
    const attach = written(writer('carol', withProp).attachReference(ALICE, SLOT_NAME, owned('team/child')));
    for (const order of permutations([removal, attach])) {
      const state = apply(withProp, ...order);
      expect(state.hasNodeRecord('user:alice')).toBe(true);
      expect(state.references.facts().size).toBe(1);
      const register = state.getNodeProp('user:alice', 'name');
      expect(register === undefined || state.isStaleNodeRegister('user:alice', register)).toBe(true);
    }
  });

  it('owned x owned in the same slot: both facts survive and the slot read is a plurality obstruction', () => {
    const base = seeded(['user:alice']);
    const first = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const second = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/y')));
    expect(convergedSummary(base, [first, second])).toContain('slot plurality team/x,team/y shadow undefined');
  });

  it('owned x live in the same slot: ownership takes precedence and the live value is disclosed', () => {
    const base = seeded(['user:alice']);
    const ownedAttach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const liveAttach = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/y', 'origin')));
    expect(convergedSummary(base, [ownedAttach, liveAttach])).toContain('slot owned team/x x1 shadow team/y');
  });

  it('the same target attached concurrently: both facts survive and the read deduplicates them', () => {
    const base = seeded(['user:alice']);
    const first = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const second = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const result = convergedSummary(base, [first, second]);
    expect(result.filter((line) => line.startsWith('fact '))).toHaveLength(2);
    expect(result).toContain('slot owned team/x x2 shadow undefined');
  });

  it('a removal that observes existing ownership is refused with the protecting fact', () => {
    const owner = apply(seeded(['user:alice']), written(writer('bob', seeded(['user:alice'])).attachReference(ALICE, SLOT_NAME, owned('team/x'))));
    expect(refusalOf(() => writer('carol', owner).removeNode('user:alice'))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
    expect(refusalOf(() => writer('carol', owner).attachReference(ALICE, SLOT_NAME, owned('team/y')))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNED_SLOT_CHANGE);
    expect(refusalOf(() => writer('carol', owner).attachReference(ALICE, SLOT_NAME, owned('team/x', NEWER_PIN)))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNED_SLOT_CHANGE);
    expect(refusalOf(() => writer('carol', owner).attachReference(ALICE, SLOT_NAME, live('team/y')))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNED_SLOT_CHANGE);
  });

  it('cascading and bulk removal of protected structure is refused', () => {
    const base = seeded(['user:alice', 'user:bob', 'user:carol'], [EDGE]);
    const owner = apply(base, written(writer('bob', base).attachReference(EDGE, SLOT_NAME, owned('team/x'))));
    expect(refusalOf(() => writer('dave', owner).removeNode('user:bob'))).toBe(OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL);
    expect(refusalOf(() => writer('dave', owner).removeEdge('user:alice', 'user:bob', 'follows'))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
    const bulk = writer('dave', owner).removeNode('user:carol');
    expect(refusalOf(() => bulk.removeNode('user:alice'))).toBe(OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL);
    expect(bulk.build().ops.every((op) => op.type !== 'NodeRemove' || op.node === 'user:carol')).toBe(true);
  });

  it('attach and remove in one local transaction are atomic: the in-write fact protects its owner', () => {
    const builder = writer('bob', seeded([])).addNode('user:alice').attachReference(ALICE, SLOT_NAME, owned('team/x'));
    expect(refusalOf(() => builder.removeNode('user:alice'))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
    const state = apply(seeded([]), written(builder));
    expect(state.hasNodeRecord('user:alice')).toBe(true);
    expect(state.references.facts().size).toBe(1);
  });

  it.each([
    ['owned (gate forced open)', () => owned('team/x'), OPEN_GATE],
    ['live', () => live('team/x'), OwnedReferenceActivation.CURRENT],
  ])('remove then attach in one local transaction is atomic (%s): the removed owner is unobserved and the attach records nothing', (_label, reference, gate) => {
    const base = seeded(['user:alice']);
    const builder = writer('bob', base, gate).removeNode('user:alice');
    expect(unobservedCodeOf(() => builder.attachReference(ALICE, SLOT_NAME, reference()))).toBe('E_GRAPH_REFERENCE_OWNER_UNOBSERVED');
    const patch = written(builder);
    expect(patch.patch.ops.map((op) => op.type)).toEqual(['NodeRemove']);
    const state = apply(base, patch);
    expect(state.hasNodeRecord('user:alice')).toBe(false);
    expect(state.references.isEmpty).toBe(true);
  });

  it.each([
    ['owned (gate forced open)', () => owned('team/x'), OPEN_GATE],
    ['live', () => live('team/x'), OwnedReferenceActivation.CURRENT],
  ])('removing an endpoint then attaching to its edge in one local transaction is refused (%s)', (_label, reference, gate) => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const builder = writer('bob', base, gate).removeNode('user:bob');
    expect(unobservedCodeOf(() => builder.attachReference(EDGE, SLOT_NAME, reference()))).toBe('E_GRAPH_REFERENCE_OWNER_UNOBSERVED');
    expect(written(builder).patch.ops.some((op) => op instanceof ReferenceAttach)).toBe(false);
  });

  it('duplicate patch replay is idempotent and adds no dots', () => {
    const base = seeded(['user:alice']);
    const attach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const once = apply(base, attach);
    const twice = apply(once, attach);
    expect(summary(twice, [ALICE])).toEqual(summary(once, [ALICE]));
    expect(twice.nodeAlive.getDots('user:alice')).toEqual(once.nodeAlive.getDots('user:alice'));
    expect(twice.references.facts().size).toBe(1);
  });

  it('three writers converge over every order and join grouping', () => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const patches = [
      written(writer('w1', base).attachReference(ALICE, SLOT_NAME, owned('team/x'))),
      written(writer('w2', base).removeNode('user:alice')),
      written(writer('w3', base).attachReference(ALICE, SLOT_NAME, live('team/y'))),
    ];
    const expected = convergedSummary(base, patches);
    const [a, b, c] = patches.map((patch) => apply(base, patch));
    for (const [x, y, z] of permutations([a!, b!, c!])) {
      expect(summary(x!.join(y!).join(z!), [ALICE])).toEqual(expected);
      expect(summary(x!.join(y!.join(z!)), [ALICE])).toEqual(expected);
    }
  });

  it('snapshot, compaction and reopen keep every fact (durability)', async () => {
    const { serializeFullState, deserializeFullState } = await import('../../../../../src/domain/services/state/CheckpointSerializer.ts');
    const { default: codec } = await import('../../../../../src/infrastructure/codecs/CborCodec.ts');
    const { default: lifecycle } = await import('../../../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts');
    const { default: ReferenceCodec } = await import('../../../../../src/infrastructure/adapters/GraphReferenceCborCodec.ts');
    const base = seeded(['user:alice']);
    const state = apply(base, written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x'))),
      written(writer('carol', base).removeNode('user:alice')));
    state.compactDeadProperties();
    const reopened = deserializeFullState(serializeFullState(state, { codec, referenceCodec: new ReferenceCodec(codec) }), { codec, lifecycle: new lifecycle(codec) });
    expect(summary(reopened, [ALICE])).toEqual(summary(state, [ALICE]));
  });

  it('a malformed or unauthorized attachment is refused at admission', () => {
    const base = seeded(['user:alice']);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => writer('bob', base).attachReference(ALICE, SLOT_NAME, { graph: 'x' })).toThrow(GraphReferenceError);
    expect(() => writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('test-graph'))).toThrow(GraphReferenceError);
    expect(() => writer('bob', base).attachReference(node('user:nobody'), SLOT_NAME, owned('team/x'))).toThrow(GraphReferenceError);
    const closed = OwnedReferenceActivation.CURRENT;
    expect(() => writer('bob', base, closed).attachReference(ALICE, SLOT_NAME, owned('team/x'))).toThrow(GraphReferenceError);
    expect(writer('bob', base, closed).attachReference(ALICE, SLOT_NAME, live('team/x')).build().ops.some((op) => op instanceof ReferenceAttach)).toBe(true);
  });
});

describe('ReferenceAttach incarnation and restoration', () => {
  it.each([
    ['re-add applied before the attach', 'readd-first'],
    ['re-add applied after the attach', 'attach-first'],
  ])('a reused identifier does not move an ownership fact to the new incarnation (%s)', (_label, order) => {
    const base = seeded(['user:alice']);
    const attach = written(writer('bob', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const removed = apply(base, written(writer('carol', base).removeNode('user:alice')));
    const readd = written(writer('dave', removed).addNode('user:alice'));
    const state = order === 'readd-first' ? apply(removed, readd, attach) : apply(removed, attach, readd);
    const [fact] = state.references.facts().facts();
    const readdDot = readd.patch.ops.find((op) => op.type === 'NodeAdd');
    const op = attach.patch.ops.find((candidate) => candidate instanceof ReferenceAttach);
    if (fact === undefined || readdDot === undefined || !('dot' in readdDot) || !(op instanceof ReferenceAttach)) {
      throw new Error('fixture is missing the fact, the re-add dot or the attach');
    }
    // The fact binds the incarnation the attach observed plus its own reassertion dots, whatever is alive at apply time.
    const incarnation = state.references.incarnation(fact.attachment);
    expect(incarnation).not.toContain(encodeDot(readdDot.dot));
    expect([...incarnation].sort()).toEqual([...op.observed, ...op.dots.map((dot) => encodeDot(dot))].sort());
    // The reassertion and the re-add both keep the identifier alive, and the fact still guards it.
    expect([...state.nodeAlive.getDots('user:alice')]).toEqual(expect.arrayContaining([encodeDot(readdDot.dot), ...op.dots.map((dot) => encodeDot(dot))]));
    expect(summary(state, [ALICE])).toContain('slot owned team/x x1 shadow undefined');
    expect(refusalOf(() => writer('erin', state).removeNode('user:alice'))).toBe(OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL);
  });

  it('reassertion does not restore an observed-removed incident edge, and an unobserved concurrent edge keeps its own add-wins dot', () => {
    const other = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:carol', label: 'knows' });
    const late = EdgeRecord.fromLegacyEdge({ from: 'user:dave', to: 'user:alice', label: 'likes' });
    const base = seeded(['user:alice', 'user:carol', 'user:dave'], [other]);
    const removal = written(writer('bob', base).removeEdge('user:alice', 'user:carol', 'knows').removeNode('user:alice'));
    const attach = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/x')));
    const concurrentEdge = written(writer('dave', base).addEdge('user:dave', 'user:alice', 'likes'));
    const state = apply(base, removal, attach, concurrentEdge);
    expect(state.hasEdgeRecord(other.id)).toBe(false);
    expect(state.hasEdgeRecord(late.id)).toBe(true);
  });
});

describe('ReferenceAttach tick receipts (amendment 6, M4)', () => {
  function results(state: ReturnType<typeof seeded>, attach: Written): string[] {
    return applyWithReceipt(state, attach.patch, attach.sha, OPEN_ADMISSION).receipt.ops.map((op) => `${op.op} ${op.result}`);
  }

  it('reports an owned attach as applied, and its replay as redundant', () => {
    const base = seeded(['user:alice']);
    const attach = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
    expect(results(base, attach)).toEqual(['ReferenceAttach applied']);
    expect(results(apply(base, attach), attach)).toEqual(['ReferenceAttach redundant']);
  });

  it('reports a live attach as applied, or as superseded by the winning event', () => {
    const base = seeded(['user:alice']);
    const later = written(writer('dave', base).attachReference(ALICE, SLOT_NAME, live('team/later')));
    const earlier = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/earlier')));
    expect(results(base, later)).toEqual(['ReferenceAttach applied']);
    expect(results(apply(base, later), earlier)).toEqual(['ReferenceAttach superseded']);
  });
});
