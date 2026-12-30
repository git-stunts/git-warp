import { describe, expect, it, vi } from 'vitest';
import ObservedWarp from '../../../src/application/ObservedWarp.ts';
import { bindObservedRead } from '../../../src/application/ObservedReadRuntime.ts';
import OpticQuery from '../../../src/application/OpticQuery.ts';
import EdgeQuestion from '../../../src/domain/api/EdgeQuestion.ts';
import EdgeSelection from '../../../src/domain/api/EdgeSelection.ts';
import EdgeSelectionQuestion from '../../../src/domain/api/EdgeSelectionQuestion.ts';
import NodeSelection from '../../../src/domain/api/NodeSelection.ts';
import NodeSelectionQuestion from '../../../src/domain/api/NodeSelectionQuestion.ts';
import EdgesAroundQuestion from '../../../src/domain/api/EdgesAroundQuestion.ts';
import { createManyObserver, createObserver } from '../../../src/domain/api/ObserverRuntime.ts';
import Reading from '../../../src/domain/api/Reading.ts';
import StructuralObserver from '../../../src/domain/api/StructuralObserver.ts';
import WitnessPropertyQuestion from '../../../src/domain/api/WitnessPropertyQuestion.ts';
import WitnessSequenceQuestion from '../../../src/domain/api/WitnessSequenceQuestion.ts';
import PageContinuation from '../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../src/domain/api/PageSize.ts';
import PageSizeError from '../../../src/domain/errors/PageSizeError.ts';
import NodePropertyQuestion from '../../../src/domain/api/NodePropertyQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../src/domain/api/TraversalQuestion.ts';
import TraversalApertureError from '../../../src/domain/errors/TraversalApertureError.ts';
import OpticError from '../../../src/domain/errors/OpticError.ts';
import OpticQuestionError from '../../../src/domain/errors/OpticQuestionError.ts';

