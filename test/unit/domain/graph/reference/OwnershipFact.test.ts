import { describe, expect, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeId from '../../../../../src/domain/graph/EdgeId.ts';
import NodeId from '../../../../../src/domain/graph/NodeId.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnershipFact, { type ReferenceOwner } from '../../../../../src/domain/graph/reference/OwnershipFact.ts';
import ReferenceAttachmentId from '../../../../../src/domain/graph/reference/ReferenceAttachmentId.ts';
import ReferenceSlotPlurality from '../../../../../src/domain/graph/reference/ReferenceSlotPlurality.ts';
import type OwnedGraphReference from '../../../../../src/domain/graph/reference/OwnedGraphReference.ts';
import { live, NEWER_PIN, owned, PIN } from '../../../../helpers/graphReferenceFixtures.ts';

const PARENT = new GraphIdentity('team/parent');
const NODE = new NodeId('user:alice');
const SLOT = new AttachmentKey('avatar-graph');

function fact(reference: OwnedGraphReference, options: { owner?: ReferenceOwner; slot?: string; attachment?: string } = {}): OwnershipFact {
  return new OwnershipFact({
    parent: PARENT,
    owner: options.owner ?? NODE,
    slot: new AttachmentKey(options.slot ?? SLOT.toString()),
    attachment: new ReferenceAttachmentId(options.attachment ?? 'attachment-1'),
    reference,
  });
}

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
    expect(first.attachment.equals(second.attachment)).toBe(false);
    expect(first.attachment.equals(new ReferenceAttachmentId('x'))).toBe(true);
  });

  it('accepts an edge as owner position', () => {
    expect(fact(owned('team/child'), { owner: new EdgeId('e1') }).owner).toBeInstanceOf(EdgeId);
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
    expect(base.sharesSlot(fact(owned('team/child'), { owner: new NodeId('user:bob') }))).toBe(false);
    expect(base.sharesSlot(fact(owned('team/child'), { owner: new EdgeId('user:alice') }))).toBe(false);
    const edgeFact = fact(owned('team/child'), { owner: new EdgeId('e1') });
    expect(edgeFact.sharesSlot(fact(owned('team/other'), { owner: new EdgeId('e1') }))).toBe(true);
    expect(edgeFact.sharesSlot(base)).toBe(false);
    const otherParent = new OwnershipFact({
      parent: new GraphIdentity('team/elsewhere'), owner: NODE, slot: SLOT, attachment: new ReferenceAttachmentId('a'), reference: owned('team/child'),
    });
    expect(base.sharesSlot(otherParent)).toBe(false);
  });

  it('refuses malformed fact parts', () => {
    const reference = owned('team/child');
    const attachment = new ReferenceAttachmentId('a');
    const refusals: Array<() => unknown> = [
      () => new ReferenceAttachmentId(''),
      () => new ReferenceAttachmentId('a\x00b'),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: 'team/parent', owner: NODE, slot: SLOT, attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: 'user:alice', slot: SLOT, attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot: 'avatar', attachment, reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot: SLOT, attachment: 'a', reference }),
      // @ts-expect-error Exercise the JavaScript boundary.
      () => new OwnershipFact({ parent: PARENT, owner: NODE, slot: SLOT, attachment, reference: live('team/child') }),
    ];
    for (const refuse of refusals) {
      expect(refuse).toThrow(GraphReferenceError);
    }
  });
});

describe('ReferenceSlotPlurality', () => {
  it('lists every surviving owned candidate of one slot', () => {
    const first = fact(owned('team/child'), { attachment: 'x' });
    const second = fact(owned('team/child', NEWER_PIN), { attachment: 'y' });
    const plurality = new ReferenceSlotPlurality([first, second]);
    expect(plurality.candidates).toEqual([first, second]);
    expect(Object.isFrozen(plurality.candidates)).toBe(true);
  });

  it('refuses fewer than two candidates, other slots, identical targets and non-facts', () => {
    const first = fact(owned('team/child'), { attachment: 'x' });
    expect(() => new ReferenceSlotPlurality([])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first, fact(owned('team/other'), { slot: 'elsewhere' })])).toThrow(GraphReferenceError);
    expect(() => new ReferenceSlotPlurality([first, fact(owned('team/child'), { attachment: 'y' })])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ReferenceSlotPlurality([first, owned('team/other')])).toThrow(GraphReferenceError);
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new ReferenceSlotPlurality('x')).toThrow(GraphReferenceError);
  });
});
