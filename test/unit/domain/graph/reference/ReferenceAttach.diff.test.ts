import { describe, expect, it } from 'vitest';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import { applyWithDiff, OP_STRATEGIES } from '../../../../../src/domain/services/JoinReducer.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { apply, node, OPEN_ADMISSION, seeded, SLOT_NAME, writer, written } from './referenceAttachHarness.ts';

const ALICE = node('user:alice');
const FOLLOWS = { from: 'user:alice', to: 'user:bob', label: 'follows' };
const EDGE = EdgeRecord.fromLegacyEdge(FOLLOWS);

describe('ReferenceAttach patch diffs (#819)', () => {
  it('reports an owner node that the owned attach reasserts after a concurrent removal as added', () => {
    const base = seeded(['user:alice']);
    const removal = written(writer('bob', base).removeNode('user:alice'));
    const attach = written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')));
    const { diff } = applyWithDiff(apply(base, removal), attach.patch, attach.sha, OPEN_ADMISSION);
    expect(diff.nodesAdded).toEqual(['user:alice']);
    expect(diff.edgesAdded).toEqual([]);
  });

  it('reports an edge owner and its endpoints that the owned attach reasserts as added', () => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const removal = written(writer('bob', base).removeEdge('user:alice', 'user:bob', 'follows').removeNode('user:bob'));
    const attach = written(writer('carol', base).attachReference(EDGE, SLOT_NAME, owned('team/child')));
    const { diff } = applyWithDiff(apply(base, removal), attach.patch, attach.sha, OPEN_ADMISSION);
    expect(diff.nodesAdded).toEqual(['user:bob']);
    expect(diff.edgesAdded).toEqual([FOLLOWS]);
  });

  it('reports nothing for an owned attach whose closure was already alive, or for a live attach', () => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const ownedAttach = written(writer('carol', base).attachReference(EDGE, SLOT_NAME, owned('team/child')));
    const liveAttach = written(writer('dave', base).attachReference(ALICE, 'mirror', live('team/live')));
    for (const attach of [ownedAttach, liveAttach]) {
      const { diff } = applyWithDiff(apply(base), attach.patch, attach.sha, OPEN_ADMISSION);
      expect([diff.nodesAdded, diff.edgesAdded]).toEqual([[], []]);
    }
  });
});

describe('the ReferenceAttach strategy registry entry (#819)', () => {
  it('delegates every reducer phase to the hydrated operation', () => {
    const strategy = OP_STRATEGIES.get('ReferenceAttach');
    const base = seeded(['user:alice']);
    const [attach] = writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')).build().ops;
    if (strategy === undefined || attach === undefined) { throw new Error('expected the strategy and one attach'); }
    const eventId = new EventId(9, 'carol', 'c'.repeat(40), 0);
    const state = apply(base);
    strategy.validate(attach);
    const before = strategy.snapshot(state, attach);
    expect(strategy.outcome(state, attach, eventId).constructor.name).toBe('OpApplied');
    strategy.mutate(state, attach, eventId);
    const diff = { nodesAdded: [], nodesRemoved: [], edgesAdded: [], edgesRemoved: [], propsChanged: [] };
    strategy.accumulate(diff, state, attach, before);
    expect(state.references.ownedEntries()).toHaveLength(1);
    expect(strategy.receiptName).toBe('ReferenceAttach');
  });

  it('refuses a value that is not a hydrated ReferenceAttach', () => {
    const strategy = OP_STRATEGIES.get('ReferenceAttach');
    expect(() => strategy?.validate({ type: 'ReferenceAttach' })).toThrow(expect.objectContaining({ code: 'E_PATCH_UNHYDRATED_OP' }));
  });
});