describe('OpticQuery', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'investigation', 1);
  const budget = ReadBudget.of({ records: 10, bytes: 1024, work: 10 });

  function createView(runFn = vi.fn()) {
    const view = new ObservedWarp(observer);
    bindObservedRead(view, runFn);
    return view;
  }

  it('builds an immutable query with purpose and budget', () => {
    const view = createView();
    const q1 = new OpticQuery({ view, purpose: null, budget: null, question: null });
    const q2 = q1.forPurpose(purpose);
    const q3 = q2.withBudget(budget);
    const q4 = q3.node('item-1');
    const q5 = q4.prop('status');

    expect(q1).not.toBe(q2);
    expect(q2).not.toBe(q3);
    expect(q3).not.toBe(q4);
    expect(q4).not.toBe(q5);
  });

  describe('witness purpose and declaration', () => {
    const declaration = { id: 'items.title', version: 1, purpose };
    const property = Reading.property({ subject: 'item', key: 'title' });
    const one = createObserver(declaration, property, () => 'one');
    const many = createManyObserver(declaration, () => [property], () => 'many');
    const fold = StructuralObserver.fold({
      ...declaration, match: '*', distinctions: [], initial: () => 0, update: (count: number) => count + 1, emit: count => count,
    });

    it.each([
      { plan: one, question: WitnessPropertyQuestion },
      { plan: many, question: WitnessSequenceQuestion },
      { plan: fold, question: StructuralObserver },
    ])('binds a $question.name to its declared purpose', async ({ plan, question }) => {
      const ask = vi.fn();
      const query = new OpticQuery({ view: createView(ask), purpose: null, question: null, budget });
      await query.witness(plan).read();
      expect(ask).toHaveBeenCalledWith({
        observer, purpose, budget, continuation: null, question: expect.any(question),
      });
      const queryPurpose = Purpose.of('tasks', 'display', 1);
      await expect(query.forPurpose(queryPurpose).witness(plan).read()).rejects.toThrow(OpticQuestionError);
      expect(ask).toHaveBeenCalledTimes(1);
    });

    it('dispatches the same executable fold declaration the caller supplied', async () => {
      const ask = vi.fn();
      const query = new OpticQuery({ view: createView(ask), purpose, question: null, budget });
      await query.witness(fold).read();
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ question: fold }));
      expect(fold.start()({ kind: 'node', subject: 'item', properties: {}, distinctions: [] })).toBe(1);
    });

    it('refuses a missing witness with a question error before dispatch', () => {
      const ask = vi.fn();
      const query = new OpticQuery({ view: createView(ask), purpose, question: null, budget });
      // @ts-expect-error A JavaScript caller can omit the observer declaration.
      expect(() => query.witness()).toThrow(OpticQuestionError);
      expect(ask).not.toHaveBeenCalled();
    });

    it('refuses a single-reading witness whose target is a node presence check', () => {
      const plan = createObserver(declaration, Reading.nodeExists({ subject: 'item' }), () => true);
      const query = new OpticQuery({ view: createView(), purpose, question: null, budget });
      expect(() => query.witness(plan)).toThrow(OpticQuestionError);
    });

    it('requires a purpose declaration for single and many witnesses', () => {
      const query = new OpticQuery({ view: createView(), purpose, question: null, budget });
      expect(() => query.witness(createObserver('anonymous', property, () => null))).toThrow(OpticQuestionError);
      expect(() => query.witness(createManyObserver('anonymous', () => [property], () => null))).toThrow(OpticQuestionError);
    });
  });

  it('refuses empty subject for node() with OpticError (E_OPTIC_QUESTION)', () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null });
    expect(() => query.node('')).toThrow(OpticError);
    // @ts-expect-error Invalid subject
    expect(() => query.node(null)).toThrow(OpticError);
  });

  it('refuses invalid purpose in forPurpose() and invalid budget in withBudget() immediately', () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null });
    const fakePurpose: Purpose = { namespace: 'a', name: 'b', version: 1 };
    const fakeBudget: ReadBudget = { records: 1, bytes: 1, work: 1 };
    expect(() => query.forPurpose(fakePurpose)).toThrow(OpticError);
    expect(() => query.withBudget(fakeBudget)).toThrow(OpticError);
  });

  it('refuses prop() before node() with OpticError (E_OPTIC_QUESTION)', () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null });
    expect(() => query.prop('title')).toThrow(OpticError);
    expect(() => query.prop('title')).toThrow(expect.objectContaining({ code: 'E_OPTIC_QUESTION' }));
  });

  it('refuses empty property key for prop() with OpticError (E_OPTIC_QUESTION)', () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null }).node('item-1');
    expect(() => query.prop('')).toThrow(OpticError);
    // @ts-expect-error Invalid key
    expect(() => query.prop(null)).toThrow(OpticError);
  });

  it('refuses read() without purpose with OpticError (E_OPTIC_PURPOSE)', async () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null }).node('item-1');
    await expect(() => query.read()).rejects.toThrow(OpticError);
    await expect(() => query.read()).rejects.toMatchObject({ code: 'E_OPTIC_PURPOSE' });
  });

  it('refuses read() without node question with OpticError (E_OPTIC_QUESTION)', async () => {
    const view = createView();
    const query = new OpticQuery({ view, purpose, budget: null, question: null });
    await expect(() => query.read()).rejects.toThrow(OpticError);
    await expect(() => query.read()).rejects.toMatchObject({ code: 'E_OPTIC_QUESTION' });
  });

  it('asks the Warp bound to the view with the constructed request on read()', async () => {
    const runMock = vi.fn().mockResolvedValue('mock-observation');
    const view = createView(runMock);
    const query = new OpticQuery({ view, purpose: null, budget: null, question: null })
      .forPurpose(purpose)
      .withBudget(budget)
      .node('item-1')
      .prop('title');

    const result = await query.read();
    expect(result).toBe('mock-observation');
    expect(runMock).toHaveBeenCalledWith({
      observer,
      purpose,
      budget,
      question: new NodePropertyQuestion('item-1', 'title'),
      continuation: null,
    });
    expect(runMock.mock.calls[0]?.[0].question).toBeInstanceOf(NodePropertyQuestion);
  });

  it('throws the dedicated OpticQuestionError for every invalid question', async () => {
    const query = new OpticQuery({ view: createView(), purpose, budget: null, question: null });
    expect(() => query.node('')).toThrow(OpticQuestionError);
    expect(() => query.prop('title')).toThrow(OpticQuestionError);
    expect(() => query.node('item-1').prop('')).toThrow(OpticQuestionError);
    await expect(query.read()).rejects.toThrow(OpticQuestionError);
  });

  it('asks a property of the same node when prop() follows prop()', async () => {
    const runMock = vi.fn().mockResolvedValue('mock-observation');
    await new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null }).node('item-1').prop('a').prop('b').read();
    expect(runMock.mock.calls[0]?.[0].question).toStrictEqual(new NodePropertyQuestion('item-1', 'b'));
  });
});

