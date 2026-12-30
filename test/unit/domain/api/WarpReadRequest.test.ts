import { describe, expect, it } from 'vitest';
import ObserverIdentity from '../../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../src/domain/api/ReadBudget.ts';
import EdgeSelection from '../../../../src/domain/api/EdgeSelection.ts';
import NodeSelection from '../../../../src/domain/api/NodeSelection.ts';
import TraversalAperture from '../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../src/domain/api/TraversalDirection.ts';
import WarpReadRequest from '../../../../src/domain/api/WarpReadRequest.ts';
import WarpReadRequestError from '../../../../src/domain/errors/WarpReadRequestError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

describe('WarpReadRequest', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'incident-investigation', 1);
  const budget = ReadBudget.of({ records: 10, bytes: 1024, work: 10 });
  const valid = { graph: 'graph-1', observer, purpose, question: 'node.property/v1', subject: 'item-1', key: 'title', budget };

  it('constructs a frozen read request with valid fields', () => {
    const request = new WarpReadRequest(valid);
    expect(request.graph).toBe('graph-1');
    expect(request.observer).toBe(observer);
    expect(request.purpose).toBe(purpose);
    expect(request.question).toBe('node.property/v1');
    expect(request.budget).toBe(budget);
    expect(Object.isFrozen(request)).toBe(true);
  });

  it('requires the structural projection when constructing a fold request', () => {
    expect(() => new WarpReadRequest({
      ...valid, subject: null, key: null, witnessScope: 'fold',
    })).toThrow('must declare its projection');
  });

  it('rejects an unrecognized retention mode before authorization', () => {
    // @ts-expect-error The untyped caller passed an unsupported retention mode.
    expect(() => new WarpReadRequest({ ...valid, retention: 'forever' })).toThrow(WarpReadRequestError);
  });

  it('names the subject and key of the question, so a port can decide on them', () => {
    expect(new WarpReadRequest(valid)).toMatchObject({ subject: 'item-1', key: 'title' });
    expect(new WarpReadRequest({ ...valid, question: 'node.presence/v1', key: null })).toMatchObject({ subject: 'item-1', key: null });
  });

  it('admits an inventory for the whole graph and rejects narrower targets for that question', () => {
    const inventory = { ...valid, question: 'entity.inventory/v1', subject: null, key: null };
    expect(new WarpReadRequest(inventory)).toMatchObject({ graph: valid.graph, subject: null, edge: null });
    expect(() => new WarpReadRequest({ ...inventory, subject: 'node' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...inventory, key: 'title' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...inventory, edge: { from: 'a', to: 'b', label: 'link' } })).toThrow(WarpReadRequestError);
  });

  it('distinguishes a strand from its parent graph at authorization', () => {
    const strandId = 'b'.repeat(64);
    expect(new WarpReadRequest({ ...valid, strandId }).strandId).toBe(strandId);
    expect(new WarpReadRequest(valid).strandId).toBeNull();
    expect(() => new WarpReadRequest({ ...valid, strandId: 'named-branch' })).toThrow();
  });

  it('allows budget to be null', () => {
    const request = new WarpReadRequest({ ...valid, budget: null });
    expect(request.budget).toBeNull();
  });

  it('refuses invalid graph names', () => {
    expect(() => new WarpReadRequest({ ...valid, graph: '' })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid graph
    expect(() => new WarpReadRequest({ ...valid, graph: null })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid graph
    expect(() => new WarpReadRequest({ ...valid, graph: 123 })).toThrow(WarpReadRequestError);
  });

  it('refuses invalid observer', () => {
    // @ts-expect-error Invalid observer
    expect(() => new WarpReadRequest({ ...valid, observer: null })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid observer
    expect(() => new WarpReadRequest({ ...valid, observer: {} })).toThrow(WarpReadRequestError);
  });

  it('refuses invalid purpose', () => {
    // @ts-expect-error Invalid purpose
    expect(() => new WarpReadRequest({ ...valid, purpose: null })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid purpose
    expect(() => new WarpReadRequest({ ...valid, purpose: 'audit' })).toThrow(WarpReadRequestError);
  });

  it('refuses invalid question', () => {
    expect(() => new WarpReadRequest({ ...valid, question: '' })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid question
    expect(() => new WarpReadRequest({ ...valid, question: null })).toThrow(WarpReadRequestError);
  });

  it('refuses a missing or empty subject', () => {
    expect(() => new WarpReadRequest({ ...valid, subject: '' })).toThrow('non-empty subject');
    // A null subject is allowed only beside an edge (decision D1); a node question still needs one.
    expect(() => new WarpReadRequest({ ...valid, subject: null })).toThrow('non-empty subject');
  });

  it('refuses an empty or non-string key', () => {
    expect(() => new WarpReadRequest({ ...valid, key: '' })).toThrow('key must be a non-empty string or null');
    // @ts-expect-error Invalid key
    expect(() => new WarpReadRequest({ ...valid, key: 7 })).toThrow('key must be a non-empty string or null');
  });

  it('refuses invalid budget (neither ReadBudget nor null)', () => {
    // @ts-expect-error Invalid budget
    expect(() => new WarpReadRequest({ ...valid, budget: {} })).toThrow(WarpReadRequestError);
    // @ts-expect-error Invalid budget
    expect(() => new WarpReadRequest({ ...valid, budget: 100 })).toThrow(WarpReadRequestError);
  });

  it('thrown error is an instance of WarpError', () => {
    expect(() => new WarpReadRequest({ ...valid, graph: '' })).toThrow(WarpError);
  });
});

describe('WarpReadRequest for an edge question (decision D1)', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'incident-investigation', 1);
  const edge = { from: 'task:1', to: 'person:ada', label: 'assignedTo' };
  const asked = { graph: 'graph-1', observer, purpose, question: 'edge.presence/v1', subject: null, key: null, edge, budget: null };

  it('names the edge with the triple a write uses, and no subject', () => {
    const request = new WarpReadRequest(asked);
    expect(request).toMatchObject({ subject: null, key: null, edge });
    expect(Object.isFrozen(request.edge)).toBe(true);
    expect(request.edge).not.toBe(edge);
  });

  it('names no edge for a node question', () => {
    expect(new WarpReadRequest({ ...asked, question: 'node.presence/v1', subject: 'task:1', edge: null }).edge).toBeNull();
    expect(new WarpReadRequest({ graph: 'graph-1', observer, purpose, question: 'node.presence/v1', subject: 'task:1', key: null, budget: null }).edge).toBeNull();
  });

  it('refuses a request that names both or neither of a subject and an edge', () => {
    expect(() => new WarpReadRequest({ ...asked, subject: 'task:1' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, edge: null })).toThrow(WarpReadRequestError);
  });

  it('refuses a key on an edge request and an edge with an empty part', () => {
    expect(() => new WarpReadRequest({ ...asked, key: 'weight' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, edge: { ...edge, label: '' } })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, edge: { ...edge, from: '' } })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, edge: { ...edge, to: '' } })).toThrow(WarpReadRequestError);
  });
});

