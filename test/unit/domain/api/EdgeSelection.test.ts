import { describe, expect, it } from 'vitest';
import EdgeSelection from '../../../../src/domain/api/EdgeSelection.ts';
import EdgeSelectionQuestion from '../../../../src/domain/api/EdgeSelectionQuestion.ts';
import NodeSelection from '../../../../src/domain/api/NodeSelection.ts';
import PageSize from '../../../../src/domain/api/PageSize.ts';
import PresenceCriteria from '../../../../src/domain/api/PresenceCriteria.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';

describe('EdgeSelection (#816 S4)', () => {
  it('holds a label, and its keys sorted and once each, frozen', () => {
    const selection = EdgeSelection.of({ label: 'links', properties: ['since', 'kind', 'since'], content: true });
    expect(selection).toMatchObject({ label: 'links', properties: ['kind', 'since'], content: true });
    expect(Object.isFrozen(selection) && Object.isFrozen(selection.properties)).toBe(true);
    expect(EdgeSelection.of({ label: 'links' })).toMatchObject({ label: 'links', properties: [], content: false });
    expect(EdgeSelection.of({ content: true })).toMatchObject({ label: null, properties: [], content: true });
  });

  it('refuses no criterion, and a label that is not a non-empty string', () => {
    expect(() => EdgeSelection.of({})).toThrow(OpticQuestionError);
    expect(() => EdgeSelection.of({ properties: [], content: false })).toThrow(OpticQuestionError);
    expect(() => EdgeSelection.of({ label: '' })).toThrow(OpticQuestionError);
    // @ts-expect-error A label is a string
    expect(() => EdgeSelection.of({ label: null, content: true })).toThrow(OpticQuestionError);
    expect(() => EdgeSelection.of({ label: 'links', properties: [''] })).toThrow(OpticQuestionError);
  });

  it('is the same as an edge selection that asks the same', () => {
    const links = EdgeSelection.of({ label: 'links', properties: ['since', 'kind'] });
    expect(PresenceCriteria.same(links, EdgeSelection.of({ label: 'links', properties: ['kind', 'since'] }))).toBe(true);
    expect(PresenceCriteria.same(links, EdgeSelection.of({ label: 'cites', properties: ['kind', 'since'] }))).toBe(false);
    expect(PresenceCriteria.same(links, EdgeSelection.of({ properties: ['kind', 'since'] }))).toBe(false);
    expect(PresenceCriteria.same(links, EdgeSelection.of({ label: 'links' }))).toBe(false);
    expect(PresenceCriteria.same(EdgeSelection.of({ content: true }), NodeSelection.of({ content: true }))).toBe(false);
  });

  it('is asked by a paged question that keeps it when the page size changes', () => {
    const selection = EdgeSelection.of({ label: 'links' });
    const question = new EdgeSelectionQuestion(selection);
    expect(question).toMatchObject({ name: 'edge.selection/v1', selection, pageSize: PageSize.DEFAULT });
    expect(question.withPageSize(PageSize.of(3))).toMatchObject({ selection, pageSize: PageSize.of(3) });
    // @ts-expect-error The question takes an EdgeSelection, not its criteria
    expect(() => new EdgeSelectionQuestion({ label: 'links' })).toThrow(OpticQuestionError);
  });
});