describe('OpticQuery edge questions (decision D1)', () => {
  const purpose = Purpose.of('audit', 'investigation', 1);

  function createView(runFn = vi.fn()) {
    const view = new ObservedWarp(ObserverIdentity.of('audit', 'agent-1'));
    bindObservedRead(view, runFn);
    return view;
  }

  it('asks about one edge by from, to and label', async () => {
    const runMock = vi.fn().mockResolvedValue('mock-observation');
    await new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null }).edge('task:1', 'person:ada', 'assignedTo').read();
    expect(runMock.mock.calls[0]?.[0].question).toStrictEqual(new EdgeQuestion('task:1', 'person:ada', 'assignedTo'));
  });

  it('asks for the edges around a node, in pages of the size asked, and resumes from a continuation', async () => {
    const runMock = vi.fn().mockResolvedValue('mock-observation');
    const around = new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null }).node('h').edgesAround();
    const continuation = new PageContinuation();

    await around.read();
    await around.page(PageSize.of(3)).read();
    await around.page(PageSize.of(3)).resume(continuation).read();

    expect(runMock.mock.calls.map((call) => [call[0].question, call[0].continuation])).toEqual([
      [new EdgesAroundQuestion('h'), null],
      [new EdgesAroundQuestion('h', PageSize.of(3)), null],
      [new EdgesAroundQuestion('h', PageSize.of(3)), continuation],
    ]);
  });

  it('asks for the nodes that meet a selection, in pages, and refuses a selection without a criterion (#816 S4)', async () => {
    const runMock = vi.fn();
    const query = new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null });
    const continuation = new PageContinuation();
    await query.nodesWith({ properties: ['title', 'owner'], content: true }).page(PageSize.of(3)).resume(continuation).read();
    expect(runMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      question: new NodeSelectionQuestion(NodeSelection.of({ properties: ['owner', 'title'], content: true }), PageSize.of(3)), continuation,
    }));
    expect(() => query.nodesWith({})).toThrow(OpticQuestionError);
  });

  it('asks for the edges that meet a selection, in pages, and refuses a selection without a criterion (#816 S4)', async () => {
    const runMock = vi.fn();
    const query = new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null });
    const continuation = new PageContinuation();
    await query.edgesWith({ label: 'links', properties: ['since'] }).page(PageSize.of(3)).resume(continuation).read();
    expect(runMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      question: new EdgeSelectionQuestion(EdgeSelection.of({ label: 'links', properties: ['since'] }), PageSize.of(3)), continuation,
    }));
    expect(() => query.edgesWith({})).toThrow(OpticQuestionError);
  });

  it('refuses edgesAround without a node, page() on a question that has no pages, and an invalid page size or continuation', () => {
    const query = new OpticQuery({ view: createView(), purpose, budget: null, question: null });
    expect(() => query.edgesAround()).toThrow(OpticQuestionError);
    expect(() => query.node('h').prop('k').edgesAround()).toThrow(OpticQuestionError);
    expect(() => query.node('h').page(PageSize.of(2))).toThrow(OpticQuestionError);
    // @ts-expect-error a page size must be a PageSize
    expect(() => query.node('h').edgesAround().page(2)).toThrow(PageSizeError);
    // A plain object is structurally a PageContinuation; the runtime check still refuses it.
    expect(() => query.node('h').edgesAround().resume({})).toThrow(expect.objectContaining({ code: 'E_OPTIC_CONTINUATION' }));
  });

  it('refuses an invalid edge and a property of an edge, which v21 does not answer (#1277)', () => {
    const query = new OpticQuery({ view: createView(), purpose, budget: null, question: null });
    expect(() => query.edge('', 'b', 'l')).toThrow(OpticQuestionError);
    expect(() => query.edge('a', 'b', 'l').prop('weight')).toThrow(OpticQuestionError);
  });
});

describe('OpticQuery traversal questions (#1052, traversal rulings)', () => {
  const purpose = Purpose.of('audit', 'investigation', 1);

  function createView(runFn = vi.fn()) {
    const view = new ObservedWarp(ObserverIdentity.of('audit', 'agent-1'));
    bindObservedRead(view, runFn);
    return view;
  }

  it('asks a bounded traversal from the node, in pages of the size asked, and resumes from a continuation', async () => {
    const runMock = vi.fn().mockResolvedValue('mock-observation');
    const query = new OpticQuery({ view: createView(runMock), purpose, budget: null, question: null }).node('a');
    const continuation = new PageContinuation();
    const aperture = TraversalAperture.of({ origin: 'a', maxDepth: 2, direction: TraversalDirection.BOTH, labels: ['x'] });

    await query.traverse({ maxDepth: 2, direction: TraversalDirection.BOTH, labels: ['x'] }).read();
    await query.traverse({ maxDepth: 1 }).page(PageSize.of(3)).resume(continuation).read();

    expect(runMock.mock.calls.map((call) => [call[0].question, call[0].continuation])).toEqual([
      [new TraversalQuestion(aperture), null],
      [new TraversalQuestion(TraversalAperture.of({ origin: 'a', maxDepth: 1 }), PageSize.of(3)), continuation],
    ]);
  });

  it('refuses a traversal without a node, and an unbounded or invalid one', () => {
    const query = new OpticQuery({ view: createView(), purpose, budget: null, question: null });
    expect(() => query.traverse({ maxDepth: 1 })).toThrow(OpticQuestionError);
    expect(() => query.node('a').prop('k').traverse({ maxDepth: 1 })).toThrow(OpticQuestionError);
    // @ts-expect-error a traversal needs a maxDepth
    expect(() => query.node('a').traverse({})).toThrow(TraversalApertureError);
    expect(() => query.node('a').traverse({ maxDepth: Number.POSITIVE_INFINITY })).toThrow(TraversalApertureError);
    expect(() => query.node('a').traverse({ maxDepth: 1, labels: [] })).toThrow(TraversalApertureError);
  });
});