describe('WarpReadRequest for a traversal question (#1052, traversal ruling 4)', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'incident-investigation', 1);
  const aperture = TraversalAperture.of({ origin: 'task:1', maxDepth: 2, direction: TraversalDirection.BOTH, labels: ['blocks'] });
  const asked = { graph: 'graph-1', observer, purpose, question: 'node.traverse/v1', subject: 'task:1', key: null, aperture, budget: null };

  it('shows the port the whole aperture: origin, maxDepth, direction and labels', () => {
    expect(new WarpReadRequest(asked)).toMatchObject({ subject: 'task:1', key: null, edge: null, aperture });
  });

  it('binds a request to an opaque identity while preserving the authorized question', () => {
    const revision = 'a'.repeat(64);
    expect(new WarpReadRequest({ ...asked, revision })).toMatchObject({ ...asked, revision });
    expect(new WarpReadRequest(asked).revision).toBeNull();
    expect(() => new WarpReadRequest({ ...asked, revision: 'invalid' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, aperture: null, revision })).toThrow(WarpReadRequestError);
  });

  it('names no aperture for any other question', () => {
    expect(new WarpReadRequest({ ...asked, question: 'node.presence/v1', aperture: null }).aperture).toBeNull();
    expect(new WarpReadRequest({ graph: 'graph-1', observer, purpose, question: 'node.presence/v1', subject: 'task:1', key: null, budget: null }).aperture).toBeNull();
  });

  it('refuses an aperture that is not a TraversalAperture, starts elsewhere, or comes with a key or an edge', () => {
    // @ts-expect-error An aperture is a TraversalAperture
    expect(() => new WarpReadRequest({ ...asked, aperture: { origin: 'task:1', maxDepth: 2 } })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, subject: 'task:2' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, key: 'title' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, subject: null, edge: { from: 'task:1', to: 'task:2', label: 'blocks' } })).toThrow(WarpReadRequestError);
  });
});

describe('WarpReadRequest for a node or edge selection (#816 S4)', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'incident-investigation', 1);
  const selection = NodeSelection.of({ properties: ['title'], content: true });
  const asked = { graph: 'graph-1', observer, purpose, question: 'node.selection/v1', subject: null, key: null, selection, budget: null };

  it('shows the port what each node must show, and names no node', () => {
    expect(new WarpReadRequest(asked)).toMatchObject({ subject: null, key: null, edge: null, aperture: null, selection });
  });

  it('refuses the question without a selection, a selection for another question, and a narrower target', () => {
    expect(() => new WarpReadRequest({ ...asked, selection: null })).toThrow(WarpReadRequestError);
    // @ts-expect-error A selection is a NodeSelection
    expect(() => new WarpReadRequest({ ...asked, selection: { properties: ['title'], content: true } })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, question: 'entity.inventory/v1' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...asked, subject: 'n1' })).toThrow(WarpReadRequestError);
    expect(new WarpReadRequest({ ...asked, question: 'entity.inventory/v1', selection: null }).selection).toBeNull();
  });

  it('pairs an edge selection with its own question only', () => {
    const edges = { ...asked, question: 'edge.selection/v1', selection: EdgeSelection.of({ label: 'links' }) };
    expect(new WarpReadRequest(edges)).toMatchObject({ subject: null, key: null, edge: null, aperture: null, selection: { label: 'links', properties: [], content: false } });
    expect(() => new WarpReadRequest({ ...edges, question: 'node.selection/v1' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...edges, question: 'entity.inventory/v1' })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...edges, selection })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...edges, selection: null })).toThrow(WarpReadRequestError);
    expect(() => new WarpReadRequest({ ...edges, edge: { from: 'a', to: 'b', label: 'links' } })).toThrow(WarpReadRequestError);
  });
});
