import { describe, expect, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnershipFact from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import ReferenceAttachmentId from '../../../../../src/domain/graph/reference/ReferenceAttachmentId.ts';
import ReferenceSlotPlurality from '../../../../../src/domain/graph/reference/ReferenceSlotPlurality.ts';
import { fact, live, NEWER_PIN, NODE, owned, PARENT, PIN, SLOT } from '../../../../helpers/graphReferenceFixtures.ts';

const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });

describe('OwnershipFact', () => {
  it('relates an owner position and slot key to a child manifest commitment', () => {
    const child = fact(owned('team/child'));
    expect(child.commitment.toString()).toBe(PIN);
    expect(child.owner).toBe(NODE);
    expect(child.slot.equals(SLOT)).toBe(true);
    expect(child.attachment.toString()).toBe('attachment-1');
    expect(Object.isFrozen(child)).toBe(true);
    expect(Object.keys(child)).not.toContain('basis');
    expect(Object.keys(child)).not.toContain('frontier');
  });

  it('keeps two facts with one target apart by attachment identity', () => {
    const first = fact(owned('team/child'), { attachment: 'x' });
    const second = fact(owned('team/child'), { attachment: 'y' });
    expect(first.reference.equals(second.reference)).toBe(true);
    expect(first.equals(second)).toBe(false);
    expect(first.equals(fact(owned('team/child'), { attachment: 'x' }))).toBe(true);
    expect(first.attachment.equals(new ReferenceAttachmentId('x'))).toBe(true);
  });

  it('binds an edge owner with its exact endpoints', () => {
    const edgeFact = fact(owned('team/child'), { owner: EDGE });
    expect(edgeFact.isOwnedBy(EDGE)).toBe(true);
    expect(edgeFact.isOwnedBy(EdgeRecord.fromLegacyEdge({ from: 'user:bob', to: 'user:alice', label: 'follows' }))).toBe(false);
    expect(edgeFact.isOwnedBy(NODE)).toBe(false);
    expect(fact(owned('team/child')).isOwnedBy(EDGE)).toBe(false);
  });

  it('refuses a reference that owns its own graph', () => {
    expect(() => fact(owned('team/parent'))).toThrow(GraphReferenceError);
    expect(() => fact(owned('team/parent'))).toThrow(expect.objectContaining({ code: 'E_GRAPH_REFERENCE_SELF_OWNED' }));
  });

  it('allows a live reference to its own graph, which is not an ownership fact', () => {
    expect(live('team/parent').graph.equals(PARENT)).toBe(true);
    expect(live('team/parent').retention.retainsChild).toBe(false);
  });

  it('tells whether two facts share one owner position and slot', () => {
    const base = fact(owned('team/child'));
    expect(base.sharesSlot(fact(owned('team/other'), { attachment: 'attachment-2' }))).toBe(true);
    expect(base.sharesSlot(fact(owned('team/child'), { slot: 'other-slot' }))).toBe(false);
    expect(base.sharesSlot(fact(owned('team/child'), { owner: NodeRecord.fromLegacyNodeId('user:bob') }))).toBe(false);
    const otherParent = new OwnershipFact({
      parent: new GraphIdentity('team/elsewhere'), owner: NODE, slot: SLOT, attachment: new ReferenceAttachmentId('a'), reference: owned('team/child'),
    });
    expect(base.sharesSlot(otherParent)).toBe(false);
  });

  it('refuses malformed fact parts', () => {
    const reference = owned('team/child');
    const attachment = new ReferenceAttachmentId('a');
    const slot = new AttachmentKey('avatar');
    const refusals: Array<() => unknown> = [
      () => new ReferenceAttachmentId(''),
      () => new ReferenceAttachmentId('a\x00b'),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: 'team/parent', owner: NODE, slot, attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: 'user:alice', slot, attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot: 'avatar', attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot, attachment: 'a', reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot, attachment, reference: live('team/child') }),
    ];
    for (const refuse of refusals) {
      expect(refuse).toThrow(GraphReferenceError);
    }
  });
});

describe('ReferenceSlotPlurality', () => {
  it('lists every surviving candidate and deduplicates identical targets in reads only', () => {
    const first = fact(owned('team/child'), { attachment: 'x' });
    const twin = fact(owned('team/child'), { attachment: 'z' });
    const second = fact(owned('team/child', NEWER_PIN), { attachment: 'y' });
    const plurality = new ReferenceSlotPlurality([first, twin, second], live('team/live'));
    expect(plurality.candidates).toEqual([first, twin, second]);
    expect(plurality.targets()).toEqual([first.reference, second.reference]);
    expect(plurality.shadowedLive?.graph.toString()).toBe('team/live');
    expect(Object.isFrozen(plurality.candidates)).toBe(true);
    expect(new ReferenceSlotPlurality([first, second]).shadowedLive).toBeNull();
  });

  it('refuses fewer than two targets, other slots and non-facts', () => {
    const first = fact(owned('team/child'), { attachment: 'x' });
    expect(() => new ReferenceSlotPlurality([])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first, fact(owned('team/other'), { slot: 'elsewhere' })])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first, fact(owned('team/child'), { attachment: 'y' })])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ReferenceSlotPlurality([first, owned('team/other')])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ReferenceSlotPlurality('x')).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ReferenceSlotPlurality([first, fact(owned('team/other'), { attachment: 'y' })], 'live')).toThrow(GraphReferenceError);
  });
});
