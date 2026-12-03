import { describe, expect, it } from 'vitest';
import GraphReferenceError from '../../../../../src/domain/errors/GraphReferenceError.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import GraphReferenceAdmitted from '../../../../../src/domain/graph/reference/GraphReferenceAdmitted.ts';
import GraphReferenceOwnershipLaw from '../../../../../src/domain/graph/reference/GraphReferenceOwnershipLaw.ts';
import GraphReferenceRefusal, { GRAPH_REFERENCE_REFUSALS } from '../../../../../src/domain/graph/reference/GraphReferenceRefusal.ts';
import type GraphReferenceDecision from '../../../../../src/domain/graph/reference/GraphReferenceDecision.ts';
import { live, NEWER_PIN, owned } from '../../../../helpers/graphReferenceFixtures.ts';

const law = new GraphReferenceOwnershipLaw(new GraphIdentity('team/parent'));

function refusalReason(decision: GraphReferenceDecision): string | null {
  return decision instanceof GraphReferenceRefusal ? decision.reason : null;
}

describe('GraphReferenceOwnershipLaw', () => {
  it('refuses a reference that owns its own graph', () => {
    const decision = law.attach(owned('team/parent'));
    expect(decision).toBeInstanceOf(GraphReferenceRefusal);
    expect(refusalReason(decision)).toBe(GRAPH_REFERENCE_REFUSALS.SELF_OWNERSHIP);
    expect(decision instanceof GraphReferenceRefusal ? decision.current : 'none').toBeNull();
  });

  it('allows a live reference to its own graph', () => {
    const decision = law.attach(live('team/parent'));
    expect(decision).toBeInstanceOf(GraphReferenceAdmitted);
    expect(decision instanceof GraphReferenceAdmitted ? decision.reference?.graph.toString() : null).toBe('team/parent');
  });

  it('allows an owned reference to another graph', () => {
    expect(law.attach(owned('team/child'))).toBeInstanceOf(GraphReferenceAdmitted);
  });

  it('refuses to clear an owned reference', () => {
    expect(refusalReason(law.clear(owned('team/child')))).toBe(GRAPH_REFERENCE_REFUSALS.OWNED_CLEAR);
  });

  it('refuses to replace an owned reference', () => {
    expect(refusalReason(law.replace(owned('team/child'), owned('team/other')))).toBe(GRAPH_REFERENCE_REFUSALS.OWNED_REPLACE);
    expect(refusalReason(law.replace(owned('team/child'), live('team/other')))).toBe(GRAPH_REFERENCE_REFUSALS.OWNED_REPLACE);
  });

  it('refuses to move an owned pin to a newer manifest as an ordinary replace', () => {
    const decision = law.replace(owned('team/child'), owned('team/child', NEWER_PIN));
    expect(refusalReason(decision)).toBe(GRAPH_REFERENCE_REFUSALS.PIN_MOVE);
    expect(decision instanceof GraphReferenceRefusal ? decision.proposed?.equals(owned('team/child', NEWER_PIN)) : false).toBe(true);
  });

  it('refuses to remove the owner of an owned reference', () => {
    expect(refusalReason(law.removeOwner(owned('team/child')))).toBe(GRAPH_REFERENCE_REFUSALS.OWNER_REMOVAL);
  });

  it('refuses to replace a live reference with an owned one', () => {
    expect(refusalReason(law.replace(live('team/child'), owned('team/child')))).toBe(GRAPH_REFERENCE_REFUSALS.OWNERSHIP_UPGRADE);
  });

  it('lets live references be cleared, replaced and lose their owner', () => {
    const clear = law.clear(live('team/child'));
    expect(clear).toBeInstanceOf(GraphReferenceAdmitted);
    expect(clear instanceof GraphReferenceAdmitted ? clear.reference : 'none').toBeNull();
    expect(law.replace(live('team/child'), live('team/other', 'remote'))).toBeInstanceOf(GraphReferenceAdmitted);
    expect(law.removeOwner(live('team/child'))).toBeInstanceOf(GraphReferenceAdmitted);
  });

  it('treats an identical owned reference as no replacement', () => {
    expect(law.replace(owned('team/child'), owned('team/child'))).toBeInstanceOf(GraphReferenceAdmitted);
  });

  it('refuses a parent that is not a graph identity', () => {
    // @ts-expect-error Exercise the JavaScript boundary.
    expect(() => new GraphReferenceOwnershipLaw('team/parent')).toThrow(GraphReferenceError);
  });
});
